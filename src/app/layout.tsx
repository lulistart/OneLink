import type { Metadata } from "next";
import Link from "next/link";
import { Link2 } from "lucide-react";
import "./globals.css";
import { session } from "@/lib/auth";
import { counters, readSettings } from "@/lib/data";
import { Nav, SignOutButton, type NavItem } from "@/components/Nav";
import { ThemeToggle } from "@/components/ThemeToggle";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  try {
    const settings = await readSettings();
    return {
      title: { default: settings.site_name, template: `%s · ${settings.site_name}` },
      description: "提交链接，查看回复与处理结果。支持 Linux DO 登录与 LDC 加急。",
      robots: { index: false, follow: false }
    };
  } catch {
    return { title: "OneLink", robots: { index: false, follow: false } };
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { user } = await session();
  const settings = await readSettings().catch(() => null);
  const stats = await counters(user).catch(() => ({} as Record<string, number>));
  const items: NavItem[] = [
    { href: "/", label: "链接征集" },
    { href: "/priority", label: "LDC 加急" },
    ...(user ? [
      { href: "/mine", label: "我的提交" },
      { href: "/orders", label: "我的订单" },
      { href: "/notifications", label: "通知", badge: stats.unread || 0 }
    ] : [])
  ];
  const staff = user && user.role !== "USER";
  return (
    <html lang="zh-CN" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <div className="shell">
          <header className="topbar">
            <div className="topbar-inner">
              <Link href="/" className="brand">
                <span className="logo"><Link2 size={19} strokeWidth={2.5} /></span>
                {settings?.site_name || "OneLink"}
              </Link>
              <Nav items={items} />
              <div className="topbar-right">
                <ThemeToggle />
                {staff ? <Link className="button button-ghost button-sm admin-entry" href="/admin">管理后台</Link> : null}
                {user ? (
                  <>
                    <Link href="/profile" className="user-chip">
                      {user.avatar
                        ? <img src={user.avatar} alt="" width={26} height={26} referrerPolicy="no-referrer" />
                        : <span className="avatar-fallback">{user.name.slice(0, 1).toUpperCase()}</span>}
                      <span>
                        {user.name}
                        <span className="role-tag"> · {user.role === "OWNER" ? "站长" : user.role === "OPERATOR" ? "处理员" : `TL${user.trust_level}`}</span>
                      </span>
                    </Link>
                    <SignOutButton />
                  </>
                ) : (
                  <Link className="button button-primary button-sm" href="/login">Linux DO 登录</Link>
                )}
              </div>
            </div>
          </header>
          <main className="main">{children}</main>
          <footer className="footer">
            <div className="footer-inner">
              <span>{settings?.site_name || "OneLink"} · 让链接收集与处理更简单</span>
              <span>Linux DO 授权登录 · 链接加密保存</span>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
