import Link from "next/link";
import { session } from "@/lib/auth";
import { notifications } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { Badge, Card, Empty } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "通知中心" };

export default async function NotificationsPage() {
  const { user, csrf } = await session();
  if (!user) return <Card title="通知中心"><Empty>请先 <Link href="/login?returnTo=/notifications">使用 Linux DO 登录</Link>。</Empty></Card>;
  const rows = await notifications(user.id);
  const unread = rows.filter(row => !row.read_at).length;
  return (
    <div className="narrow stack">
      <header className="page-head">
        <div>
          <h1>通知中心</h1>
          <p>提交、中签、处理、补充、结果与退款通知。通知正文不含完整业务链接与支付密钥。</p>
        </div>
        <div className="page-actions">
          {unread ? <Badge label={`${unread} 条未读`} tone="accent" /> : null}
          {unread ? <ActionForm action="notificationRead" csrf={csrf} submitLabel="全部标记已读" variant="ghost" compact /> : null}
        </div>
      </header>
      <Card title={`共 ${rows.length} 条`}>
        {rows.length ? (
          <ul className="timeline">
            {rows.map(row => (
              <li key={row.id as string}>
                <div className="tl-head">
                  <strong>{row.title as string}</strong>
                  <span className="tl-time">{fmtDate(row.created_at as string)}</span>
                  {row.read_at ? <Badge label="已读" tone="muted" /> : <Badge label="未读" tone="accent" />}
                </div>
                {row.body ? <p>{row.body as string}</p> : null}
                {row.reference_id ? <Link className="small" href={`/mine/${row.reference_id}`}>查看相关记录</Link> : null}
              </li>
            ))}
          </ul>
        ) : <Empty>暂时没有通知。</Empty>}
      </Card>
    </div>
  );
}
