"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const PERKS = [
  {
    id: "gemini",
    pill: "AI Pro",
    title: "Gemini 旗舰模型",
    desc: "深度研究 · 代码推理 · NotebookLM Plus",
    color: "#2250E6"
  },
  {
    id: "storage",
    pill: "2 TB 空间",
    title: "2 TB 云端存储",
    desc: "Google Drive · 相册原画备份 · Gmail",
    color: "#15803D"
  },
  {
    id: "student",
    pill: "12 个月",
    title: "高校学生专属优惠",
    desc: "学生资格认证 · 一键提交链接核验",
    color: "#EE6328"
  }
] as const;

/**
 * 暖纸质工作室风格 Google One 学生优惠互动主舞台：
 * - 统一暖米色纸张纹理画幅，彻底告别厚重黑块割裂感
 * - 左侧承接编辑感双语排版与实时社区指标
 * - 右侧无缝融合定制 3D 校园通行证立体视觉（鼠标视差微悬浮）+ 轻盈磨砂权益切换条
 */
export function GoogleOneShowcase({ children }: { children?: ReactNode }) {
  const stageRef = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setActive(prev => (prev + 1) % PERKS.length);
    }, 3800);
    return () => window.clearInterval(timer);
  }, [paused]);

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const el = stageRef.current;
    if (!el || event.pointerType !== "mouse") return;
    const rect = el.getBoundingClientRect();
    const nx = (event.clientX - rect.left) / rect.width - 0.5;
    const ny = (event.clientY - rect.top) / rect.height - 0.5;
    el.style.setProperty("--px", `${(nx * -12).toFixed(1)}px`);
    el.style.setProperty("--py", `${(ny * -9).toFixed(1)}px`);
    el.style.setProperty("--pr", `${(nx * 2.2).toFixed(2)}deg`);
  }

  function onPointerLeave() {
    const el = stageRef.current;
    if (!el) return;
    el.style.setProperty("--px", "0px");
    el.style.setProperty("--py", "0px");
    el.style.setProperty("--pr", "0deg");
    setPaused(false);
  }

  const perk = PERKS[active];

  return (
    <section
      ref={stageRef}
      className="folio-hero"
      onPointerMove={onPointerMove}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={onPointerLeave}
      aria-label="链接征集与 Google One 学生优惠"
    >
      <div className="folio-ribbon" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>

      <div className="folio-left">{children}</div>

      <div className="folio-visual">
        <div className="folio-art-stage">
          <img
            className="folio-art-img"
            src="/visuals/campus-pass-hero.jpg"
            alt="Google One 学生优惠通行证立体插画"
          />
        </div>

        <div className="folio-perk-dock">
          <div className="folio-perk-live" key={perk.id}>
            <span className="folio-perk-dot" style={{ background: perk.color }} aria-hidden="true" />
            <div className="folio-perk-copy">
              <strong>{perk.title}</strong>
              <span>{perk.desc}</span>
            </div>
          </div>

          <div className="folio-perk-tabs" role="tablist" aria-label="Google One 学生权益">
            {PERKS.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={idx === active}
                className={`folio-perk-tab${idx === active ? " is-active" : ""}`}
                onClick={() => setActive(idx)}
              >
                <span>{item.pill}</span>
                <i />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
