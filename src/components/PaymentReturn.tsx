"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

type State = "idle" | "querying" | "paid" | "pending" | "error";

/** 从 LDC 返回后不凭跳转参数判定结果，改为服务端查单核对。 */
export function PaymentReturn({ csrf }: { csrf: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const orderNo = params.get("payment") || "";
  const [state, setState] = useState<State>("idle");
  const [message, setMessage] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (!orderNo || started.current) return;
    started.current = true;
    let cancelled = false;
    setState("querying");
    (async () => {
      const attempts = 4;
      for (let index = 0; index < attempts && !cancelled; index++) {
        try {
          const response = await fetch(`/api/orders/${encodeURIComponent(orderNo)}/query`, {
            method: "POST",
            headers: { "x-csrf-token": csrf }
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) { setState("error"); setMessage(data?.error || "查单失败，请稍后在我的订单中刷新"); return; }
          if (data.status === "REFUND_PENDING" || data.status === "REFUNDED") {
            setState("paid"); setMessage(data.status === "REFUNDED" ? "订单已完成全额退款。" : "订单已进入退款流程。"); router.refresh(); return;
          }
          if (data.status === "REFUND_REVIEW") {
            setState("pending"); setMessage("付款已登记，退款和 LDC 分账正在由站长核对。"); router.refresh(); return;
          }
          if (data.status === "PAID" && data.distributionStatus === "SUCCEEDED" && data.submissionStatus === "QUEUED") {
            setState("paid"); setMessage("LDC 已转入管理员账户，你的链接已进入优先队列。"); router.refresh(); return;
          }
          if (data.status === "PAID" && data.distributionStatus === "REVIEW") {
            setState("pending"); setMessage("付款已确认，管理员收款需要站长人工核对。"); router.refresh(); return;
          }
          if (data.status === "PAID") {
            setState("pending"); setMessage("付款已确认，LDC 正在转入管理员账户；转账确认后进入优先队列。");
          } else {
            setState("pending"); setMessage("支付结果确认中，稍后会自动刷新状态");
          }
        } catch {
          setState("error"); setMessage("网络异常，请在我的订单中手动查询"); return;
        }
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
      if (!cancelled) router.refresh();
    })();
    return () => { cancelled = true; };
  }, [orderNo, router]);

  if (!orderNo || state === "idle") return null;
  const tone = state === "paid" ? "notice-ok" : state === "error" ? "notice-danger" : "notice-info";
  return <div className={`notice ${tone}`}>{message}</div>;
}
