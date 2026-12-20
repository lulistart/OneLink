"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * 指针追踪高光 + 微物理 3D 倾角交互容器。
 * 仅在 pointermove 时写入 CSS 变量，保持 GPU 合成层 60fps 流畅度。
 */
export function KineticSurface({
  as = "div",
  className = "",
  tilt = false,
  stagger = 0,
  children
}: {
  as?: "div" | "article" | "section";
  className?: string;
  tilt?: boolean;
  stagger?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);

  function handleMove(event: React.PointerEvent<HTMLElement>) {
    const el = ref.current;
    if (!el || event.pointerType !== "mouse") return;
    const rect = el.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    el.style.setProperty("--mx", `${x.toFixed(1)}px`);
    el.style.setProperty("--my", `${y.toFixed(1)}px`);
    if (tilt) {
      const nx = (x / rect.width - 0.5) * 2;
      const ny = (y / rect.height - 0.5) * 2;
      el.style.setProperty("--rx", `${(-ny * 2.2).toFixed(2)}deg`);
      el.style.setProperty("--ry", `${(nx * 2.6).toFixed(2)}deg`);
    }
  }

  function handleLeave() {
    const el = ref.current;
    if (!el) return;
    if (tilt) {
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
    }
  }

  const style = stagger > 0 ? ({ "--stagger": `${stagger * 55}ms` } as CSSProperties) : undefined;
  const Tag = as;
  return (
    <Tag
      ref={ref as never}
      className={`kinetic-surface ${tilt ? "kinetic-tilt" : ""} ${className}`.trim()}
      style={style}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
    >
      {children}
    </Tag>
  );
}

/** 顶部 2px 物理顺滑滚动进度细线。 */
export function ScrollProgress() {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = barRef.current;
      if (!el) return;
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = scrollable > 0 ? Math.min(1, Math.max(0, window.scrollY / scrollable)) : 0;
      el.style.transform = `scaleX(${ratio.toFixed(4)})`;
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  return <div ref={barRef} className="scroll-progress" aria-hidden="true" />;
}

/** 实时北京时间（UTC+8）等宽遥测时钟，客户端挂载后激活以杜绝 hydration 差异。 */
export function LiveClock() {
  const [clock, setClock] = useState("--:--:--");

  useEffect(() => {
    const fmt = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
    const tick = () => setClock(fmt.format(new Date()));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  return <span className="mono live-clock" aria-label="北京时间">{clock} CST</span>;
}
