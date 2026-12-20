import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { loginDestination, session } from "@/lib/auth";
import { demoMode, oauthConfigured } from "@/lib/env";
import { Card, Notice } from "@/components/ui";
import { DemoSignIn } from "@/components/DemoSignIn";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; returnTo?: string }> }) {
  const { user } = await session();
  const params = await searchParams;
  const returnTo = params.returnTo && params.returnTo.startsWith("/") && !params.returnTo.startsWith("//") ? params.returnTo : "/";
  if (user) redirect(loginDestination(user, returnTo));
  const oauth = oauthConfigured();
  const demo = demoMode();
  if (oauth && !demo && !params.error) redirect(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  return (
    <div className="login-wrap stack">
      <div className="login-brand">
        <span className="login-brand-icon">
          <Image src="/icon.svg" alt="" width={28} height={28} unoptimized />
        </span>
        <h1>使用 Linux DO 登录</h1>
        <p>登录以参与链接征集、抽签与加急处理</p>
      </div>
      <Card>
        <p className="small muted">
          登录只用于建立本站身份、展示昵称与信任等级、判断参与资格。本站不接收 Linux DO 密码，
          也不会向你索取业务链接以外的信息。
        </p>
        {params.error ? <Notice tone="danger">{params.error}</Notice> : null}
        <div className="login-actions">
          {oauth ? (
            <a className="button button-primary" href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
              跳转 Linux DO 官方授权页
            </a>
          ) : (
            <Notice tone="warn">站长尚未配置 Linux DO Connect 客户端，正式登录入口暂不可用。</Notice>
          )}
          <DemoSignIn enabled={demo} />
        </div>
        <p className="small muted">登录成功后回到你原本要访问的页面，不会自动提交链接，也不会自动发起支付。</p>
      </Card>
      <p className="small muted" style={{ textAlign: "center" }}>
        <Link href="/">返回任务广场</Link>
      </p>
    </div>
  );
}
