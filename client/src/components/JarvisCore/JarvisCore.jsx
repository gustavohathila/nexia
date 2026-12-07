import { useState } from "react";
import { CORE_STATES } from "../../hooks/useCoreState.js";
import OrbitalVisualization from "./OrbitalVisualization.jsx";
import "./JarvisCore.css";

const ms = (v) => (v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);

export default function JarvisCore({ coreState, providerLabel, model, lastMetrics, variant = "full" }) {
  const [paused, setPaused] = useState(false);
  const meta = CORE_STATES[coreState] ?? CORE_STATES.IDLE;
  return (
    <div className="jc" data-state={coreState} data-variant={variant} data-paused={paused} style={{ "--c": meta.color }}>
      <svg className="jc-rings" viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <circle className="ring ring-a" r="94" />
        <circle className="ring ring-b" r="62" />
        <g className="spin-a"><ellipse className="ring ring-c" rx="90" ry="34" /><circle cx="90" cy="0" r="2" className="ring-dot" /></g>
        <g className="spin-b"><ellipse className="ring ring-c" rx="80" ry="52" transform="rotate(60)" /><circle cx="-40" cy="-45" r="1.6" className="ring-dot" /></g>
        {variant === "boot" && (
          /* HUD do núcleo: ticks estáticos, arco âmbar e nó orbital.
             Todos os círculos são centrados em (0,0), assim a rotação usa
             transform-box: fill-box + origin center (independente de spec). */
          <g className="jc-hud">
            <circle className="hud-frame" r="97" />
            <circle className="hud-ticks" r="90" />
            <circle className="hud-arc" r="74" />
            <circle className="hud-orbit" r="90" />
          </g>
        )}
      </svg>
      <OrbitalVisualization state={coreState} color={meta.color} paused={paused} />

      {variant === "boot" && (
        <>
          {/* Batimento do núcleo: anel de contenção + centro âmbar. */}
          <div className="jc-nucleus" aria-hidden="true" />
          {/* Varredura de ativação (recortada ao diâmetro do núcleo). */}
          <div className="jc-sweep" aria-hidden="true" />
        </>
      )}

      <div className="jc-tl">
        <div className="jc-label">NEXIA CORE</div>
        <div className="jc-state mono" role="status" aria-live="polite">{meta.label}</div>
        <div className="jc-desc">{meta.text}</div>
      </div>
      <div className="jc-tr mono">
        <div>{providerLabel}</div>
        <div>{model ?? "sem modelo"}</div>
      </div>

      <div className="jc-tag jc-tag-a mono"><i /> 1º token: {ms(lastMetrics?.firstTokenMs)}</div>
      <div className="jc-tag jc-tag-b mono">
        <i /> {lastMetrics?.evalRate != null ? `${lastMetrics.evalRate.toFixed(1)} tok/s` : "tok/s: —"}
      </div>

      <div className="jc-bar">
        <button onClick={() => setPaused((v) => !v)} aria-pressed={paused}>
          {paused ? "Retomar animação" : "Pausar animação"}
        </button>
      </div>
    </div>
  );
}
