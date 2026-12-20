"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const SLIDES = [
  {
    id: "gemini",
    tag: "GEMINI AI PRO",
    headline: "Gemini 旗舰模型",
    metric: "AI Pro",
    sub: "深度研究 · 代码推理 · NotebookLM Plus",
    accent: "#4285F4"
  },
  {
    id: "storage",
    tag: "CLOUD STORAGE",
    headline: "2 TB 云端空间",
    metric: "2 TB",
    sub: "Google Drive · 相册原画备份 · Gmail",
    accent: "#34A853"
  },
  {
    id: "student",
    tag: "STUDENT PERK",
    headline: "学生专属优惠",
    metric: "12 个月",
    sub: "高校资格认证 · 一键提交链接核验",
    accent: "#FBBC04"
  }
] as const;

/**
 * 统一的一体化 Google One 学生优惠 Hero 交互舞台：
 * - 底层一整张 60fps 全宽 Canvas 四色流光极光 + 星尘粒子，左右共享同一光影空间
 * - 左栏承载极简标题与实时磨砂指标胶囊
 * - 右栏悬浮 3D 全息 Google One Student Pass（四色旋转光环 + 鼠标视差 + 自动/手动权益轮播）
 */
export function GoogleOneShowcase({ children }: { children?: ReactNode }) {
  const stageRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setActive(prev => (prev + 1) % SLIDES.length);
    }, 3600);
    return () => window.clearInterval(timer);
  }, [paused]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = stage.clientWidth || 1240;
    let height = stage.clientHeight || 310;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let raf = 0;

    const orbs = [
      { color: [66, 133, 244], baseX: 0.16, baseY: 0.25, r: 0.36, sx: 0.00055, sy: 0.00045, p: 0.2 }, // Blue
      { color: [234, 67, 53], baseX: 0.72, baseY: 0.22, r: 0.32, sx: 0.0005, sy: 0.00065, p: 1.7 },  // Red
      { color: [251, 188, 4], baseX: 0.84, baseY: 0.78, r: 0.3, sx: 0.00065, sy: 0.0005, p: 3.1 },   // Yellow
      { color: [52, 168, 83], baseX: 0.48, baseY: 0.82, r: 0.32, sx: 0.00045, sy: 0.0006, p: 4.5 }   // Green
    ];

    const sparks = Array.from({ length: 34 }, (_, idx) => ({
      x: Math.random(),
      y: Math.random(),
      vy: 0.00016 + Math.random() * 0.00024,
      size: idx % 5 === 0 ? 2.2 : 1.15,
      phase: Math.random() * Math.PI * 2,
      color: ["#8ab4f8", "#f28b82", "#fdd663", "#81c995", "#c4b5fd"][idx % 5]
    }));

    function resize() {
      width = Math.max(300, stage!.clientWidth);
      height = Math.max(240, stage!.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas!.width = Math.floor(width * dpr);
      canvas!.height = Math.floor(height * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(t: number) {
      ctx!.clearRect(0, 0, width, height);
      ctx!.fillStyle = "#080b14";
      ctx!.fillRect(0, 0, width, height);

      ctx!.globalCompositeOperation = "lighter";
      for (const orb of orbs) {
        const cx = (orb.baseX + Math.sin(t * orb.sx + orb.p) * 0.09) * width;
        const cy = (orb.baseY + Math.cos(t * orb.sy + orb.p) * 0.14) * height;
        const radius = Math.max(width * 0.34, height * 1.05) * (orb.r / 0.34);
        const grad = ctx!.createRadialGradient(cx, cy, 0, cx, cy, radius);
        const [r, g, b] = orb.color;
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.24)`);
        grad.addColorStop(0.52, `rgba(${r}, ${g}, ${b}, 0.08)`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx!.fillStyle = grad;
        ctx!.beginPath();
        ctx!.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.globalCompositeOperation = "source-over";

      // Subtle architectural orbital curves spanning the right focus area
      ctx!.save();
      ctx!.translate(width * 0.74, height * 0.5);
      ctx!.strokeStyle = "rgba(255, 255, 255, 0.055)";
      ctx!.lineWidth = 1;
      for (let i = 0; i < 2; i++) {
        ctx!.save();
        ctx!.rotate(t * (i === 0 ? 0.00016 : -0.00012) + i * 1.1);
        ctx!.beginPath();
        ctx!.ellipse(0, 0, height * (1.05 + i * 0.32), height * (0.58 - i * 0.08), 0, 0, Math.PI * 2);
        ctx!.stroke();
        ctx!.restore();
      }
      ctx!.restore();

      for (const s of sparks) {
        if (!reduced) {
          s.y -= s.vy;
          if (s.y < -0.05) { s.y = 1.05; s.x = Math.random(); }
        }
        const twinkle = 0.3 + 0.7 * Math.abs(Math.sin(t * 0.0017 + s.phase));
        ctx!.globalAlpha = twinkle * 0.75;
        ctx!.fillStyle = s.color;
        ctx!.beginPath();
        ctx!.arc(s.x * width, s.y * height, s.size, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.globalAlpha = 1;
    }

    function loop(t: number) {
      if (document.visibilityState === "visible") render(t);
      if (!reduced) raf = window.requestAnimationFrame(loop);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    resize();
    render(0);
    if (!reduced) raf = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const el = stageRef.current;
    if (!el || event.pointerType !== "mouse") return;
    const rect = el.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const nx = (x / rect.width - 0.5) * 2;
    const ny = (y / rect.height - 0.5) * 2;
    el.style.setProperty("--gx", `${((x / rect.width) * 100).toFixed(1)}%`);
    el.style.setProperty("--gy", `${((y / rect.height) * 100).toFixed(1)}%`);
    el.style.setProperty("--grx", `${(-ny * 5).toFixed(2)}deg`);
    el.style.setProperty("--gry", `${(nx * 6).toFixed(2)}deg`);
  }

  function onPointerLeave() {
    const el = stageRef.current;
    if (!el) return;
    el.style.setProperty("--grx", "0deg");
    el.style.setProperty("--gry", "0deg");
    setPaused(false);
  }

  const slide = SLIDES[active];

  return (
    <section
      ref={stageRef}
      className="g1-hero-unified"
      onPointerMove={onPointerMove}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={onPointerLeave}
      aria-label="征集广场与 Google One 学生优惠"
    >
      <canvas ref={canvasRef} className="g1-canvas" aria-hidden="true" />

      <svg className="g1-spark g1-spark-a" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 1L14.8 9.2L23 12L14.8 14.8L12 23L9.2 14.8L1 12L9.2 9.2L12 1Z" fill="url(#g1s1)" />
        <defs>
          <linearGradient id="g1s1" x1="1" y1="1" x2="23" y2="23" gradientUnits="userSpaceOnUse">
            <stop stopColor="#8AB4F8" />
            <stop offset="0.5" stopColor="#C4B5FD" />
            <stop offset="1" stopColor="#81C995" />
          </linearGradient>
        </defs>
      </svg>
      <svg className="g1-spark g1-spark-b" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8L12 2Z" fill="#FDD663" />
      </svg>

      <div className="g1-hero-left">{children}</div>

      <div className="g1-pass-wrap">
        <div className="g1-pass">
          <div className="g1-pass-ring" aria-hidden="true" />
          <div className="g1-pass-sheen" aria-hidden="true" />
          <div className="g1-pass-inner">
            <div className="g1-pass-head">
              <div className="g1-brand">
                <span className="g1-ring-logo">
                  <span className="g1-ring-spin" aria-hidden="true" />
                  <img src="/icon.svg" alt="" width={24} height={24} />
                </span>
                <div className="g1-brand-text">
                  <strong>Google One</strong>
                  <span>AI Pro · Student Offer</span>
                </div>
              </div>
              <span className="g1-student-chip">
                <i />学生优惠
              </span>
            </div>

            <div className="g1-slide" key={slide.id}>
              <div className="g1-slide-copy">
                <span className="g1-slide-tag" style={{ color: slide.accent }}>{slide.tag}</span>
                <strong>{slide.headline}</strong>
                <p>{slide.sub}</p>
              </div>
              <div className="g1-slide-metric" style={{ borderColor: `${slide.accent}55`, color: "#fff" }}>
                <span className="g1-metric-glow" style={{ background: slide.accent }} aria-hidden="true" />
                <b>{slide.metric}</b>
              </div>
            </div>

            <div className="g1-dots" role="tablist" aria-label="Google One 学生权益">
              {SLIDES.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === active}
                  className={`g1-dot${idx === active ? " is-active" : ""}`}
                  onClick={() => setActive(idx)}
                >
                  <span>{item.metric}</span>
                  <i />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
