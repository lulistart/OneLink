import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { BusinessError, checkCsrf, isActiveStaff, requireUser, session } from "@/lib/auth";
import { query } from "@/lib/db";
import { checkoutFields, merchant } from "@/lib/gateway";
import { noStore } from "@/lib/http";

export const dynamic = "force-dynamic";

const LDC_CHECKOUT_ENDPOINT = "https://credit.linux.do/epay/pay/submit.php";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function ordersRedirect() {
  return new NextResponse(null, {
    status: 303,
    headers: { ...noStore, location: "/orders" }
  });
}

function escapeAttribute(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]!);
}

function checkoutPage(action: string, fields: Record<string, string>) {
  if (action !== LDC_CHECKOUT_ENDPOINT) {
    throw new BusinessError("支付网关地址校验失败", 502);
  }

  const hiddenFields = Object.entries(fields).map(([name, value]) => {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new BusinessError("支付表单字段校验失败", 502);
    }
    return `<input type="hidden" name="${escapeAttribute(name)}" value="${escapeAttribute(value)}">`;
  }).join("\n");

  const inlineScript = `
    const form = document.getElementById("ldc-checkout-form");
    const button = form?.querySelector("button[type=submit]");
    let submitted = false;
    const markSubmitted = () => {
      if (submitted) return false;
      submitted = true;
      if (button) {
        button.disabled = true;
        button.textContent = "正在前往 LDC 收银台…";
      }
      return true;
    };
    form?.addEventListener("submit", event => {
      if (!markSubmitted()) event.preventDefault();
    });
    window.setTimeout(() => {
      if (form && markSubmitted()) HTMLFormElement.prototype.submit.call(form);
    }, 300);
  `;
  const scriptHash = createHash("sha256").update(inlineScript).digest("base64");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>正在前往 LDC 收银台</title>
  <style>
    :root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fa;color:#182230}
    main{width:min(420px,calc(100% - 40px));padding:28px;border:1px solid #e2e7ef;border-radius:16px;background:#fff;box-shadow:0 12px 36px #18223012;text-align:center}
    h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#667085;margin:0 0 20px}
    button{border:0;border-radius:9px;padding:11px 18px;background:#315eea;color:white;font:inherit;font-weight:600;cursor:pointer}
    button:disabled{opacity:.72;cursor:wait}
    @media(prefers-color-scheme:dark){body{background:#10141b;color:#eef2f8}main{background:#191f29;border-color:#303947}p{color:#aab4c2}}
  </style>
</head>
<body>
  <main>
    <h1>正在前往 LDC 收银台</h1>
    <p>页面会自动提交安全的订单信息。若浏览器没有自动跳转，请点击下方按钮继续。</p>
    <form id="ldc-checkout-form" method="post" accept-charset="UTF-8" action="${escapeAttribute(action)}">
      ${hiddenFields}
      <button type="submit">手动前往 LDC 收银台</button>
    </form>
  </main>
  <script>${inlineScript}</script>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      ...noStore,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; form-action ${LDC_CHECKOUT_ENDPOINT}; frame-ancestors 'none'; base-uri 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff"
    }
  });
}

function checkoutErrorPage(message: string, status: number) {
  const ordersUrl = "/orders";
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>支付跳转未完成</title>
  <style>
    :root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fa;color:#182230}
    main{width:min(420px,calc(100% - 40px));padding:28px;border:1px solid #e2e7ef;border-radius:16px;background:#fff;box-shadow:0 12px 36px #18223012;text-align:center}
    h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#667085;margin:0 0 20px}
    a{display:inline-block;border-radius:9px;padding:11px 18px;background:#315eea;color:white;text-decoration:none;font-weight:600}
    @media(prefers-color-scheme:dark){body{background:#10141b;color:#eef2f8}main{background:#191f29;border-color:#303947}p{color:#aab4c2}}
  </style>
</head>
<body>
  <main>
    <h1>支付跳转未完成</h1>
    <p>${escapeAttribute(message)}</p>
    <a href="${ordersUrl}">返回我的订单</a>
  </main>
</body>
</html>`;

  return new NextResponse(html, {
    status,
    headers: {
      ...noStore,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff"
    }
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { user, csrf } = await session();
    requireUser(user);
    let form: FormData;
    try { form = await request.formData(); }
    catch { throw new BusinessError("支付请求格式无效", 400); }
    checkCsrf(request, csrf, String(form.get("csrf") || ""));

    if (!UUID.test(id)) throw new BusinessError("订单不存在", 404);
    const [order] = await query(`SELECT id,user_id,order_no,status,cancel_requested,config_version,amount_cents
      FROM orders WHERE id=$1`, [id]);
    if (!order) throw new BusinessError("订单不存在", 404);
    if (order.user_id !== user.id && !isActiveStaff(user)) throw new BusinessError("没有权限访问该订单", 403);
    if (order.status !== "PENDING" || order.cancel_requested !== false) {
      throw new BusinessError("该订单当前不能继续支付", 409);
    }

    const config = merchant(String(order.config_version));
    const payment = checkoutFields(String(order.order_no), Number(order.amount_cents), config);
    return checkoutPage(payment.action, payment.fields);
  } catch (error) {
    if (error instanceof BusinessError) return checkoutErrorPage(error.message, error.status);
    console.error("Unhandled checkout request error:", error instanceof Error ? error.message : String(error));
    return checkoutErrorPage("支付跳转暂时失败，请稍后重试或联系站长。", 500);
  }
}

/** Opening or refreshing the checkout URL must never start a payment by GET. */
export async function GET() {
  return ordersRedirect();
}
