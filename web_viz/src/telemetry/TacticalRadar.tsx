import React, { useMemo, useState } from 'react';
import { Crosshair, Wind } from 'lucide-react';
import { LandingSite, TelemetryFrame, Vec3Tuple } from '../types';

interface TacticalRadarProps {
  frames: TelemetryFrame[];
  currentIdx: number;
  targetPad: Vec3Tuple;
  site: LandingSite;
  canDivert: boolean;
  onDivertPad?: (xEnu: number, yEnu: number) => void;
}

type RangeMode = 'auto' | 60 | 250 | 2200;

export const TacticalRadar: React.FC<TacticalRadarProps> = ({
  frames,
  currentIdx,
  targetPad,
  site,
  canDivert,
  onDivertPad,
}) => {
  const [rangeMode, setRangeMode] = useState<RangeMode>('auto');
  const safeIdx = frames.length > 0 ? Math.max(0, Math.min(frames.length - 1, currentIdx)) : -1;
  const f = safeIdx >= 0 ? frames[safeIdx] : null;

  const w = 316;
  const h = 216;
  const cx = w * 0.5;
  const cy = h * 0.52;
  const radiusPx = 86;

  const spanM = useMemo(() => {
    if (rangeMode !== 'auto') return rangeMode;
    if (!f) return 120;
    const dist = Math.hypot(f.truth.pos[0] - targetPad[0], f.truth.pos[1] - targetPad[1]);
    if (dist > 700 || f.truth.agl > 4000) return Math.max(1200, Math.ceil((dist * 1.35) / 200) * 200);
    if (dist > 140) return Math.max(260, Math.ceil((dist * 1.4) / 50) * 50);
    if (dist > 45) return 160;
    return 65;
  }, [rangeMode, f, targetPad]);

  const toPx = (xEnu: number, yEnu: number): [number, number] => [
    cx + ((xEnu - targetPad[0]) / spanM) * radiusPx,
    cy - ((yEnu - targetPad[1]) / spanM) * radiusPx,
  ];

  // Ground track up to currentIdx
  const trackPath = useMemo(() => {
    if (safeIdx < 1) return '';
    const step = Math.max(1, Math.floor(safeIdx / 140));
    const pts: string[] = [];
    for (let i = 0; i <= safeIdx; i += step) {
      const [px, py] = toPx(frames[i].truth.nozzle_pos[0], frames[i].truth.nozzle_pos[1]);
      pts.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    const [lx, ly] = toPx(frames[safeIdx].truth.nozzle_pos[0], frames[safeIdx].truth.nozzle_pos[1]);
    pts.push(`L${lx.toFixed(1)},${ly.toFixed(1)}`);
    return pts.join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames, safeIdx, spanM, targetPad]);

  // Active LCvx planned path in XY
  const planPath = useMemo(() => {
    const plan = f?.fsw.plan;
    if (!plan || plan.length < 2) return '';
    return plan
      .map((pt, i) => {
        const [px, py] = toPx(pt[0], pt[1]);
        return `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, spanM, targetPad]);

  // Instantaneous Impact Point (IIP) & analytical reachable landing footprint ellipse
  const iipAndReach = useMemo(() => {
    if (!f || f.truth.agl < 1.5 || f.fsw.mode === 'LANDED') return null;
    const vz = f.truth.vel[2];
    const g = 9.80665;
    const tFall = Math.min(35, Math.max(0.15, (vz + Math.sqrt(Math.max(0, vz * vz + 2 * g * f.truth.agl))) / g));
    const iipX = f.truth.nozzle_pos[0] + f.truth.vel[0] * tFall;
    const iipY = f.truth.nozzle_pos[1] + f.truth.vel[1] * tFall;
    // Conservative aerodynamic/propulsive lateral authority reach radius
    const aLat = f.truth.agl > 1500 ? 1.8 : 2.9;
    const reachM = Math.min(spanM * 0.95, Math.max(4, 0.35 * aLat * tFall * tFall));
    const [ix, iy] = toPx(iipX, iipY);
    const reachPx = (reachM / spanM) * radiusPx;
    return { ix, iy, reachPx, reachM };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, spanM, targetPad]);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!canDivert || !onDivertPad) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
    const sy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * h;
    const maxX = site === 'asds' ? 40 : 180;
    const maxY = site === 'asds' ? 22 : 180;
    const xEnu = Math.max(-maxX, Math.min(maxX, targetPad[0] + ((sx - cx) / radiusPx) * spanM));
    const yEnu = Math.max(-maxY, Math.min(maxY, targetPad[1] - ((sy - cy) / radiusPx) * spanM));
    onDivertPad(xEnu, yEnu);
  };

  const windTrue = f ? f.truth.wind : [0, 0, 0];
  const windEst = f?.fsw.wind_est ?? [0, 0, 0];
  const wTrueMag = Math.hypot(windTrue[0], windTrue[1]);
  const wEstMag = Math.hypot(windEst[0], windEst[1]);

  const [bx, by] = f ? toPx(f.truth.nozzle_pos[0], f.truth.nozzle_pos[1]) : [cx, cy];
  const vxy = f ? Math.hypot(f.truth.vel[0], f.truth.vel[1]) : 0;
  const velArrowLen = Math.min(26, vxy * 0.9);
  const velEndX = f && vxy > 0.4 ? bx + (f.truth.vel[0] / vxy) * velArrowLen : bx;
  const velEndY = f && vxy > 0.4 ? by - (f.truth.vel[1] / vxy) * velArrowLen : by;

  // ASDS barge (92x54m) centered at origin (0,0) in ENU
  const [bargeOriginX, bargeOriginY] = toPx(0, 0);
  const bargeW = (92 / spanM) * radiusPx;
  const bargeH = (54 / spanM) * radiusPx;
  const lz1R = (38 / spanM) * radiusPx;

  return (
    <div className="rounded-lg border border-border-default bg-elevated p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-primary">
          <Crosshair size={12} className="text-accent" aria-hidden="true" />
          <span>Radar Tactique XY · {site === 'asds' ? 'ASDS-01' : 'LZ-1'}</span>
        </div>
        <div className="flex items-center gap-0.5 rounded border border-border-default bg-canvas p-0.5 font-mono text-[9.5px]">
          {(['auto', 60, 250, 2200] as RangeMode[]).map((rm) => (
            <button
              key={String(rm)}
              type="button"
              onClick={() => setRangeMode(rm)}
              className={`h-4.5 rounded px-1.5 transition-colors ${
                rangeMode === rm ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
              }`}
            >
              {rm === 'auto' ? 'Auto' : rm >= 1000 ? `${(rm / 1000).toFixed(1)}k` : `${rm}m`}
            </button>
          ))}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${w} ${h}`}
        onClick={handleSvgClick}
        className={`w-full rounded border border-border-subtle bg-canvas select-none ${
          canDivert ? 'cursor-crosshair' : ''
        }`}
        role="img"
        aria-label="Radar tactique XY vue de dessus"
      >
        <defs>
          <clipPath id="radar-clip-v2">
            <rect x="2" y="2" width={w - 4} height={h - 4} rx="4" />
          </clipPath>
        </defs>

        <g clipPath="url(#radar-clip-v2)">
          {/* Crosshairs & Range Rings */}
          <line x1={cx} y1={8} x2={cx} y2={h - 8} stroke="var(--border-subtle)" strokeWidth="0.7" />
          <line x1={8} y1={cy} x2={w - 8} y2={cy} stroke="var(--border-subtle)" strokeWidth="0.7" />
          {[0.33, 0.66, 1.0].map((frac) => (
            <g key={frac}>
              <circle
                cx={cx}
                cy={cy}
                r={radiusPx * frac}
                fill="none"
                stroke="var(--border-default)"
                strokeWidth="0.7"
                strokeDasharray={frac < 1 ? '3,3' : undefined}
              />
              <text
                x={cx + 3}
                y={cy - radiusPx * frac + 9}
                fontSize="7.5"
                fill="var(--text-muted)"
                className="font-mono"
              >
                {Math.round(spanM * frac)}m
              </text>
            </g>
          ))}

          {/* ASDS 92x54m Barge or LZ-1 38m Concrete Pad */}
          {site === 'asds' ? (
            <g>
              <rect
                x={bargeOriginX - bargeW * 0.5}
                y={bargeOriginY - bargeH * 0.5}
                width={bargeW}
                height={bargeH}
                fill="rgba(59, 130, 246, 0.08)"
                stroke="rgba(148, 163, 184, 0.6)"
                strokeWidth="1.1"
              />
              <line
                x1={bargeOriginX - bargeW * 0.14}
                y1={bargeOriginY - bargeH * 0.18}
                x2={bargeOriginX + bargeW * 0.14}
                y2={bargeOriginY + bargeH * 0.18}
                stroke="rgba(226, 232, 240, 0.45)"
                strokeWidth="1.2"
              />
              <line
                x1={bargeOriginX + bargeW * 0.14}
                y1={bargeOriginY - bargeH * 0.18}
                x2={bargeOriginX - bargeW * 0.14}
                y2={bargeOriginY + bargeH * 0.18}
                stroke="rgba(226, 232, 240, 0.45)"
                strokeWidth="1.2"
              />
            </g>
          ) : (
            <circle
              cx={cx}
              cy={cy}
              r={lz1R}
              fill="rgba(16, 185, 129, 0.07)"
              stroke="rgba(148, 163, 184, 0.55)"
              strokeWidth="1.1"
            />
          )}

          {/* 5 m Qualification Bullseye around active targetPad */}
          <circle
            cx={cx}
            cy={cy}
            r={Math.max(2.2, (5 / spanM) * radiusPx)}
            fill="none"
            stroke="var(--status-ok)"
            strokeWidth="1.1"
          />

          {/* Reachable Footprint Ellipse & Ballistic IIP */}
          {iipAndReach && (
            <g>
              <circle
                cx={iipAndReach.ix}
                cy={iipAndReach.iy}
                r={iipAndReach.reachPx}
                fill="rgba(56, 189, 248, 0.05)"
                stroke="rgba(56, 189, 248, 0.45)"
                strokeWidth="0.9"
                strokeDasharray="4,3"
              />
              <path
                d={`M ${iipAndReach.ix - 4} ${iipAndReach.iy} L ${iipAndReach.ix + 4} ${iipAndReach.iy} M ${iipAndReach.ix} ${iipAndReach.iy - 4} L ${iipAndReach.ix} ${iipAndReach.iy + 4}`}
                stroke="#f59e0b"
                strokeWidth="1.2"
              />
            </g>
          )}

          {/* LCvx Planned XY Path */}
          {planPath && (
            <path
              d={planPath}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="1.35"
              strokeDasharray="3,2.5"
            />
          )}

          {/* Flown Ground Track */}
          {trackPath && (
            <path d={trackPath} fill="none" stroke="#f59e0b" strokeWidth="1.45" strokeOpacity="0.9" />
          )}

          {/* Live Booster Marker + Horizontal Velocity Vector */}
          {f && (
            <g>
              {vxy > 0.4 && (
                <line x1={bx} y1={by} x2={velEndX} y2={velEndY} stroke="#22d3ee" strokeWidth="1.4" />
              )}
              <circle cx={bx} cy={by} r="3.6" fill="#ffffff" stroke="#090a0c" strokeWidth="1.1" />
            </g>
          )}
        </g>

        {/* Compass labels */}
        <text x={cx} y={13} textAnchor="middle" fontSize="8" fill="var(--text-muted)" className="font-mono">
          N
        </text>
        <text x={w - 8} y={cy + 3} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
          E
        </text>

        {/* Dual Wind Barb (Truth vs ESKF Online Air-Data Wind Estimate) */}
        <g transform={`translate(${w - 30}, 28)`}>
          <circle cx="0" cy="0" r="16" fill="var(--bg-surface)" stroke="var(--border-default)" strokeWidth="0.8" />
          {wTrueMag > 0.3 && (
            <line
              x1="0"
              y1="0"
              x2={(windTrue[0] / wTrueMag) * Math.min(13, 4 + wTrueMag * 0.5)}
              y2={-(windTrue[1] / wTrueMag) * Math.min(13, 4 + wTrueMag * 0.5)}
              stroke="#3b82f6"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          )}
          {wEstMag > 0.3 && (
            <line
              x1="0"
              y1="0"
              x2={(windEst[0] / wEstMag) * Math.min(13, 4 + wEstMag * 0.5)}
              y2={-(windEst[1] / wEstMag) * Math.min(13, 4 + wEstMag * 0.5)}
              stroke="#10b981"
              strokeWidth="1.3"
              strokeDasharray="2,1.5"
            />
          )}
          <circle cx="0" cy="0" r="1.6" fill="var(--text-primary)" />
        </g>

        {/* Legend & Target coords */}
        <text x="8" y={h - 6} fontSize="7.8" fill="var(--text-muted)" className="font-mono">
          Cible [{targetPad[0].toFixed(0)}, {targetPad[1].toFixed(0)}]m
        </text>
        <text x={w - 8} y={h - 6} textAnchor="end" fontSize="7.8" fill="var(--text-muted)" className="font-mono">
          {canDivert ? 'Clic radar = Divert LCvx' : `Portée ±${spanM}m`}
        </text>
      </svg>

      {/* Wind Truth vs ESKF Estimate Bar */}
      <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-text-secondary">
        <span className="flex items-center gap-1">
          <Wind size={11} className="text-accent" />
          <span>Vent Réel {wTrueMag.toFixed(1)} m/s</span>
        </span>
        <span className="text-status-ok">
          Est. ESKF {wEstMag.toFixed(1)} m/s {f?.fsw.air_data_ok ? '· PITOT OK' : '· MEM'}
        </span>
      </div>
    </div>
  );
};
