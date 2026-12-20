import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldCheck, Zap } from "lucide-react";
import { session } from "@/lib/auth";
import { priorityBacklog, readSettings } from "@/lib/data";
import { paymentConfigured } from "@/lib/env";
import { money } from "@/lib/format";
import { Notice, Stat } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { KineticSurface } from "@/components/KineticPrimitives";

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
    <div className="stack">
      <section className="priority-hero">
        <img className="priority-showcase-bg" src="/visuals/priority-prism.jpg" alt="" />
        <div className="priority-showcase-scrim" aria-hidden="true" />
        <div className="priority-hero-content">
          <h1 className="row"><Zap size={26} />LDC 加急</h1>
          <p>{open ? `本轮剩余 ${remaining} 个名额 · 当前 ${backlog.queued} 条链接排队` : full ? "本轮名额已满，等待开启下一轮" : "加急通道暂未开放"}</p>
        </div>
        <div className="priority-hero-actions">
          <span className={`priority-status-pill${open ? "" : " is-closed"}`}>
            <i />{open ? `OPEN · ${price}` : full ? "ROUND FULL" : "CLOSED"}
          </span>
        </div>
      </section>

      <div className="priority-workspace">
        <div className="stack">
          {user.banned ? (
            <Notice tone="warn">当前账号已暂停新的提交。</Notice>
          ) : open ? (
            <KineticSurface as="section" className="submit-panel stack">
              <span className="eyebrow">PRIORITY SUBMISSION</span>
              <ActionForm
                action="priority"
                csrf={csrf}
                submitLabel={`前往 LDC 支付 ${price}`}
                payload={{ expectedPrice: settings.price_cents }}
                fields={[
                  { name: "link", label: "加急链接", required: true, span: "full", placeholder: "https://", help: `支持域名：${settings.domains.join("、")}` },
                  { name: "note", label: "备注（可选）", as: "textarea", rows: 4, placeholder: "给管理员的补充说明" }
                ]}
              />
            </KineticSurface>
          ) : (
            <Notice>
              {full ? `本轮加急名额已满（${settings.priority_used}/${settings.priority_capacity}），暂不接受新的加急。` : "加急服务暂未开放。"} <Link href="/">查看普通征集</Link>
            </Notice>
          )}
        </div>

        <aside className="stack">
          <div className="grid grid-2">
            <Stat label="当前加急定价" value={price} tone="accent" />
            <Stat label="本轮剩余名额" value={`${remaining} / ${settings.priority_capacity}`} tone={remaining > 0 ? "ok" : "warn"} />
          </div>
          <Stat
            label="优先队列积压"
            value={`${backlog.queued} 条`}
            hint={backlog.processing ? `另有 ${backlog.processing} 条处理中` : "付款确认并核实分账后立即入队"}
          />
          <div className="notice notice-info">
            <div className="row" style={{ marginBottom: 6 }}>
              <ShieldCheck size={15} />
              <strong>资金流转与退款保障</strong>
            </div>
            LDC 付款确认后，系统会发起向管理员账户的一次性分账；转账成功或站长核实到账后，链接进入优先队列。付款满 24 小时仍未受理，可在“我的订单”申请全额退款；如 LDC 已转入管理员账户，需先核实转回站点收款账户，再提交原路退款。
          </div>
        </aside>
      </div>
    </div>
  );
}
