"use client";

import { useEffect, useRef } from "react";

type NodePoint = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  phase: number;
  speed: number;
  accent: boolean;
};

/**
 * 沉浸式背景交互画布：低干扰拓扑信号场 + 鼠标缓动视差折光。
 * 自动适配深/浅色主题，遵循 prefers-reduced-motion 并在标签页隐藏时休眠。
 */
export function AmbientCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let dark = document.documentElement.dataset.theme === "dark";
    let raf = 0;

    const pointer = { x: width * 0.65, y: height * 0.3, tx: width * 0.65, ty: height * 0.3, active: false };
    let nodes: NodePoint[] = [];

    function initNodes() {
      const count = Math.max(22, Math.min(48, Math.floor((width * height) / 34000)));
      nodes = Array.from({ length: count }, (_, idx) => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.28,
        vy: (Math.random() - 0.5) * 0.28,
        radius: idx % 5 === 0 ? 2.2 : 1.35,
        phase: Math.random() * Math.PI * 2,
        speed: 0.004 + Math.random() * 0.006,
        accent: idx % 4 === 0
      }));
    }

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas!.width = Math.floor(width * dpr);
      canvas!.height = Math.floor(height * dpr);
      canvas!.style.width = `${width}px`;
      canvas!.style.height = `${height}px`;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      initNodes();
    }

    function drawFrame(time: number) {
      ctx!.clearRect(0, 0, width, height);

      // Smooth damped pointer interpolation
      pointer.x += (pointer.tx - pointer.x) * 0.065;
      pointer.y += (pointer.ty - pointer.y) * 0.065;

      // Ambient radial refraction glow following cursor
      const glowRadius = Math.max(width, height) * 0.36;
      const glow = ctx!.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, glowRadius);
      if (dark) {
        glow.addColorStop(0, "rgba(77, 124, 255, 0.11)");
        glow.addColorStop(0.45, "rgba(139, 92, 246, 0.05)");
        glow.addColorStop(1, "rgba(7, 8, 11, 0)");
      } else {
        glow.addColorStop(0, "rgba(35, 70, 255, 0.065)");
        glow.addColorStop(0.48, "rgba(124, 45, 255, 0.03)");
        glow.addColorStop(1, "rgba(244, 242, 236, 0)");
      }
      ctx!.fillStyle = glow;
      ctx!.fillRect(0, 0, width, height);

      const linkDist = Math.min(185, Math.max(125, width * 0.12));
      const linkDistSq = linkDist * linkDist;

      // Update nodes along subtle flow field
      if (!reducedMotion) {
        for (const node of nodes) {
          node.phase += node.speed;
          node.x += node.vx + Math.cos(node.phase + time * 0.0002) * 0.16;
          node.y += node.vy + Math.sin(node.phase * 0.9 + time * 0.00018) * 0.16;

          // Gentle pointer drift without clumping nodes into a knot
          if (pointer.active) {
            const dx = pointer.x - node.x;
            const dy = pointer.y - node.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > 3600 && distSq < 64000) {
              const force = (1 - Math.sqrt(distSq) / 253) * 0.0025;
              node.x += dx * force;
              node.y += dy * force;
            }
          }

          if (node.x < -30) node.x = width + 30;
          else if (node.x > width + 30) node.x = -30;
          if (node.y < -30) node.y = height + 30;
          else if (node.y > height + 30) node.y = -30;
        }
      }

      // Draw connecting signal vectors
      ctx!.lineWidth = 0.85;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > linkDistSq) continue;
          const strength = 1 - Math.sqrt(d2) / linkDist;
          const nearPointer = pointer.active
            && ((a.x - pointer.x) ** 2 + (a.y - pointer.y) ** 2 < 65000);
          const alpha = dark
            ? strength * (nearPointer ? 0.16 : 0.08)
            : strength * (nearPointer ? 0.09 : 0.055);
          ctx!.strokeStyle = nearPointer
            ? (dark ? `rgba(122, 162, 255, ${alpha})` : `rgba(35, 70, 255, ${alpha})`)
            : (dark ? `rgba(243, 241, 234, ${alpha})` : `rgba(14, 15, 18, ${alpha})`);
          ctx!.beginPath();
          ctx!.moveTo(a.x, a.y);
          ctx!.lineTo(b.x, b.y);
          ctx!.stroke();
        }
      }

      // Draw nodes
      for (const node of nodes) {
        const pulse = 0.72 + Math.sin(node.phase * 2) * 0.28;
        ctx!.fillStyle = node.accent
          ? (dark ? `rgba(122, 162, 255, ${0.52 * pulse})` : `rgba(35, 70, 255, ${0.38 * pulse})`)
          : (dark ? `rgba(243, 241, 234, ${0.26 * pulse})` : `rgba(14, 15, 18, ${0.2 * pulse})`);
        ctx!.beginPath();
        ctx!.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx!.fill();
      }
    }

    function loop(time: number) {
      if (document.visibilityState === "visible") {
        drawFrame(time);
      }
      if (!reducedMotion) {
        raf = window.requestAnimationFrame(loop);
      }
    }

    function onPointerMove(event: PointerEvent) {
      pointer.tx = event.clientX;
      pointer.ty = event.clientY;
      pointer.active = true;
    }

    function onPointerLeave() {
      pointer.active = false;
    }

    const themeObserver = new MutationObserver(() => {
      dark = document.documentElement.dataset.theme === "dark";
      if (reducedMotion) drawFrame(0);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    resize();
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    drawFrame(0);
    if (!reducedMotion) {
      raf = window.requestAnimationFrame(loop);
    }

    return () => {
      window.cancelAnimationFrame(raf);
      themeObserver.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className="ambient-canvas" aria-hidden="true" />;
}
