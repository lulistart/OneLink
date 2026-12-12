"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, CreditCard, Inbox, Layers, Settings2, Users } from "lucide-react";

const TABS = [
  { href: "/admin", label: "链接收件箱", icon: Inbox, owner: false },
  { href: "/admin/tasks", label: "征集任务", icon: Layers, owner: false },
  { href: "/admin/orders", label: "订单与退款", icon: CreditCard, owner: true },
  { href: "/admin/users", label: "用户管理", icon: Users, owner: true },
  { href: "/admin/settings", label: "站点设置", icon: Settings2, owner: true }
];

export function AdminTabs({ owner = false }: { owner?: boolean }) {
  const pathname = usePathname();
  const active = (href: string) => (href === "/admin" ? pathname === "/admin" || pathname.startsWith("/admin/queue") : pathname === href || pathname.startsWith(`${href}/`));
  return (
    <nav className="admin-nav" aria-label="管理导航">
      {TABS.filter(tab => owner || !tab.owner).map(tab => (
        <Link key={tab.href} href={tab.href} aria-current={active(tab.href) ? "page" : undefined} className={active(tab.href) ? "active" : undefined}>
          <tab.icon size={18} />{tab.label}
        </Link>
      ))}
      <Link className="sidebar-return" href="/"><ArrowUpRight size={18} />返回前台</Link>
    </nav>
  );
}
