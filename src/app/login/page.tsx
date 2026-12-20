import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { loginDestination, session } from "@/lib/auth";
import { demoMode, oauthConfigured } from "@/lib/env";
import { Notice } from "@/components/ui";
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
    <div className="stack">
      <section className="login-atelier">
        <div className="login-visual">
          <div className="login-visual-art">
            <img className="login-visual-img" src="/visuals/campus-pass-hero.jpg" alt="Google One 学生优惠通行证立体插画" />
          </div>
          <div className="login-manifesto">
            <h2>精准调度每一条<br />值得被认真处理的链接</h2>
            <p>使用 Linux DO 官方授权登录，不接收密码，业务链接全程加密保存。</p>
          </div>
        </div>

        <div className="login-panel">
          <div className="login-panel-head">
            <h1>使用 Linux DO 登录</h1>
            <p>登录仅用于确认身份与信任等级，不会自动提交链接或发起支付。</p>
          </div>
          {params.error ? <Notice tone="danger">{params.error}</Notice> : null}
          <div className="login-actions">
            {oauth ? (
              <a className="button button-primary" href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
                跳转 Linux DO 官方授权页 <ArrowRight size={16} />
              </a>
            ) : (
              <Notice tone="warn">站长尚未配置 Linux DO Connect 客户端，正式登录入口暂不可用。</Notice>
            )}
            <DemoSignIn enabled={demo} />
          </div>
          <p className="small muted">登录成功后将自动返回原本要访问的页面。</p>
        </div>
      </section>
    </div>
  );
}
