"use client";

export async function runAction(action: string, input: Record<string, unknown>, csrf: string, idem?: string) {
  const key = idem || (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const response = await fetch("/api/action", {
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify({ action, input, idem: key })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || "操作失败，请稍后重试");
  return data.result as Record<string, any>;
}

export async function readLink(submissionId: string) {
  const response = await fetch(`/api/submissions/${submissionId}/link`, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || "读取链接失败");
  return data.link as string;
}

export async function signOut(csrf = "") {
  await fetch("/api/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrf } : {}) },
    body: JSON.stringify({ mode: "logout" })
  });
  location.href = "/";
}

export async function demoSignIn(person: "owner" | "member") {
  const response = await fetch("/api/auth/session", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "demo", person })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || "演示登录失败");
  if (person === "owner") location.href = "/admin";
  else location.reload();
}
