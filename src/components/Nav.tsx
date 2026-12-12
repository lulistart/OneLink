"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavItem = { href: string; label: string; badge?: number };

export function Nav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));
  if (!items.length) return null;
  return (
    <nav className="nav">
      {items.map(item => (
        <Link key={item.href} href={item.href} className={active(item.href) ? "active" : undefined}>
          {item.label}
          {item.badge ? <span className="badge badge-accent" style={{ marginLeft: 6 }}>{item.badge}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

export function SignOutButton() {
  return (
    <button type="button" className="button button-ghost button-sm" onClick={async () => {
      await fetch("/api/auth/session", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "logout" })
      });
      location.href = "/";
    }}>退出</button>
  );
}
