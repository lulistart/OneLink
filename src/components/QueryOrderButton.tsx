"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

function paymentStatusMessage(status: unknown) {
  if (status === "PAID") return "已确认付款。";
  if (status === "REVIEW") return "付款信息待核对；核实后会更新状态。";
  if (status === "PENDING") return "平台暂未确认付款，稍后可再次查询。";
  if (status === "CLOSED") return "订单已关闭；如已付款，请联系站长核对。";
  return "支付状态暂未确认，稍后可再次查询。";
}

export function QueryOrderButton({ orderId, csrf, compact = true }: { orderId: string; csrf: string; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <span className="link-reveal-action">
      <button type="button" className={`button button-ghost ${compact ? "button-sm" : ""}`.trim()} disabled={busy} onClick={async () => {
        setBusy(true); setMessage("");
        try {
          const response = await fetch(`/api/orders/${orderId}/query`, {
            method: "POST",
            headers: { "x-csrf-token": csrf }
          });
          const data = await response.json().catch(() => ({}));
          setMessage(response.ok ? paymentStatusMessage(data.status) : (data.error || "查单失败"));
          router.refresh();
        } catch { setMessage("网络异常，请稍后重试"); }
        finally { setBusy(false); }
      }}>{busy ? "查询中…" : "查询支付状态"}</button>
      {message ? <span className="small muted" role="status" aria-live="polite">{message}</span> : null}
    </span>
  );
}
