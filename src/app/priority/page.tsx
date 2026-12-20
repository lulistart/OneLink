import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Zap } from "lucide-react";
import { session } from "@/lib/auth";
import { priorityBacklog, readSettings } from "@/lib/data";
import { paymentConfigured } from "@/lib/env";
import { money } from "@/lib/format";
import { Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";

export const metadata = { title: "LDC 加急" };

export default async function PriorityPage() {
  const { user, csrf } = await session();
  if (!user) redirect("/login?returnTo=/priority");
  const [settings, backlog] = await Promise.all([readSettings(), priorityBacklog()]);
  const remaining = Math.max(settings.priority_capacity - settings.priority_used, 0);
  const full = remaining === 0;
  const open = settings.priority_open && !full && paymentConfigured() && settings.price_cents > 0 && settings.domains.length > 0;
  const price = money(settings.price_cents);
  return (
    <div className="narrow stack">
      <header className="page-head">
        <div><h1 className="row"><Zap size={24} />LDC 加急</h1>
          {open && <p>本轮剩余 {remaining} 个名额 · 当前有 {backlog.queued} 条链接排队</p>}</div>
        <div className="page-actions">
          <Link href="/" className="button button-ghost"><ArrowLeft size={16} />返回任务广场</Link>
          <Link href="/orders" className="button button-ghost">我的订单</Link>
        </div>
      </header>
      {user.banned ? <Notice tone="warn">当前账号已暂停新的提交。</Notice> : open ? (
        <section className="submit-panel">
          <ActionForm action="priority" csrf={csrf} submitLabel={`前往 LDC 支付 ${price}`}
            payload={{ expectedPrice: settings.price_cents }}
            fields={[
              { name: "link", label: "加急链接", required: true, span: "full", placeholder: "https://", help: `支持域名：${settings.domains.join("、")}` },
              { name: "note", label: "备注（可选）", as: "textarea", rows: 3, placeholder: "给管理员的补充说明" }
            ]} />
        </section>
      ) : <Notice>{full ? `本轮加急名额已满（${settings.priority_used}/${settings.priority_capacity}），暂不接受新的加急。` : "加急服务暂未开放。"} <Link href="/">查看普通征集</Link></Notice>}
      <p className="muted small">
        LDC 付款确认后，系统会发起向管理员账户的转账；转账成功或站长核实到账后，链接进入优先队列。付款满 24 小时仍未受理，可在“我的订单”申请全额退款；如 LDC 已转入管理员账户，需先核实转回站点收款账户，再提交原路退款。
      </p>
    </div>
  );
}
