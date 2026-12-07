import { useEffect, useRef } from "react";
import "./DigitalGlobe.css";

const COLORS = ["#F04AA8", "#FF83D0", "#9B6BFF", "#63B8FF"];
const STAR_COUNT = 42;
const POINT_COUNT = 170;
const TARGET_FPS = 30;

function fibSphere(count) {
  const points = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const radius = Math.sqrt(1 - y * y);
    const theta = golden * i;
    points.push({
      x: Math.cos(theta) * radius,
      y,
      z: Math.sin(theta) * radius,
      color: COLORS[i % 3],
      size: i % 7 === 0 ? 1.8 : 1.1,
    });
  }
  return points;
}

function buildNetwork(count, width, height) {
  const nodes = [];
  for (let i = 0; i < count; i++) {
    nodes.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.08,
      vy: (Math.random() - 0.5) * 0.08,
      r: Math.random() * 1.4 + 0.5,
      phase: Math.random() * Math.PI * 2,
    });
  }
  return nodes;
}

export default function DigitalGlobe({ size = 340 }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let running = true;
    let lastFrame = 0;

    const points = fibSphere(POINT_COUNT);
    let stars = [];
    let network = [];
    let angle = 0.6;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = buildNetwork(STAR_COUNT, width, height);
      network = buildNetwork(18, width, height);
    };

    const cx = () => width / 2;
    const cy = () => height / 2;
    const R = () => Math.min(width, height) * 0.3;

    const drawRim = () => {
      const r = R();
      const gradient = ctx.createRadialGradient(
        cx() - r * 0.35,
        cy() + r * 0.45,
        r * 0.2,
        cx(),
        cy(),
        r * 1.25
      );
      gradient.addColorStop(0, "rgba(99, 184, 255, 0.10)");
      gradient.addColorStop(0.55, "rgba(155, 107, 255, 0.06)");
      gradient.addColorStop(1, "rgba(7, 7, 17, 0)");
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx(), cy(), r * 1.25, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "rgba(240, 74, 168, 0.28)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx(), cy(), r, Math.PI * 0.15, Math.PI * 1.05);
      ctx.stroke();

      ctx.strokeStyle = "rgba(99, 184, 255, 0.35)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx(), cy(), r, Math.PI * 0.55, Math.PI * 1.25);
      ctx.stroke();

      ctx.strokeStyle = "rgba(155, 107, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx(), cy(), r * 0.66, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx(), cy(), r * 0.98, r * 0.35, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx(), cy(), r * 0.98, r * 0.7, 0, 0, Math.PI * 2);
      ctx.stroke();
    };

    const drawStars = (time) => {
      for (const star of stars) {
        const twinkle = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(time * 0.001 + star.phase));
        ctx.fillStyle = `rgba(240, 74, 168, ${twinkle})`;
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.r * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const drawNetwork = (time) => {
      for (const node of network) {
        node.x += node.vx;
        node.y += node.vy;
        if (node.x < 0 || node.x > width) node.vx *= -1;
        if (node.y < 0 || node.y > height) node.vy *= -1;
      }
      ctx.lineWidth = 0.6;
      for (let i = 0; i < network.length; i++) {
        for (let j = i + 1; j < network.length; j++) {
          const a = network[i];
          const b = network[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 130) {
            const alpha = (1 - dist / 130) * 0.12;
            ctx.strokeStyle = `rgba(240, 74, 168, ${alpha})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }
      for (const node of network) {
        const pulse = 0.3 + 0.25 * (0.5 + 0.5 * Math.sin(time * 0.0012 + node.phase));
        ctx.fillStyle = `rgba(255, 131, 208, ${pulse})`;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const drawGlobe = () => {
      const r = R();
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const tiltCos = Math.cos(-0.35);
      const tiltSin = Math.sin(-0.35);

      const projected = [];
      for (const p of points) {
        const x1 = p.x * cosA + p.z * sinA;
        const z1 = -p.x * sinA + p.z * cosA;
        const y2 = p.y * tiltCos - z1 * tiltSin;
        const z2 = p.y * tiltSin + z1 * tiltCos;
        projected.push({ x: cx() + x1 * r, y: cy() + y2 * r, z: z2, color: p.color, size: p.size });
      }

      projected.sort((a, b) => a.z - b.z);

      for (let i = 0; i < projected.length; i++) {
        const a = projected[i];
        if (a.z < -0.2) continue;
        for (let j = i + 1; j < projected.length; j++) {
          const b = projected[j];
          if (b.z < -0.2) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist < r * 0.22) {
            const alpha = ((a.z + b.z) / 2 + 1) * 0.09;
            ctx.strokeStyle = `rgba(240, 74, 168, ${alpha})`;
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      for (const p of projected) {
        if (p.z < -0.15) continue;
        const depth = (p.z + 1) / 2;
        const alpha = 0.15 + depth * 0.75;
        ctx.fillStyle = p.color;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.6 + depth * 0.8), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const frame = (time) => {
      if (!running) return;
      raf = requestAnimationFrame(frame);
      if (time - lastFrame < 1000 / TARGET_FPS) return;
      lastFrame = time;
      ctx.clearRect(0, 0, width, height);
      drawStars(time);
      drawNetwork(time);
      drawRim();
      drawGlobe();
      if (!reduceMotion) angle += 0.0045;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    if (reduceMotion) {
      ctx.clearRect(0, 0, width, height);
      drawStars(0);
      drawNetwork(0);
      drawRim();
      drawGlobe();
    } else {
      raf = requestAnimationFrame(frame);
      const onVisibility = () => {
        if (document.visibilityState === "hidden") {
          running = false;
          cancelAnimationFrame(raf);
        } else if (!running) {
          running = true;
          raf = requestAnimationFrame(frame);
        }
      };
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        running = false;
        cancelAnimationFrame(raf);
        ro.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
      };
    }

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return (
    <div className="globe-wrap" style={{ width: size, height: size }} aria-hidden="true">
      <canvas ref={canvasRef} className="globe-canvas" />
    </div>
  );
}
