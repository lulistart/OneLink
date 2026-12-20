"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CreditCard, Inbox, Layers, Settings2, Users } from "lucide-react";

const TABS = [
  { href: "/admin", label: "链接收件箱", num: "01", icon: Inbox, owner: false },
  { href: "/admin/tasks", label: "征集任务", num: "02", icon: Layers, owner: false },
  { href: "/admin/orders", label: "订单与退款", num: "03", icon: CreditCard, owner: true },
  { href: "/admin/users", label: "用户管理", num: "04", icon: Users, owner: true },
  { href: "/admin/settings", label: "站点设置", num: "05", icon: Settings2, owner: true }
];

export function AdminTabs({ owner = false }: { owner?: boolean }) {
  const pathname = usePathname();
  const active = (href: string) => (href === "/admin" ? pathname === "/admin" || pathname.startsWith("/admin/queue") : pathname === href || pathname.startsWith(`${href}/`));
  return (
    <nav className="admin-nav" aria-label="管理导航">
      {TABS.filter(tab => owner || !tab.owner).map(tab => (
        <Link key={tab.href} href={tab.href} aria-current={active(tab.href) ? "page" : undefined} className={active(tab.href) ? "active" : undefined}>
          <tab.icon size={17} />
          <span>{tab.label}</span>
          <span className="admin-nav-num">{tab.num}</span>
        </Link>
      ))}
    </nav>
  );
}
