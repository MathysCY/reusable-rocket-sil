import React, { useMemo, useState } from 'react';
import { TelemetryFrame, Vec3Tuple } from '../types';
import { findNearestPlan } from '../utils/frameInterpolation';

interface GlideSlopeChartProps {
  frames: TelemetryFrame[];
  currentIdx: number;
  targetPad: Vec3Tuple;
  onSeekIdx?: (idx: number) => void;
}

/**
 * Interactive GNC vertical descent envelope view: Altitude AGL (m) vs Horizontal Range to Target Pad (m).
 * Uses findNearestPlan() to eliminate LCvx plan flicker in Replay, and supports hover readout + click-to-seek.
 */
export const GlideSlopeChart: React.FC<GlideSlopeChartProps> = ({
  frames,
  currentIdx,
  targetPad,
  onSeekIdx,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const safeIdx = frames.length > 0 ? Math.max(0, Math.min(frames.length - 1, currentIdx)) : -1;

  const data = useMemo(() => {
    if (frames.length < 2) return null;
    const w = 324;
    const h = 176;
    const padL = 40;
    const padR = 12;
    const padT = 14;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const pts = frames.map((f) => ({
      t: f.t,
      r: Math.hypot(f.truth.nozzle_pos[0] - targetPad[0], f.truth.nozzle_pos[1] - targetPad[1]),
      z: Math.max(0, f.truth.agl),
      th: f.truth.throttle,
      mode: f.fsw.mode,
    }));

    const maxR = Math.max(40, ...pts.map((p) => p.r)) * 1.08;
    const maxZ = Math.max(100, ...pts.map((p) => p.z)) * 1.06;

    const sx = (r: number) => padL + (r / maxR) * plotW;
    const sy = (z: number) => padT + plotH - (z / maxZ) * plotH;

    const buildPath = (arr: Array<{ r: number; z: number }>) => {
      if (arr.length < 2) return '';
      const step = Math.max(1, Math.floor(arr.length / 160));
      let d = '';
      for (let i = 0; i < arr.length; i += step) {
        d += (i === 0 ? 'M' : 'L') + `${sx(arr[i].r).toFixed(1)},${sy(arr[i].z).toFixed(1)} `;
      }
      const last = arr[arr.length - 1];
      d += `L${sx(last.r).toFixed(1)},${sy(last.z).toFixed(1)}`;
      return d;
    };

    const fullPath = buildPath(pts);
    const ignPt = pts.find((p) => p.mode === 'POWERED_DESCENT' && p.th > 0.05) ?? null;

    const gsSlope = Math.tan((20 * Math.PI) / 180);
    const gsR = Math.min(maxR, maxZ / gsSlope);
    const gsZ = gsR * gsSlope;

    return { w, h, padL, padR, padT, padB, plotW, plotH, pts, maxR, maxZ, sx, sy, buildPath, fullPath, ignPt, gsR, gsZ };
  }, [frames, targetPad]);

  const planPath = useMemo(() => {
    if (!data || safeIdx < 0) return '';
    const plan = findNearestPlan(frames, safeIdx);
    if (!plan || plan.length < 2) return '';
    const planPts = plan.map((p) => ({
      r: Math.hypot(p[0] - targetPad[0], p[1] - targetPad[1]),
      z: Math.max(0, p[2]),
    }));
    return data.buildPath(planPts);
  }, [data, frames, safeIdx, targetPad]);

  const flownPath = useMemo(() => {
    if (!data || safeIdx < 1) return '';
    return data.buildPath(data.pts.slice(0, safeIdx + 1));
  }, [data, safeIdx]);

  if (!data || safeIdx < 0) {
    return (
      <div className="rounded-lg border border-border-default bg-elevated p-6 text-center text-[12px] text-text-muted">
        Lancez ou chargez un vol pour afficher le profil vertical Glideslope 2D.
      </div>
    );
  }

  const curPt = data.pts[safeIdx];
  const hovPt = hoverIdx !== null && hoverIdx < data.pts.length ? data.pts[hoverIdx] : null;

  const findNearestPt = (e: React.MouseEvent<SVGSVGElement>): number | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * data.w;
    const my = ((e.clientY - rect.top) / Math.max(1, rect.height)) * data.h;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < data.pts.length; i++) {
      const dx = data.sx(data.pts[i].r) - mx;
      const dy = data.sy(data.pts[i].z) - my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        bestIdx = i;
      }
    }
    return bestDist < 900 ? bestIdx : null;
  };

  return (
    <div className="rounded-lg border border-border-default bg-elevated p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="font-medium text-text-secondary">Profil Glideslope 2D (AGL vs Portée)</span>
        <div className="flex items-center gap-2 font-mono text-[9.5px] tabular-nums">
          {hovPt ? (
            <span className="text-text-primary">
              T+{hovPt.t.toFixed(1)}s · {hovPt.z.toFixed(0)}m / {hovPt.r.toFixed(0)}m
            </span>
          ) : (
            <>
              <span className="text-status-warn">━ Vol</span>
              {planPath && <span className="text-accent">┄ LCvx</span>}
            </>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${data.w} ${data.h}`}
        className={`w-full select-none ${onSeekIdx ? 'cursor-crosshair' : ''}`}
        role="img"
        aria-label="Profil vertical Glideslope 2D"
        onMouseMove={(e) => setHoverIdx(findNearestPt(e))}
        onMouseLeave={() => setHoverIdx(null)}
        onClick={(e) => {
          const idx = findNearestPt(e);
          if (idx !== null && onSeekIdx) onSeekIdx(idx);
        }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`h-${f}`}
            x1={data.padL}
            y1={data.padT + f * data.plotH}
            x2={data.w - data.padR}
            y2={data.padT + f * data.plotH}
            stroke="var(--border-subtle)"
            strokeWidth="0.7"
          />
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`v-${f}`}
            x1={data.padL + f * data.plotW}
            y1={data.padT}
            x2={data.padL + f * data.plotW}
            y2={data.padT + data.plotH}
            stroke="var(--border-subtle)"
            strokeWidth="0.7"
          />
        ))}

        {/* Forbidden Glideslope Cone (below 20 deg) */}
        <polygon
          points={`${data.sx(0)},${data.sy(0)} ${data.sx(data.gsR)},${data.sy(data.gsZ)} ${data.sx(data.maxR)},${data.sy(0)}`}
          fill="var(--status-danger)"
          fillOpacity={0.07}
        />
        <line
          x1={data.sx(0)}
          y1={data.sy(0)}
          x2={data.sx(data.gsR)}
          y2={data.sy(data.gsZ)}
          stroke="var(--status-danger)"
          strokeOpacity={0.45}
          strokeWidth="0.9"
          strokeDasharray="3,3"
        />

        {/* Ghost full trajectory (for forward context in Replay) */}
        <path
          d={data.fullPath}
          fill="none"
          stroke="var(--status-warn)"
          strokeOpacity={0.22}
          strokeWidth="1.2"
        />

        {/* LCvx planned curve (flicker-free via findNearestPlan) */}
        {planPath && (
          <path d={planPath} fill="none" stroke="var(--accent)" strokeWidth="1.4" strokeDasharray="4,3" />
        )}

        {/* Flown path up to currentIdx */}
        {flownPath && (
          <path d={flownPath} fill="none" stroke="var(--status-warn)" strokeWidth="1.75" />
        )}

        {/* Hoverslam ignition dot */}
        {data.ignPt && (
          <g>
            <circle cx={data.sx(data.ignPt.r)} cy={data.sy(data.ignPt.z)} r="3.1" fill="var(--status-warn)" />
            <text
              x={data.sx(data.ignPt.r) + 5}
              y={data.sy(data.ignPt.z) - 3}
              fontSize="8"
              fill="var(--status-warn)"
              className="font-mono"
            >
              IGN
            </text>
          </g>
        )}

        {/* Pad target */}
        <circle cx={data.sx(0)} cy={data.sy(0)} r="3.5" fill="none" stroke="var(--status-ok)" strokeWidth="1.4" />

        {/* Hover preview dot */}
        {hovPt && (
          <circle
            cx={data.sx(hovPt.r)}
            cy={data.sy(hovPt.z)}
            r="3.2"
            fill="var(--text-primary)"
            fillOpacity={0.7}
          />
        )}

        {/* Current booster position */}
        <circle
          cx={data.sx(curPt.r)}
          cy={data.sy(curPt.z)}
          r="3.8"
          fill="var(--accent)"
          stroke="var(--text-primary)"
          strokeWidth="1"
        />

        <text x={data.padL - 5} y={data.padT + 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
          {data.maxZ.toFixed(0)}m
        </text>
        <text x={data.padL - 5} y={data.padT + data.plotH} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
          0m
        </text>
        <text x={data.padL} y={data.h - 5} textAnchor="start" fontSize="8" fill="var(--status-ok)" className="font-mono">
          PAD (0m)
        </text>
        <text x={data.w - data.padR} y={data.h - 5} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
          Portée {data.maxR.toFixed(0)} m
        </text>
      </svg>
    </div>
  );
};
