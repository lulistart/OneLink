"use client";

import { useState } from "react";
import { demoSignIn } from "@/lib/client";

export function DemoSignIn({ enabled }: { enabled: boolean }) {
  const [busy, setBusy] = useState<"" | "owner" | "member">("");
  const [error, setError] = useState("");
  if (!enabled) return null;
  const run = async (person: "owner" | "member") => {
    setBusy(person); setError("");
    try { await demoSignIn(person); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "演示登录失败"); setBusy(""); }
  };
  return (
    <div className="login-actions">
      <button type="button" className="button button-ghost" disabled={!!busy} onClick={() => run("owner")}>
        {busy === "owner" ? "登录中…" : "本机演示：站长身份登录"}
      </button>
      <button type="button" className="button button-ghost" disabled={!!busy} onClick={() => run("member")}>
        {busy === "member" ? "登录中…" : "本机演示：普通用户登录"}
      </button>
      {error ? <p className="form-error">{error}</p> : null}
    </div>
  );
}
