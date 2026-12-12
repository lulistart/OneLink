"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/client";

export type Field = {
  name: string;
  label?: string;
  as?: "text" | "textarea" | "select" | "checkbox" | "hidden" | "datetime-local" | "number" | "password";
  options?: { value: string; label: string }[];
  required?: boolean;
  placeholder?: string;
  defaultValue?: string | number | boolean | string[];
  help?: string;
  rows?: number;
  coerce?: "number" | "boolean" | "string" | "list";
  visibleWhen?: { field: string; equals: string };
  min?: number;
  max?: number;
  span?: "full" | "half";
};

function initial(fields: Field[]) {
  const state: Record<string, string | boolean> = {};
  for (const field of fields) {
    const value = field.defaultValue;
    state[field.name] = typeof value === "boolean" ? value
      : Array.isArray(value) ? value.join("\n")
        : value === undefined || value === null ? "" : String(value);
  }
  return state;
}

export function ActionForm({
  action, fields = [], payload = {}, csrf, submitLabel = "提交", confirmText, successText, redirect,
  description, compact = false, variant = "primary", disabled = false, className = ""
}: {
  action: string; fields?: Field[]; payload?: Record<string, unknown>; csrf: string;
  submitLabel?: string; confirmText?: string; successText?: string; redirect?: string;
  description?: string; compact?: boolean; variant?: "primary" | "danger" | "ghost"; disabled?: boolean; className?: string;
}) {
  const router = useRouter();
  const [values, setValues] = useState(() => initial(fields));
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const visible = (field: Field) => !field.visibleWhen || values[field.visibleWhen.field] === field.visibleWhen.equals;

  const change = (name: string, value: string | boolean) => setValues(current => ({ ...current, [name]: value }));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === "busy" || (confirmText && !window.confirm(confirmText))) return;
    setState("busy"); setError(""); setMessage("");
    const input: Record<string, unknown> = { ...payload };
    for (const field of fields) {
      if (!visible(field)) continue;
      const raw = values[field.name];
      if (field.as === "checkbox" || field.coerce === "boolean") { input[field.name] = Boolean(raw); continue; }
      if (field.as === "datetime-local") {
        const text = String(raw || "").trim();
        if (!text) { input[field.name] = null; continue; }
        const parsed = new Date(`${text}+08:00`);
        input[field.name] = Number.isNaN(parsed.getTime()) ? text : parsed.toISOString();
        continue;
      }
      if (field.coerce === "number" && String(raw).trim() !== "") { input[field.name] = Number(raw); continue; }
      if (field.coerce === "list") {
        input[field.name] = String(raw).split(/[\n,]/).map(item => item.trim()).filter(Boolean);
        continue;
      }
      input[field.name] = typeof raw === "string" ? raw : String(raw ?? "");
    }
    try {
      const result = await runAction(action, input, csrf);
      const checkout = typeof result?.checkout === "string" ? result.checkout : "";
      if (checkout) {
        const checkoutUrl = new URL(checkout, window.location.origin);
        const orderPath = /^\/api\/orders\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/checkout$/i;
        if (checkoutUrl.origin !== window.location.origin || checkoutUrl.search || checkoutUrl.hash || !orderPath.test(checkoutUrl.pathname)) {
          throw new Error("支付地址无效，请刷新页面后重试");
        }
        const form = document.createElement("form");
        form.method = "post";
        form.action = checkoutUrl.pathname;
        form.hidden = true;
        const token = document.createElement("input");
        token.type = "hidden";
        token.name = "csrf";
        token.value = csrf;
        form.append(token);
        document.body.append(form);
        form.requestSubmit();
        return;
      }
      setState("done");
      setMessage(result?.message ? String(result.message) : successText || "操作已完成");
      if (action === "submit" && result?.id) { router.replace(`/mine/${result.id}`); router.refresh(); return; }
      if (action === "reply") setValues(initial(fields));
      if (redirect) { router.push(redirect); router.refresh(); return; }
      router.refresh();
      setTimeout(() => setState("idle"), 800);
    } catch (cause) {
      setState("idle");
      setError(cause instanceof Error ? cause.message : "操作失败，请稍后重试");
    }
  }

  return (
    <form className={`action-form ${compact ? "action-form-compact" : ""} ${className}`.trim()} onSubmit={submit}>
      {description ? <p className="form-desc">{description}</p> : null}
      <div className="form-grid">
        {fields.filter(visible).map(field => field.as === "hidden" ? (
          <input key={field.name} type="hidden" name={field.name} value={String(values[field.name] ?? "")} />
        ) : (
          <label key={field.name} className={`field field-${field.span || (field.as === "textarea" || field.as === "checkbox" ? "full" : "half")}`}>
            {field.as !== "checkbox" && field.label ? (
              <span className="field-label">
                {field.label}
                {field.required ? <em>*</em> : null}
              </span>
            ) : null}
            {field.as === "textarea" ? (
              <textarea
                name={field.name} rows={field.rows || 3} required={field.required} placeholder={field.placeholder}
                value={String(values[field.name] ?? "")} onChange={event => change(field.name, event.target.value)}
              />
            ) : field.as === "select" ? (
              <select name={field.name} required={field.required} value={String(values[field.name] ?? "")}
                onChange={event => change(field.name, event.target.value)}>
                {(field.options || []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : field.as === "checkbox" ? (
              <span className="checkbox">
                <input type="checkbox" name={field.name} required={field.required} checked={Boolean(values[field.name])}
                  onChange={event => change(field.name, event.target.checked)} />
                <span>{field.placeholder || field.label}</span>
              </span>
            ) : (
              <input
                name={field.name} type={field.as || "text"} required={field.required} placeholder={field.placeholder}
                value={String(values[field.name] ?? "")} min={field.min} max={field.max}
                onChange={event => change(field.name, event.target.value)}
              />
            )}
            {field.help ? <span className="field-help">{field.help}</span> : null}
          </label>
        ))}
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {message ? <p className="form-success" role="status">{message}</p> : null}
      <button className={`button button-${variant}`} type="submit" disabled={disabled || state === "busy" || (state === "done" && !!(redirect || action === "submit" || action === "priority"))}>
        {state === "busy" ? "处理中…" : submitLabel}
      </button>
    </form>
  );
}
