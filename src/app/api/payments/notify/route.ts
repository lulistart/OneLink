import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { BusinessError } from "@/lib/auth";
import { cents } from "@/lib/security";
import { merchant, verifySignature } from "@/lib/gateway";
import { confirmPayment } from "@/lib/payments";

export const dynamic = "force-dynamic";

/** LDC uses GET for ePay notifications; POST form bodies remain accepted for compatibility. */
export async function GET(request: Request) {
  const fields = uniqueFields(new URL(request.url).searchParams);
  return fields ? handleNotification(fields) : text("invalid query", 400);
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  try {
    let fields: Record<string, string> | null = null;
    if (contentType === "application/x-www-form-urlencoded") {
      fields = uniqueFields(new URLSearchParams(await request.text()));
    } else if (contentType === "multipart/form-data") {
      const form = await request.formData();
      fields = uniqueFields([...form.entries()].map(([key, value]) => [key, String(value)] as const));
    } else if (contentType === "application/json") {
      const body: unknown = await request.json();
      if (body && typeof body === "object" && !Array.isArray(body)) {
        const entries = Object.entries(body).map(([key, value]) => [key, String(value)] as const);
        fields = uniqueFields(entries);
      }
    }
    return fields ? handleNotification(fields) : text("invalid body", 400);
  } catch {
    return text("invalid body", 400);
  }
}

async function handleNotification(fields: Record<string, string>) {
  const orderNo = fields.out_trade_no || "";
  const tradeNo = fields.trade_no || "";
  const pid = fields.pid || "";
  if (!orderNo || !pid || fields.type !== "epay") return text("missing required fields", 400);

  try {
    const [order] = await query(
      "SELECT id,order_no,amount_cents,merchant_id,config_version FROM orders WHERE order_no=$1", [orderNo]);
    if (!order) return text("unknown order", 404);
    const config = merchant(order.config_version);
    if (pid !== order.merchant_id || pid !== config.pid) return text("merchant mismatch", 400);
    if (!verifySignature(fields, config.key)) return text("bad sign", 400);

    // A signed notification with another trade state is acknowledged without payment state changes.
    if (fields.trade_status !== "TRADE_SUCCESS") return text("success", 200);

    let paid: number | null;
    try { paid = cents(fields.money || ""); } catch { paid = null; }

    await confirmPayment({ orderNo: order.order_no, tradeNo, amountCents: paid, pid });
    // 先把已验签通知记账或转入人工核对，再确认回调，避免平台重复投递同一异常金额。
    return text("success", 200);
  } catch (error) {
    if (error instanceof BusinessError) return text("error", error.status);
    console.error("Payment notification failed:", error instanceof Error ? error.message : error);
    return text("error", 500);
  }
}

function uniqueFields(source: Iterable<readonly [string, string]>): Record<string, string> | null {
  const fields: Record<string, string> = Object.create(null);
  for (const [key, value] of source) {
    if (Object.hasOwn(fields, key)) return null;
    fields[key] = value;
  }
  return fields;
}

function text(body: string, status: number) {
  return new NextResponse(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
  });
}
