import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import "./globals.css";
import { session } from "@/lib/auth";
import { counters, readSettings } from "@/lib/data";
import { demoMode } from "@/lib/env";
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
  const staff = user && user.role !== "USER";
  const items: NavItem[] = !user || staff ? [] : [
      { href: "/mine", label: "我的提交" },
      { href: "/orders", label: "我的订单" },
      { href: "/notifications", label: "通知", badge: stats.unread || 0 }
  ];
  return (
    <html lang="zh-CN" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <div className="shell">
          <header className="topbar">
            <div className="topbar-inner">
              <Link href={staff ? "/admin" : "/"} className="brand">
                <span className="logo"><Image src="/icon.svg" alt="" width={28} height={28} unoptimized preload /></span>
                {settings?.site_name || "OneLink"}
              </Link>
              <Nav items={items} />
              <div className="topbar-right">
                <ThemeToggle />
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
                  <a className="button button-primary button-sm" href={demoMode() ? "/login" : "/api/auth/login"}>Linux DO 登录</a>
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
