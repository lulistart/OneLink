import Link from "next/link";
import { redirect } from "next/navigation";
import { isActiveStaff, session } from "@/lib/auth";
import { demoMode } from "@/lib/env";
import { AdminTabs } from "@/components/AdminTabs";
import { DemoSignIn } from "@/components/DemoSignIn";
import { AutoRefresh } from "@/components/RevealLink";
import { Card, Notice } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await session();
  if (!user) redirect("/login?returnTo=/admin");
  if (!isActiveStaff(user)) {
    return (
      <div className="stack">
        <Notice tone="danger">
          {user.banned
            ? "当前账号已暂停使用管理后台权限，已有个人记录仍可在前台查看。"
            : `此区域仅对站长与处理员开放。你当前以「${user.name}」登录，角色是普通用户，因此没有任务管理入口。`}
        </Notice>
        <Card title="怎么拿到管理权限">
          <div className="stack">
            <p className="small">本地演示：用演示站长身份登录即可看到任务管理、队列、订单与设置。</p>
            <DemoSignIn enabled={demoMode()} />
            <hr />
            <p className="small">
              真实账号：你的 Linux DO 用户 ID 是 <code className="mono">{user.linuxdo_id}</code>。
              把它填进 <code className="mono">.env.local</code> 的 <code className="mono">ADMIN_LINUXDO_IDS</code> 并重启服务，
              你就会以站长身份登录；也可以由站长在「用户与审计」里把你的角色改成站长或处理员。
            </p>
            <div className="row">
              <Link className="button button-ghost button-sm" href="/">返回任务广场</Link>
              <Link className="button button-ghost button-sm" href="/profile">查看我的资料</Link>
            </div>
          </div>
        </Card>
      </div>
    );
  }
  return (
    <div className="admin-shell">
      <AutoRefresh seconds={15} />
      <aside className="admin-sidebar">
        <div className="sidebar-heading"><span className="eyebrow">WORKSPACE</span><strong>链接管理</strong>
          <span className="small muted">{user.role === "OWNER" ? "站长工作台" : "处理员工作台"}</span></div>
        <AdminTabs owner={user.role === "OWNER"} />
      </aside>
      <div className="admin-content">{children}</div>
    </div>
  );
}
