import Link from "next/link";
import { session } from "@/lib/auth";
import { counters, notifications, ownOrders, ownSubmissions } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { Badge, Card, Empty, KeyValue, Notice, Stat } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "个人资料" };

export default async function ProfilePage() {
  const { user, csrf } = await session();
  if (!user) return <Card title="个人资料"><Empty>请先 <Link href="/login?returnTo=/profile">使用 Linux DO 登录</Link>。</Empty></Card>;
  const [stats, subs, orders, notes] = await Promise.all([
    counters(user), ownSubmissions(user.id), ownOrders(user.id), notifications(user.id)
  ]);
  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <span className="eyebrow">IDENTITY VAULT</span>
          <h1>个人资料</h1>
          <p>身份来自 Linux DO Connect，昵称与头像变化只更新展示资料，不改变历史订单与参与次数。</p>
        </div>
      </header>

      <div className="grid grid-2">
        <Card title="账号信息">
          <KeyValue rows={[
            ["昵称", user.name],
            ["Linux DO 用户名", `@${user.username}`],
            ["Linux DO 用户 ID", <code key="id" className="mono">{user.linuxdo_id}</code>],
            ["信任等级", `TL${user.trust_level}`],
            ["本站角色", user.role === "OWNER" ? "站长" : user.role === "OPERATOR" ? "处理员" : "普通用户"],
            ["提交记录", `${subs.length} 条`],
            ["加急订单", `${orders.length} 笔`],
            ["未读通知", `${notes.filter(note => !note.read_at).length} 条`]
          ]} />
          <Notice tone="info">本站不保存 Linux DO 访问令牌，也不会记录你的 Linux DO 密码。</Notice>
        </Card>

        <div className="stack">
          <div className="grid grid-3">
            <Stat label="待处理" value={stats.queued || 0} />
            <Stat label="处理中" value={stats.processing || 0} tone="accent" />
            <Stat label="成功" value={stats.succeeded || 0} tone="ok" />
          </div>
          <Card title="数据删除申请">
            <p className="small muted">
              可申请删除已完结记录中的完整业务链接；未完结订单、退款异常与正在处理的争议会暂缓清理，直到问题处理完成。
              备份中的已删链接可能额外保留到备份轮换结束。
            </p>
            <ActionForm action="privacyRequest" csrf={csrf} submitLabel="提交删除申请" variant="ghost"
              confirmText="提交后站长会核对并删除可清理的完整链接。确认提交？" />
          </Card>
        </div>
      </div>

      <Card title="最近通知">
        {notes.slice(0, 8).length ? (
          <ul className="timeline">
            {notes.slice(0, 8).map(note => (
              <li key={note.id as string}>
                <div className="tl-head">
                  <strong>{note.title as string}</strong>
                  <span className="tl-time">{fmtDate(note.created_at as string)}</span>
                  {!note.read_at ? <Badge label="未读" tone="accent" /> : null}
                </div>
                {note.body ? <p>{note.body as string}</p> : null}
              </li>
            ))}
          </ul>
        ) : <Empty>暂无通知。</Empty>}
      </Card>
    </div>
  );
}
