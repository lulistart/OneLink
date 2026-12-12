import { session } from "@/lib/auth";
import { auditLog, privacyQueue, staffUsers } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { Badge, Card, Empty, Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "用户与审计" };

export default async function AdminUsersPage() {
  const { user, csrf } = await session();
  const [rows, privacy, logs] = await Promise.all([staffUsers(), privacyQueue(), auditLog()]);
  const owner = user?.role === "OWNER";
  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <h1>用户与审计</h1>
          <p>角色变更会撤销该用户的旧会话；审计记录不保存完整链接或密钥。</p>
        </div>
      </header>

      {!owner ? <Notice tone="info">处理员只读：人员与权限变更需要站长权限。</Notice> : null}

      <Card title={`用户 ${rows.length} 位`}>
        <div className="table-wrap">
          <table>
            <thead><tr><th>用户</th><th>信任等级</th><th>角色</th><th>状态</th><th>提交 / 已付订单</th><th>加入时间</th>{owner ? <th>调整</th> : null}</tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id as string}>
                  <td>{row.name as string}<div className="small muted">@{row.username as string}</div></td>
                  <td>TL{String(row.trust_level)}</td>
                  <td>{row.role === "OWNER" ? <Badge label="站长" tone="accent" /> : row.role === "OPERATOR" ? <Badge label="处理员" tone="info" /> : <Badge label="普通用户" tone="muted" />}</td>
                  <td>{row.banned ? <Badge label="已封禁" tone="danger" /> : <Badge label="正常" tone="ok" />}</td>
                  <td className="nowrap">{String(row.submissions)} / {String(row.paid_orders)}</td>
                  <td className="small nowrap">{fmtDate(row.created_at as string)}</td>
                  {owner ? (
                    <td>
                      {row.id === user?.id ? <span className="small muted">不可自改</span> : (
                        <ActionForm action="role" csrf={csrf} payload={{ id: row.id }} submitLabel="保存" compact className="user-role-form"
                          fields={[
                            { name: "role", as: "select", defaultValue: String(row.role), options: [
                              { value: "USER", label: "普通用户" }, { value: "OPERATOR", label: "处理员" }, { value: "OWNER", label: "站长" }
                            ] },
                            { name: "banned", as: "checkbox", defaultValue: Boolean(row.banned), placeholder: "封禁" }
                          ]} />
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title={`数据删除申请（${privacy.length}）`}>
        {privacy.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>用户</th><th>申请时间</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {privacy.map(row => (
                  <tr key={row.id as string}>
                    <td>{row.name as string}</td>
                    <td className="small nowrap">{fmtDate(row.created_at as string)}</td>
                    <td><Badge label={String(row.state)} tone="warn" /></td>
                    <td>{owner ? (
                      <ActionForm action="privacyResolve" csrf={csrf} payload={{ id: row.user_id }} submitLabel="清理链接" variant="ghost" compact
                        confirmText="将删除该用户已完结记录中的完整链接，未完结订单保留。确认？" />
                    ) : <span className="small muted">需要站长权限</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>没有待处理的删除申请。</Empty>}
      </Card>

      <Card title="审计记录（最近 80 条）">
        {logs.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>详情</th></tr></thead>
              <tbody>
                {logs.map(log => (
                  <tr key={log.id as string}>
                    <td className="small nowrap">{fmtDate(log.created_at as string)}</td>
                    <td className="small">{(log.actor_name as string) || "系统"}</td>
                    <td className="small">{String(log.action)}</td>
                    <td className="mono small">{String(log.target_id || "—")}</td>
                    <td className="mono small">{JSON.stringify(log.detail).slice(0, 160)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>暂无审计记录。</Empty>}
      </Card>
    </div>
  );
}
