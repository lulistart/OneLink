"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { readLink } from "@/lib/client";

export function RevealLink({ submissionId, label = "查看完整链接" }: { submissionId: string; label?: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  async function reveal() {
    setLoading(true); setError("");
    try { setLink(await readLink(submissionId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "读取失败"); }
    finally { setLoading(false); }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("剪贴板不可用，请手动选中复制");
    }
  }

  if (link) {
    return (
      <div className="link-reveal">
        <code>{link}</code>
        <div className="link-reveal-action">
          <button type="button" className="button button-primary button-sm" onClick={copy}>{copied ? "已复制" : "复制链接"}</button>
          <a className="button button-ghost button-sm" href={link} target="_blank" rel="noopener noreferrer nofollow">新窗口打开</a>
        </div>
        {error ? <span className="form-error">{error}</span> : null}
      </div>
    );
  }
  return (
    <span className="link-reveal-action">
      <button type="button" className="button button-ghost button-sm" onClick={reveal} disabled={loading}>
        {loading ? "解密中…" : label}
      </button>
      {error ? <span className="form-error">{error}</span> : null}
    </span>
  );
}

/** 后台看板 15 秒轮询：只刷新服务端组件，不打断正在填写的表单。 */
export function AutoRefresh({ seconds = 15 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}

export function RefreshButton({ label = "刷新数据" }: { label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="button button-ghost" disabled={busy} onClick={() => {
      setBusy(true); router.refresh(); setTimeout(() => setBusy(false), 600);
    }}>{busy ? "刷新中…" : label}</button>
  );
}
