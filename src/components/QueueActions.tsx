"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { readLink, runAction } from "@/lib/client";

/** 列表内按需解密完整链接：一次点击只取一条，服务端会写 LINK_VIEWED 审计。 */
export function LinkCell({ submissionId, host }: { submissionId: string; host: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  async function reveal() {
    setBusy(true); setError("");
    try { setLink(await readLink(submissionId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "读取失败"); }
    finally { setBusy(false); }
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

  return (
    <div className="link-cell">
      <div className="mono small">{host}</div>
      {link ? (
        <>
          <code className="mono small link-cell-full">{link}</code>
          <div className="table-actions">
            <button type="button" className="button button-primary button-sm" onClick={copy}>{copied ? "已复制" : "复制链接"}</button>
            <a className="button button-ghost button-sm" href={link} target="_blank" rel="noopener noreferrer nofollow">打开</a>
          </div>
        </>
      ) : (
        <div className="table-actions">
          <button type="button" className="button button-ghost button-sm" disabled={busy} onClick={reveal}>
            {busy ? "解密中…" : "显示链接"}
          </button>
        </div>
      )}
      {error ? <span className="form-error small">{error}</span> : null}
    </div>
  );
}

/** 管理员自主选择记录，列表默认优先显示已付款加急。 */
export function ClaimButton({ submissionId, csrf }: { submissionId: string; csrf: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function claim() {
    setBusy(true); setError("");
    try {
      await runAction("claim", { id: submissionId }, csrf);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "领取失败");
    } finally { setBusy(false); }
  }

  return (
    <span className="link-reveal-action">
      <button type="button" className="button button-primary button-sm" disabled={busy} onClick={claim}>
        {busy ? "处理中…" : "开始处理"}
      </button>
      {error ? <span className="form-error small">{error}</span> : null}
    </span>
  );
}

/** 结果登记：成功后只通知用户；失败必须填写用户可见原因（加急记录会自动进入退款）。 */
export function ResultButtons({ submissionId, csrf, context = "本次链接提交", priority = false, action = "result" }: {
  submissionId: string; csrf: string; context?: string; priority?: boolean; action?: "result" | "quickResult";
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [status, setStatus] = useState<"SUCCEEDED" | "FAILED" | "">("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (status && !dialog.current?.open) dialog.current?.showModal();
    if (!status && dialog.current?.open) dialog.current.close();
  }, [status]);

  function open(value: "SUCCEEDED" | "FAILED") {
    setBody(""); setError(""); setStatus(value);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!status || busy) return;
    setBusy(true); setError("");
    try {
      await runAction(action, { id: submissionId, status, body }, csrf);
      setStatus("");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally { setBusy(false); }
  }

  return (
    <div className="link-reveal-action">
      <button type="button" className="button button-ghost button-sm" onClick={() => open("SUCCEEDED")}>标记成功</button>
      <button type="button" className="button button-danger button-sm" onClick={() => open("FAILED")}>标记失败</button>
      <dialog ref={dialog} className="result-dialog" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); if (!busy) setStatus(""); }}>
        <form className="stack" onSubmit={submit}>
          <div><h2 id={titleId}>{status === "FAILED" ? "标记处理失败" : "标记处理成功"}</h2><p className="small muted">{context}</p></div>
          <label className="field">
            <span className="field-label">给用户的回复{status === "FAILED" ? "（必填）" : "（可选）"}</span>
            <textarea autoFocus rows={4} value={body} onChange={event => setBody(event.target.value)}
              required={status === "FAILED"} maxLength={4000} placeholder="说明本次链接的处理结果…" />
          </label>
          {priority && status === "FAILED" ? <p className="small muted">失败后进入退款流程；若 LDC 已转入管理员账户，站长需先核对资金转回。</p> : null}
          {error ? <p role="alert" className="form-error">{error}</p> : null}
          <div className="dialog-actions">
            <button type="button" className="button button-ghost" disabled={busy} onClick={() => setStatus("")}>取消</button>
            <button type="submit" className={`button button-${status === "FAILED" ? "danger" : "primary"}`} disabled={busy}>
              {busy ? "保存中…" : "保存结果并通知用户"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
