import { useEffect, useRef } from "react";

const POINTS = 150;
const COLORS = ["#d946ef", "#a855f7", "#31ddf5"];
// velocidade de rotação (rad/frame) e taxa de quadros por estado
const MODE = {
  INITIALIZING: { speed: 0.002, fps: 20 },
  IDLE: { speed: 0.003, fps: 15 },
  LISTENING: { speed: 0.004, fps: 24 },
  PROCESSING: { speed: 0.013, fps: 30 },
  RESPONDING: { speed: 0.007, fps: 30 },
  ERROR: { speed: 0.001, fps: 12 },
  OFFLINE: { speed: 0.0005, fps: 6 },
  // Fase 8 — boot: espera parada, ambiente durante a música e "fala".
  STANDBY: { speed: 0.0015, fps: 10 },
  BRIEFING: { speed: 0.004, fps: 20 },
  SPEAKING: { speed: 0.01, fps: 30 },
};

/** Estados em que o núcleo pulsa como se estivesse falando. */
const TALKING_STATES = new Set(["RESPONDING", "SPEAKING"]);

function buildSphere() {
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < POINTS; i++) {
    const y = 1 - (i / (POINTS - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    pts.push({ x: Math.cos(golden * i) * r, y, z: Math.sin(golden * i) * r, c: i % 3, big: i % 11 === 0 });
  }
  // vizinhança calculada uma única vez (evita O(n²) por quadro)
  const pairs = [];
  for (let i = 0; i < POINTS; i++)
    for (let j = i + 1; j < POINTS; j++) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y, pts[i].z - pts[j].z);
      if (d < 0.34) pairs.push([i, j]);
    }
  return { pts, pairs };
}

export default function OrbitalVisualization({ state, color, paused }) {
  const canvasRef = useRef(null);
  const live = useRef({ state, color, paused });
  useEffect(() => {
    live.current = { state, color, paused };
  }, [state, color, paused]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const { pts, pairs } = buildSphere();
    const proj = pts.map(() => ({ x: 0, y: 0, z: 0 }));
    let w = 0, h = 0, raf = 0, last = 0, angle = 0.6, visible = true, inView = true;

    const draw = (time) => {
      const { state: st, color: col } = live.current;
      const r = Math.min(w, h) * 0.34 * (TALKING_STATES.has(st) ? 1 + 0.018 * Math.sin(time * 0.006) : 1);
      const cx = w / 2, cy = h / 2;
      ctx.clearRect(0, 0, w, h);

      const glow = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r * 1.3);
      glow.addColorStop(0, "rgba(168,85,247,0.16)");
      glow.addColorStop(0.7, "rgba(168,85,247,0.05)");
      glow.addColorStop(1, "rgba(7,8,16,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx, cy, r * 1.3, 0, 6.2832); ctx.fill();

      ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.2832); ctx.stroke();
      ctx.globalAlpha = 1;

      const cA = Math.cos(angle), sA = Math.sin(angle), cT = Math.cos(-0.35), sT = Math.sin(-0.35);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const x1 = p.x * cA + p.z * sA, z1 = -p.x * sA + p.z * cA;
        const q = proj[i];
        q.x = cx + x1 * r; q.y = cy + (p.y * cT - z1 * sT) * r; q.z = p.y * sT + z1 * cT;
      }

      ctx.strokeStyle = "rgba(49,221,245,0.16)"; ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const [i, j] of pairs) {
        const a = proj[i], b = proj[j];
        if (a.z < -0.1 || b.z < -0.1) continue;
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      for (let i = 0; i < pts.length; i++) {
        const q = proj[i];
        if (q.z < -0.1) continue;
        const depth = (q.z + 1) / 2;
        ctx.globalAlpha = 0.25 + depth * 0.75;
        ctx.fillStyle = pts[i].big ? "#31ddf5" : COLORS[pts[i].c];
        ctx.beginPath(); ctx.arc(q.x, q.y, (pts[i].big ? 2.6 : 1.5) * (0.6 + depth * 0.7), 0, 6.2832); ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(0);
    };

    const loop = (time) => {
      raf = requestAnimationFrame(loop);
      const m = MODE[live.current.state] ?? MODE.IDLE;
      if (live.current.paused || time - last < 1000 / m.fps) return;
      last = time;
      angle += m.speed * (60 / m.fps);
      draw(time);
    };
    const start = () => { if (!raf && !reduce && visible && inView) raf = requestAnimationFrame(loop); };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => { inView = e.isIntersecting; if (inView) start(); else stop(); });
    io.observe(canvas);
    const onVis = () => { visible = document.visibilityState === "visible"; if (visible) start(); else stop(); };
    document.addEventListener("visibilitychange", onVis);
    resize();
    start();
    return () => { stop(); ro.disconnect(); io.disconnect(); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  return <canvas ref={canvasRef} className="orb-canvas" aria-hidden="true" />;
}
