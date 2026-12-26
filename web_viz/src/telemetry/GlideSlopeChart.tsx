import React from 'react';
import { TelemetryFrame, Vec3Tuple } from '../types';

interface GlideSlopeChartProps {
  history: TelemetryFrame[];
  targetPad: Vec3Tuple;
}

/**
 * Classic GNC vertical descent envelope view: Altitude AGL (m) vs Horizontal Range to Target Pad (m)
 * Displays the flown trajectory, live convex LCvx optimal plan, ignition point, and 20° glideslope cone.
 */
export const GlideSlopeChart: React.FC<GlideSlopeChartProps> = ({ history, targetPad }) => {
  if (history.length < 2) {
    return (
      <div className="rounded-lg border border-border-default bg-elevated p-6 text-center text-[12px] text-text-muted">
        Lancez ou chargez un vol pour afficher le profil vertical Glideslope 2D.
      </div>
    );
  }

  const w = 324;
  const h = 188;
  const padL = 40;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const pts = history.map((f) => ({
    r: Math.hypot(f.truth.nozzle_pos[0] - targetPad[0], f.truth.nozzle_pos[1] - targetPad[1]),
    z: Math.max(0, f.truth.agl),
    th: f.truth.throttle,
    mode: f.fsw.mode,
  }));

  const current = history[history.length - 1];
  const planPts = (current.fsw.plan || []).map((p) => ({
    r: Math.hypot(p[0] - targetPad[0], p[1] - targetPad[1]),
    z: Math.max(0, p[2]),
  }));

  const maxR = Math.max(40, ...pts.map((p) => p.r), ...planPts.map((p) => p.r)) * 1.08;
  const maxZ = Math.max(100, ...pts.map((p) => p.z), ...planPts.map((p) => p.z)) * 1.06;

  const sx = (r: number) => padL + (r / maxR) * plotW;
  const sy = (z: number) => padT + plotH - (z / maxZ) * plotH;

  const buildPath = (arr: Array<{ r: number; z: number }>) => {
    const step = Math.max(1, Math.floor(arr.length / 160));
    let d = '';
    for (let i = 0; i < arr.length; i += step) {
      d += (i === 0 ? 'M' : 'L') + `${sx(arr[i].r).toFixed(1)},${sy(arr[i].z).toFixed(1)} `;
    }
    const last = arr[arr.length - 1];
    d += `L${sx(last.r).toFixed(1)},${sy(last.z).toFixed(1)}`;
    return d;
  };

  // Ignition marker
  const ignPt = pts.find((p) => p.mode === 'POWERED_DESCENT' && p.th > 0.05);
  const curPt = pts[pts.length - 1];

  // Glideslope constraint line z = r * tan(20 deg)
  const gsSlope = Math.tan((20 * Math.PI) / 180);
  const gsR = Math.min(maxR, maxZ / gsSlope);
  const gsZ = gsR * gsSlope;

  return (
    <div className="rounded-lg border border-border-default bg-elevated p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="font-medium text-text-secondary">Profil Glideslope 2D (AGL vs Portée)</span>
        <div className="flex items-center gap-2 font-mono text-[10px]">
          <span className="text-status-warn">━ Vol</span>
          {planPts.length > 1 && <span className="text-accent">┄ LCvx</span>}
        </div>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label="Profil vertical Glideslope 2D">
        {/* Grid */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`h-${f}`}
            x1={padL}
            y1={padT + f * plotH}
            x2={w - padR}
            y2={padT + f * plotH}
            stroke="var(--border-subtle)"
            strokeWidth="0.7"
          />
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`v-${f}`}
            x1={padL + f * plotW}
            y1={padT}
            x2={padL + f * plotW}
            y2={padT + plotH}
            stroke="var(--border-subtle)"
            strokeWidth="0.7"
          />
        ))}

        {/* Forbidden Glideslope Cone (below 20°) */}
        <polygon
          points={`${sx(0)},${sy(0)} ${sx(gsR)},${sy(gsZ)} ${sx(maxR)},${sy(0)}`}
          fill="var(--status-danger)"
          fillOpacity={0.07}
        />
        <line
          x1={sx(0)}
          y1={sy(0)}
          x2={sx(gsR)}
          y2={sy(gsZ)}
          stroke="var(--status-danger)"
          strokeOpacity={0.45}
          strokeWidth="0.9"
          strokeDasharray="3,3"
        />

        {/* LCvx planned curve */}
        {planPts.length > 1 && (
          <path
            d={buildPath(planPts)}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.4"
            strokeDasharray="4,3"
          />
        )}

        {/* Flown path */}
        <path d={buildPath(pts)} fill="none" stroke="var(--status-warn)" strokeWidth="1.7" />

        {/* Hoverslam ignition dot */}
        {ignPt && (
          <g>
            <circle cx={sx(ignPt.r)} cy={sy(ignPt.z)} r="3.2" fill="var(--status-warn)" />
            <text
              x={sx(ignPt.r) + 5}
              y={sy(ignPt.z) - 3}
              fontSize="8"
              fill="var(--status-warn)"
              className="font-mono"
            >
              IGN
            </text>
          </g>
        )}

        {/* Pad origin target */}
        <circle cx={sx(0)} cy={sy(0)} r="3.5" fill="none" stroke="var(--status-ok)" strokeWidth="1.4" />

        {/* Current booster position */}
        <circle
          cx={sx(curPt.r)}
          cy={sy(curPt.z)}
          r="3.8"
          fill="var(--accent)"
          stroke="var(--text-primary)"
          strokeWidth="1"
        />

        {/* Axes labels */}
        <text x={padL - 5} y={padT + 4} textAnchor="end" fontSize="8.5" fill="var(--text-muted)" className="font-mono">
          {maxZ.toFixed(0)}m
        </text>
        <text x={padL - 5} y={padT + plotH} textAnchor="end" fontSize="8.5" fill="var(--text-muted)" className="font-mono">
          0m
        </text>
        <text x={padL} y={h - 6} textAnchor="start" fontSize="8.5" fill="var(--status-ok)" className="font-mono">
          PAD (0m)
        </text>
        <text x={w - padR} y={h - 6} textAnchor="end" fontSize="8.5" fill="var(--text-muted)" className="font-mono">
          Portée {maxR.toFixed(0)} m
        </text>
      </svg>
    </div>
  );
};
