// Dashboard visuals: PageSpeed-style score gauges, the optimization progress ring and styles.
import { useEffect, useState } from "react";

// PageSpeed Insights colours: 90+ good, 50–89 needs improvement, below 50 poor.
export function scoreColor(score: number | null | undefined) {
  if (score == null) return "#8a8a8a";
  if (score >= 90) return "#0c9b5a";
  if (score >= 50) return "#e08600";
  return "#e0352b";
}

export function ScoreGauge({
  score,
  size = 96,
  caption,
}: {
  score: number | null | undefined;
  size?: number;
  caption?: string;
}) {
  const stroke = Math.max(6, size / 12);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const value = score ?? 0;
  const color = scoreColor(score);
  return (
    <div className="so-gauge" style={{ width: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${score ?? "not tested"}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill={`${color}14`} stroke={`${color}26`} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - value / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="so-gauge-arc"
        />
        <text
          x="50%"
          y="50%"
          dominantBaseline="central"
          textAnchor="middle"
          fill={color}
          style={{ fontSize: size * 0.32, fontWeight: 700 }}
        >
          {score ?? "—"}
        </text>
      </svg>
      {caption && <div className="so-gauge-caption">{caption}</div>}
    </div>
  );
}

export function ProgressRing({ percent, size = 148 }: { percent: number; size?: number }) {
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const done = percent >= 100;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
      <defs>
        <linearGradient id="so-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={done ? "#0c9b5a" : "#5b5bf0"} />
          <stop offset="100%" stopColor={done ? "#2fd38a" : "#19b6d4"} />
        </linearGradient>
      </defs>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e7e9f3" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="url(#so-ring)"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(100, percent) / 100)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ transition: "stroke-dashoffset .4s ease" }}
      />
      <text x="50%" y="46%" dominantBaseline="central" textAnchor="middle" style={{ fontSize: 34, fontWeight: 800, fill: "#1f2340" }}>
        {Math.round(percent)}%
      </text>
      <text x="50%" y="66%" dominantBaseline="central" textAnchor="middle" style={{ fontSize: 12, fill: "#6b7085" }}>
        {done ? "Complete" : "In progress"}
      </text>
    </svg>
  );
}

export interface ProgressStep {
  label: string;
  detail: string;
  // Share of the ring this step fills, and its expected duration in seconds.
  weight: number;
  seconds: number;
}

// Time-based progress estimate: each step eases towards its end and never claims to be
// finished until the step really is. `current` is the running step's index (steps.length = done).
// `frozen` stops the clock, e.g. when the run failed, so the ring stays where it stopped.
export function useStepProgress(steps: ProgressStep[], current: number, frozen = false) {
  const [percent, setPercent] = useState(0);
  const running = current >= 0 && current < steps.length;
  useEffect(() => {
    if (!running || frozen) return;
    const startedAt = Date.now();
    const total = steps.reduce((a, s) => a + s.weight, 0);
    const done = steps.slice(0, current).reduce((a, s) => a + s.weight, 0);
    const step = steps[current];
    const tick = () => {
      const elapsed = (Date.now() - startedAt) / 1000;
      const frac = Math.min(0.95, 1 - Math.exp((-2.3 * elapsed) / step.seconds));
      setPercent(((done + step.weight * frac) / total) * 100);
    };
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 250);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [steps, current, running, frozen]);

  if (current < 0) return 0;
  if (current >= steps.length) return 100;
  return percent;
}

export function StepList({ steps, current, failed }: { steps: ProgressStep[]; current: number; failed?: boolean }) {
  return (
    <ol className="so-steps">
      {steps.map((s, i) => {
        const state = i < current ? "done" : i === current ? (failed ? "failed" : "active") : "todo";
        return (
          <li key={s.label} className={`so-step so-step-${state}`}>
            <span className="so-step-dot">{state === "done" ? "✓" : state === "failed" ? "!" : i + 1}</span>
            <span>
              <span className="so-step-label">{s.label}</span>
              <span className="so-step-detail">{s.detail}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export const SPEED_UI_CSS = `
.so-hero{border-radius:16px;padding:24px;color:#fff;background:linear-gradient(135deg,#1c1f4a 0%,#3b3fb6 55%,#1497b8 100%);box-shadow:0 10px 30px rgba(40,44,120,.25)}
.so-hero h2{margin:0 0 6px;font-size:22px;font-weight:750;letter-spacing:-.01em}
.so-hero p{margin:0;opacity:.88;line-height:1.5;max-width:640px}
.so-hero-row{display:flex;flex-wrap:wrap;gap:24px;align-items:center;justify-content:space-between}
.so-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.so-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(255,255,255,.14);color:#fff}
.so-cta{appearance:none;border:0;cursor:pointer;border-radius:12px;padding:14px 26px;font-size:16px;font-weight:700;color:#1c1f4a;background:#fff;box-shadow:0 6px 18px rgba(0,0,0,.18);transition:transform .15s ease,box-shadow .15s ease}
.so-cta:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 10px 24px rgba(0,0,0,.22)}
.so-cta:disabled{opacity:.6;cursor:default}
.so-progress{display:flex;flex-wrap:wrap;gap:28px;align-items:center;margin-top:20px;padding:20px;border-radius:14px;background:#fff;color:#1f2340}
.so-steps{list-style:none;margin:0;padding:0;display:grid;gap:12px;flex:1;min-width:240px}
.so-step{display:flex;gap:12px;align-items:flex-start}
.so-step-dot{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:700;background:#eef0f7;color:#6b7085}
.so-step-label{display:block;font-weight:650}
.so-step-detail{display:block;font-size:12px;color:#6b7085}
.so-step-done .so-step-dot{background:#0c9b5a;color:#fff}
.so-step-active .so-step-dot{background:#5b5bf0;color:#fff;animation:so-pulse 1.4s ease-in-out infinite}
.so-step-failed .so-step-dot{background:#e0352b;color:#fff}
.so-step-todo{opacity:.55}
@keyframes so-pulse{0%,100%{box-shadow:0 0 0 0 rgba(91,91,240,.45)}50%{box-shadow:0 0 0 8px rgba(91,91,240,0)}}
.so-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.so-card{border:1px solid #e3e5ee;border-radius:14px;padding:18px;background:#fff}
.so-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.so-card-title{font-weight:700;font-size:15px;display:flex;align-items:center;gap:8px}
.so-compare{display:flex;align-items:center;justify-content:center;gap:14px;margin:6px 0 14px}
.so-arrow{font-size:22px;color:#9aa0b4}
.so-delta{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700}
.so-delta-up{background:#e3f7ec;color:#0c7a47}.so-delta-down{background:#fde8e7;color:#b42318}.so-delta-same{background:#eef0f7;color:#52576b}
.so-gauge{display:flex;flex-direction:column;align-items:center;gap:6px}
.so-gauge-caption{font-size:12px;font-weight:600;color:#6b7085;text-transform:uppercase;letter-spacing:.04em}
.so-gauge-arc{transition:stroke-dashoffset .8s ease}
.so-metrics{width:100%;border-collapse:collapse;font-size:13px}
.so-metrics th{text-align:left;font-weight:600;color:#6b7085;padding:6px 4px;border-bottom:1px solid #eceef4}
.so-metrics td{padding:7px 4px;border-bottom:1px solid #f3f4f8}
.so-metrics tr:last-child td{border-bottom:0}
.so-val{font-weight:650;font-variant-numeric:tabular-nums}
.so-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
.so-issues{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.so-issue{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;padding:10px 12px;border:1px solid #eceef4;border-radius:10px}
.so-tag{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:#eef0f7;color:#3f4560}
.so-muted{color:#6b7085;font-size:13px}
`;
