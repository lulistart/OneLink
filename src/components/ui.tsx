import type { ReactNode } from "react";

export function Card({ title, actions, children, tone, className = "" }: {
  title?: ReactNode; actions?: ReactNode; children: ReactNode; tone?: "danger" | "warn" | "muted"; className?: string;
}) {
  return (
    <section className={`card ${tone ? `card-${tone}` : ""} ${className}`.trim()}>
      {(title || actions) && (
        <header className="card-head">
          {title ? <h2>{title}</h2> : <span />}
          {actions ? <div className="card-actions">{actions}</div> : null}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Badge({ label, tone = "muted" }: { label: ReactNode; tone?: string }) {
  return <span className={`badge badge-${tone}`}>{label}</span>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: "accent" | "ok" | "warn" | "danger" }) {
  return (
    <div className={`stat ${tone ? `stat-${tone}` : ""}`.trim()}>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Progress({ value, max, label }: { value: number; max: number; label?: string }) {
  const percent = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="progress-group">
      <div className="progress-caption">
        <span>已征集 · {percent}%</span>
        <strong>{value}<span className="muted"> / {max}</span></strong>
      </div>
      <div className="progress" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label || "名额进度"}>
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub ? <p>{sub}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "danger" | "ok"; children: ReactNode }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([key, value], index) => (
        <div key={index}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
