import React, { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import { TelemetryFrame, TimelineMarker, VehicleMeta, VisibleCharts } from '../types';

interface Series {
  label: string;
  colorVar: string;
  values: number[];
  axis?: 'left' | 'right';
  dashed?: boolean;
  unit?: string;
}

interface LimitLine {
  value: number;
  axis?: 'left' | 'right';
  label: string;
  colorVar?: string;
}

type TimeWindowMode = 'full' | 'zoom2x' | 'final10s';

interface InteractiveChartProps {
  title: string;
  leftUnit: string;
  rightUnit?: string;
  times: number[];
  windowStartIdx: number;
  windowEndIdx: number;
  playheadIdx: number;
  poweredBands: Array<[number, number]>;
  markers: TimelineMarker[];
  series: Series[];
  limits?: LimitLine[];
  symmetricLeft?: boolean;
  hoverIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
  onSeekIdx?: (idx: number) => void;
}

function computeAxisBounds(vals: number[], symmetric: boolean): [number, number] {
  const finite = vals.filter(Number.isFinite);
  let yMin = finite.length ? Math.min(...finite) : -1;
  let yMax = finite.length ? Math.max(...finite) : 1;
  if (symmetric) {
    const absMax = Math.max(0.5, Math.abs(yMin), Math.abs(yMax));
    return [-absMax * 1.12, absMax * 1.12];
  }
  const span = Math.max(0.25, yMax - yMin);
  yMin -= span * 0.08;
  yMax += span * 0.1;
  return [yMin, yMax];
}

const InteractiveChart: React.FC<InteractiveChartProps> = React.memo(
  ({
    title,
    leftUnit,
    rightUnit,
    times,
    windowStartIdx,
    windowEndIdx,
    playheadIdx,
    poweredBands,
    markers,
    series,
    limits = [],
    symmetricLeft = false,
    hoverIdx,
    onHoverIdx,
    onSeekIdx,
  }) => {
    const w = 332;
    const h = 112;
    const hasRight = Boolean(rightUnit) && series.some((s) => s.axis === 'right');
    const padL = 36;
    const padR = hasRight ? 34 : 8;
    const padT = 12;
    const padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const geom = useMemo(() => {
      const start = Math.max(0, Math.min(times.length - 1, windowStartIdx));
      const end = Math.max(start, Math.min(times.length - 1, windowEndIdx));
      const tMin = times.length ? times[start] : 0;
      const tMax = times.length ? Math.max(tMin + 0.5, times[end]) : 10;

      const leftVals: number[] = [];
      const rightVals: number[] = [];
      for (const s of series) {
        const target = s.axis === 'right' ? rightVals : leftVals;
        for (let i = start; i <= end; i++) {
          target.push(s.values[i]);
        }
      }
      for (const lim of limits) {
        if (lim.axis === 'right') rightVals.push(lim.value);
        else leftVals.push(lim.value);
      }

      const [lMin, lMax] = computeAxisBounds(leftVals, symmetricLeft);
      const [rMin, rMax] = hasRight ? computeAxisBounds(rightVals, false) : [0, 1];

      const sx = (t: number) => padL + ((t - tMin) / Math.max(1e-6, tMax - tMin)) * plotW;
      const syL = (v: number) => padT + plotH - ((v - lMin) / Math.max(1e-6, lMax - lMin)) * plotH;
      const syR = (v: number) => padT + plotH - ((v - rMin) / Math.max(1e-6, rMax - rMin)) * plotH;

      const count = end - start + 1;
      const step = Math.max(1, Math.floor(count / 190));

      const paths = series.map((s) => {
        if (count < 2) return '';
        const sy = s.axis === 'right' ? syR : syL;
        let d = '';
        for (let i = start; i <= end; i += step) {
          d += `${i === start ? 'M' : 'L'}${sx(times[i]).toFixed(1)},${sy(s.values[i]).toFixed(1)} `;
        }
        d += `L${sx(times[end]).toFixed(1)},${sy(s.values[end]).toFixed(1)}`;
        return d;
      });

      return { start, end, tMin, tMax, lMin, lMax, rMin, rMax, sx, syL, syR, paths };
    }, [times, windowStartIdx, windowEndIdx, series, limits, symmetricLeft, hasRight, padL, plotW, padT, plotH]);

    const activeIdx =
      hoverIdx !== null && hoverIdx >= 0 && hoverIdx < times.length
        ? hoverIdx
        : Math.max(0, Math.min(times.length - 1, playheadIdx));

    const pointerToIdx = (e: React.MouseEvent<SVGSVGElement>): number | null => {
      if (geom.end <= geom.start) return null;
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
      const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
      const targetT = geom.tMin + frac * (geom.tMax - geom.tMin);
      let lo = geom.start;
      let hi = geom.end;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] < targetT) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    const playheadInWindow = playheadIdx >= geom.start && playheadIdx <= geom.end;
    const hoverInWindow = hoverIdx !== null && hoverIdx >= geom.start && hoverIdx <= geom.end;

    return (
      <div className="rounded-lg border border-border-default bg-elevated px-2.5 pt-2 pb-1">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="truncate text-[11px] font-medium text-text-secondary">{title}</span>
          <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] tabular-nums">
            {series.map((s) => {
              const val = activeIdx >= 0 && activeIdx < s.values.length ? s.values[activeIdx] : null;
              return (
                <span key={s.label} className="flex items-center gap-1">
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: `var(${s.colorVar})` }}
                  />
                  <span className="text-text-muted">{s.label}</span>
                  {val !== null && (
                    <span className="text-text-primary">
                      {Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1)}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        </div>

        <svg
          viewBox={`0 0 ${w} ${h}`}
          className={`w-full select-none ${onSeekIdx ? 'cursor-crosshair' : ''}`}
          role="img"
          aria-label={title}
          onMouseMove={(e) => onHoverIdx(pointerToIdx(e))}
          onMouseLeave={() => onHoverIdx(null)}
          onClick={(e) => {
            const idx = pointerToIdx(e);
            if (idx !== null && onSeekIdx) onSeekIdx(idx);
          }}
        >
          {/* Powered Descent subtle phase band */}
          {poweredBands.map(([tA, tB], idx) => {
            const cA = Math.max(geom.tMin, tA);
            const cB = Math.min(geom.tMax, tB);
            if (cB <= cA) return null;
            return (
              <rect
                key={`pb-${idx}`}
                x={geom.sx(cA)}
                y={padT}
                width={Math.max(1, geom.sx(cB) - geom.sx(cA))}
                height={plotH}
                fill="var(--accent)"
                fillOpacity={0.055}
              />
            );
          })}

          {/* Horizontal grid hairlines */}
          <line x1={padL} y1={padT} x2={w - padR} y2={padT} stroke="var(--border-subtle)" strokeWidth="0.7" />
          <line
            x1={padL}
            y1={padT + plotH / 2}
            x2={w - padR}
            y2={padT + plotH / 2}
            stroke="var(--border-subtle)"
            strokeWidth="0.7"
          />
          <line
            x1={padL}
            y1={padT + plotH}
            x2={w - padR}
            y2={padT + plotH}
            stroke="var(--border-default)"
            strokeWidth="0.9"
          />

          {/* Zero reference line if crossing 0 on left axis */}
          {geom.lMin < 0 && geom.lMax > 0 && (
            <line
              x1={padL}
              y1={geom.syL(0)}
              x2={w - padR}
              y2={geom.syL(0)}
              stroke="var(--border-strong)"
              strokeWidth="0.75"
              strokeDasharray="3,3"
            />
          )}

          {/* Qualification / actuator limit lines */}
          {limits.map((lim) => {
            const y = lim.axis === 'right' ? geom.syR(lim.value) : geom.syL(lim.value);
            if (y < padT - 1 || y > padT + plotH + 1) return null;
            return (
              <g key={lim.label}>
                <line
                  x1={padL}
                  y1={y}
                  x2={w - padR}
                  y2={y}
                  stroke={`var(${lim.colorVar ?? '--status-warn'})`}
                  strokeOpacity={0.55}
                  strokeWidth="0.85"
                  strokeDasharray="3,3"
                />
                <text
                  x={w - padR - 2}
                  y={Math.max(padT + 7, y - 2)}
                  textAnchor="end"
                  fontSize="7.2"
                  fill={`var(${lim.colorVar ?? '--status-warn'})`}
                  className="font-mono"
                >
                  {lim.label}
                </text>
              </g>
            );
          })}

          {/* Event / fault marker vertical ticks */}
          {markers.map((m) => {
            if (m.t < geom.tMin || m.t > geom.tMax) return null;
            const x = geom.sx(m.t);
            const col =
              m.kind === 'fault'
                ? 'var(--status-danger)'
                : m.kind === 'touchdown'
                  ? 'var(--status-ok)'
                  : 'var(--text-muted)';
            return (
              <line
                key={`${m.kind}-${m.index}`}
                x1={x}
                y1={padT}
                x2={x}
                y2={padT + plotH}
                stroke={col}
                strokeOpacity={m.kind === 'fault' ? 0.5 : 0.25}
                strokeWidth="0.75"
                strokeDasharray="2,2"
              />
            );
          })}

          {/* Series paths */}
          {series.map((s, idx) =>
            geom.paths[idx] ? (
              <path
                key={s.label}
                d={geom.paths[idx]}
                fill="none"
                stroke={`var(${s.colorVar})`}
                strokeWidth={s.dashed ? 1.1 : 1.5}
                strokeDasharray={s.dashed ? '4,3' : undefined}
              />
            ) : null
          )}

          {/* Live Playhead Cursor */}
          {playheadInWindow && (
            <line
              x1={geom.sx(times[playheadIdx])}
              y1={padT}
              x2={geom.sx(times[playheadIdx])}
              y2={padT + plotH}
              stroke="var(--accent)"
              strokeOpacity={0.85}
              strokeWidth="1.15"
            />
          )}

          {/* Synchronized Hover Crosshair */}
          {hoverInWindow && hoverIdx !== null && (
            <g>
              <line
                x1={geom.sx(times[hoverIdx])}
                y1={padT}
                x2={geom.sx(times[hoverIdx])}
                y2={padT + plotH}
                stroke="var(--text-primary)"
                strokeOpacity={0.65}
                strokeWidth="0.8"
                strokeDasharray="2,2"
              />
              {series.map((s) => {
                const sy = s.axis === 'right' ? geom.syR : geom.syL;
                return (
                  <circle
                    key={s.label}
                    cx={geom.sx(times[hoverIdx])}
                    cy={sy(s.values[hoverIdx])}
                    r="2.4"
                    fill={`var(${s.colorVar})`}
                    stroke="var(--bg-canvas)"
                    strokeWidth="0.8"
                  />
                );
              })}
            </g>
          )}

          {/* Left Y-axis ticks */}
          <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {Math.abs(geom.lMax) >= 100 ? geom.lMax.toFixed(0) : geom.lMax.toFixed(1)}
          </text>
          <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {Math.abs(geom.lMin) >= 100 ? geom.lMin.toFixed(0) : geom.lMin.toFixed(1)}
          </text>

          {/* Right Y-axis ticks */}
          {hasRight && (
            <>
              <text
                x={w - padR + 4}
                y={padT + 4}
                textAnchor="start"
                fontSize="8"
                fill="var(--chart-secondary)"
                className="font-mono"
              >
                {Math.abs(geom.rMax) >= 100 ? geom.rMax.toFixed(0) : geom.rMax.toFixed(1)}
              </text>
              <text
                x={w - padR + 4}
                y={padT + plotH}
                textAnchor="start"
                fontSize="8"
                fill="var(--chart-secondary)"
                className="font-mono"
              >
                {Math.abs(geom.rMin) >= 100 ? geom.rMin.toFixed(0) : geom.rMin.toFixed(1)}
              </text>
            </>
          )}

          {/* Footer time & axis unit labels */}
          <text x={padL} y={h - 4} textAnchor="start" fontSize="7.8" fill="var(--text-muted)" className="font-mono">
            {leftUnit}
            {hasRight ? ` | ${rightUnit}` : ''}
          </text>
          <text x={w - padR} y={h - 4} textAnchor="end" fontSize="7.8" fill="var(--text-muted)" className="font-mono">
            {hoverInWindow && hoverIdx !== null
              ? `T+${times[hoverIdx].toFixed(2)}s`
              : `${geom.tMin.toFixed(1)}–${geom.tMax.toFixed(1)}s`}
          </text>
        </svg>
      </div>
    );
  }
);

InteractiveChart.displayName = 'InteractiveChart';

export const TelemetryPlots: React.FC<{
  frames: TelemetryFrame[];
  currentIdx: number;
  markers?: TimelineMarker[];
  vehicle: VehicleMeta;
  visibleCharts: VisibleCharts;
  onSeekIdx?: (idx: number) => void;
  onStartFlight?: () => void;
}> = ({ frames, currentIdx, markers = [], vehicle, visibleCharts, onSeekIdx, onStartFlight }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [windowMode, setWindowMode] = useState<TimeWindowMode>('full');

  const extracted = useMemo(() => {
    const times = frames.map((f) => f.t);
    const altTrue = frames.map((f) => f.truth.agl);
    const vzTrue = frames.map((f) => f.truth.vel[2]);

    const posErrNorm = frames.map((f) =>
      Math.hypot(
        f.truth.pos[0] - f.fsw.pos[0],
        f.truth.pos[1] - f.fsw.pos[1],
        f.truth.pos[2] - f.fsw.pos[2]
      )
    );
    const pos3Sig = frames.map(
      (f) => 3 * Math.hypot(f.fsw.pos_std[0], f.fsw.pos_std[1], f.fsw.pos_std[2])
    );

    const nisGnss = frames.map((f) => Math.min(20, f.fsw.nis_gnss));
    const baNorm = frames.map((f) =>
      f.fsw.ba_est ? Math.hypot(f.fsw.ba_est[0], f.fsw.ba_est[1], f.fsw.ba_est[2]) : 0
    );

    const throttlePct = frames.map((f) => f.truth.throttle * 100);
    const cmdThrottlePct = frames.map((f) => f.cmd.throttle * 100);
    const twr = frames.map((f) => f.truth.thrust_n / Math.max(1, f.truth.mass * 9.80665));

    const gimbalY = frames.map((f) => f.truth.gimbal_y_deg);
    const gimbalZ = frames.map((f) => f.truth.gimbal_z_deg);
    const tiltDeg = frames.map((f) => f.truth.tilt_deg);

    const qKpa = frames.map((f) => f.truth.q_pa / 1000);
    const mach = frames.map((f) => f.truth.mach);

    const gLoad = frames.map((f) => f.truth.g_load);
    const contactKn = frames.map((f) => (f.truth.f_contact_n || 0) / 1000);

    const qAlphaKpa = frames.map((f) => (f.truth.q_alpha ?? 0) / 1000);
    const tFinC = frames.map((f) => (f.truth.t_fin_k ?? 293.15) - 273.15);
    const posNees = frames.map((f) => Math.min(20, f.fsw.pos_nees ?? 0));
    const trnLock = frames.map((f) => (f.fsw.trn_locked ? 1 : 0));
    const pChBar = frames.map((f) => f.truth.p_ch_bar ?? 0);
    const pHydBar = frames.map((f) => f.truth.p_hyd_bar ?? 210);
    const pogoG = frames.map((f) => Math.abs(f.truth.pogo_g ?? 0));

    // Extract powered descent shaded time bands
    const poweredBands: Array<[number, number]> = [];
    let bandStart: number | null = null;
    for (let i = 0; i < frames.length; i++) {
      const pwr = frames[i].truth.throttle > 0.03;
      if (pwr && bandStart === null) bandStart = frames[i].t;
      else if (!pwr && bandStart !== null) {
        poweredBands.push([bandStart, frames[i].t]);
        bandStart = null;
      }
    }
    if (bandStart !== null && frames.length > 0) {
      poweredBands.push([bandStart, frames[frames.length - 1].t]);
    }

    return {
      times,
      altTrue,
      vzTrue,
      posErrNorm,
      pos3Sig,
      nisGnss,
      baNorm,
      throttlePct,
      cmdThrottlePct,
      twr,
      gimbalY,
      gimbalZ,
      tiltDeg,
      qKpa,
      mach,
      gLoad,
      contactKn,
      qAlphaKpa,
      tFinC,
      posNees,
      trnLock,
      pChBar,
      pHydBar,
      pogoG,
      poweredBands,
    };
  }, [frames]);

  const { windowStartIdx, windowEndIdx } = useMemo(() => {
    const n = frames.length;
    if (n < 2 || windowMode === 'full') return { windowStartIdx: 0, windowEndIdx: Math.max(0, n - 1) };
    const tEnd = frames[n - 1].t;
    if (windowMode === 'final10s') {
      const targetT = Math.max(frames[0].t, tEnd - 10.0);
      const idx = frames.findIndex((f) => f.t >= targetT);
      return { windowStartIdx: Math.max(0, idx), windowEndIdx: n - 1 };
    }
    // zoom2x centered around currentIdx
    const span = Math.max(20, Math.floor(n * 0.5));
    const center = Math.max(0, Math.min(n - 1, currentIdx));
    let s = Math.max(0, center - Math.floor(span / 2));
    let e = Math.min(n - 1, s + span);
    s = Math.max(0, e - span);
    return { windowStartIdx: s, windowEndIdx: e };
  }, [frames, currentIdx, windowMode]);

  if (frames.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-border-default bg-elevated px-4 py-10 text-center">
        <Activity size={20} strokeWidth={1.75} className="mb-2 text-text-muted" aria-hidden="true" />
        <div className="text-[13px] font-medium text-text-primary">Aucune télémétrie active</div>
        <p className="mt-1 text-[12px] text-text-muted">
          Lancez un vol SIL ou chargez un replay pour inspecter les courbes interactives double-axe.
        </p>
        {onStartFlight && (
          <button
            type="button"
            onClick={onStartFlight}
            className="mt-3 h-8 rounded-md bg-accent px-3 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover"
          >
            Démarrer un vol
          </button>
        )}
      </div>
    );
  }

  const anyVisible = Object.values(visibleCharts).some(Boolean);
  if (!anyVisible) {
    return (
      <div className="rounded-lg border border-border-default bg-elevated p-6 text-center text-[12px] text-text-muted">
        Toutes les courbes sont masquées. Réactivez-les dans Paramètres (`Ctrl+,`) → Affichage &amp; Modules.
      </div>
    );
  }

  const tvcLim = vehicle.tvc_max_angle_deg ?? 8;
  const playheadIdx = Math.max(0, Math.min(frames.length - 1, currentIdx));

  return (
    <div className="flex flex-col gap-2">
      {/* Compact Zoom Window Bar + Interaction Hint */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="truncate text-[10px] text-text-muted">
          {onSeekIdx ? 'Clic : saut temporel 3D · Double-axe' : 'Double-axe calibré · Phase bleue = tir'}
        </span>
        <div className="flex shrink-0 items-center rounded border border-border-default bg-canvas p-0.5 text-[10px]">
          {(
            [
              ['full', '1×'],
              ['zoom2x', '2×'],
              ['final10s', '10s'],
            ] as Array<[TimeWindowMode, string]>
          ).map(([m, lbl]) => (
            <button
              key={m}
              type="button"
              onClick={() => setWindowMode(m)}
              className={`h-5 rounded px-1.5 font-mono transition-colors ${
                windowMode === m ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {visibleCharts.altVz && (
        <InteractiveChart
          title="Altitude AGL (G) & Vitesse Vz (D)"
          leftUnit="AGL m"
          rightUnit="Vz m/s"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'AGL', colorVar: '--chart-primary', values: extracted.altTrue, axis: 'left' },
            { label: 'Vz', colorVar: '--chart-secondary', values: extracted.vzTrue, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.eskfPos && (
        <InteractiveChart
          title="ESKF Erreur Position |e| vs Enveloppe 3σ"
          leftUnit="m"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: '|e|', colorVar: '--chart-tertiary', values: extracted.posErrNorm, axis: 'left' },
            { label: '3σ', colorVar: '--chart-primary', values: extracted.pos3Sig, axis: 'left', dashed: true },
          ]}
        />
      )}

      {visibleCharts.eskfHealth && (
        <InteractiveChart
          title="Santé ESKF : NIS GNSS χ² (G) & |ba| (D)"
          leftUnit="NIS χ²"
          rightUnit="m/s²"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[{ value: 7.81, axis: 'left', label: 'χ² 95%', colorVar: '--status-warn' }]}
          series={[
            { label: 'NIS', colorVar: '--chart-primary', values: extracted.nisGnss, axis: 'left' },
            { label: '|ba|', colorVar: '--chart-secondary', values: extracted.baNorm, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.propTwr && (
        <InteractiveChart
          title="Régime Moteur % (G) & TWR Instantané (D)"
          leftUnit="%"
          rightUnit="TWR"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[
            {
              value: vehicle.min_throttle * 100,
              axis: 'left',
              label: `Min ${(vehicle.min_throttle * 100).toFixed(0)}%`,
              colorVar: '--text-muted',
            },
          ]}
          series={[
            { label: 'Réel', colorVar: '--chart-tertiary', values: extracted.throttlePct, axis: 'left' },
            { label: 'Cmd', colorVar: '--text-muted', values: extracted.cmdThrottlePct, axis: 'left', dashed: true },
            { label: 'TWR', colorVar: '--chart-secondary', values: extracted.twr, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.tvcAtt && (
        <InteractiveChart
          title="Cardan TVC δy/δz (G) & Inclinaison (D)"
          leftUnit="TVC °"
          rightUnit="Tilt °"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          symmetricLeft
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[
            { value: tvcLim, axis: 'left', label: `+${tvcLim}°`, colorVar: '--status-warn' },
            { value: -tvcLim, axis: 'left', label: `-${tvcLim}°`, colorVar: '--status-warn' },
          ]}
          series={[
            { label: 'δy', colorVar: '--chart-primary', values: extracted.gimbalY, axis: 'left' },
            { label: 'δz', colorVar: '--chart-quaternary', values: extracted.gimbalZ, axis: 'left' },
            { label: 'Tilt', colorVar: '--chart-secondary', values: extracted.tiltDeg, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.aeroMach && (
        <InteractiveChart
          title="Aéro : Pression Max-Q (G) & Mach (D)"
          leftUnit="kPa"
          rightUnit="Mach"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'Q', colorVar: '--chart-tertiary', values: extracted.qKpa, axis: 'left' },
            { label: 'Mach', colorVar: '--chart-secondary', values: extracted.mach, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.loadsContact && (
        <InteractiveChart
          title="Charge G (G) & Effort Contact Jambes (D)"
          leftUnit="g"
          rightUnit="kN"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[{ value: 6.5, axis: 'left', label: 'Lim 6.5g', colorVar: '--status-danger' }]}
          series={[
            { label: 'G', colorVar: '--chart-primary', values: extracted.gLoad, axis: 'left' },
            { label: 'F_leg', colorVar: '--chart-secondary', values: extracted.contactKn, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.qAlphaThermal && (
        <InteractiveChart
          title="Aérothermique : Q·α (G) & T° Grid Fins (D)"
          leftUnit="kPa·°"
          rightUnit="°C"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[{ value: 750, axis: 'right', label: 'Ti 750°C', colorVar: '--status-warn' }]}
          series={[
            { label: 'Q·α', colorVar: '--chart-primary', values: extracted.qAlphaKpa, axis: 'left' },
            { label: 'T_fin', colorVar: '--chart-tertiary', values: extracted.tFinC, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.eskfNees && (
        <InteractiveChart
          title="Cohérence ESKF NEES χ²(3) (G) & Lock TRN (D)"
          leftUnit="NEES"
          rightUnit="TRN"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[
            { value: 7.81, axis: 'left', label: 'χ² 95%', colorVar: '--status-warn' },
            { value: 0.35, axis: 'left', label: 'χ² 5%', colorVar: '--text-muted' },
          ]}
          series={[
            { label: 'NEES', colorVar: '--chart-primary', values: extracted.posNees, axis: 'left' },
            { label: 'TRN', colorVar: '--chart-secondary', values: extracted.trnLock, axis: 'right' },
          ]}
        />
      )}

      {visibleCharts.propInternal && (
        <InteractiveChart
          title="Plant 400 Hz : Pc / Hyd bar (G) & POGO (D)"
          leftUnit="bar"
          rightUnit="POGO g"
          times={extracted.times}
          windowStartIdx={windowStartIdx}
          windowEndIdx={windowEndIdx}
          playheadIdx={playheadIdx}
          poweredBands={extracted.poweredBands}
          markers={markers}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          limits={[{ value: 95, axis: 'left', label: 'Hyd 95b', colorVar: '--status-warn' }]}
          series={[
            { label: 'P_hyd', colorVar: '--chart-primary', values: extracted.pHydBar, axis: 'left' },
            { label: 'P_ch', colorVar: '--chart-tertiary', values: extracted.pChBar, axis: 'left' },
            { label: 'POGO', colorVar: '--chart-secondary', values: extracted.pogoG, axis: 'right' },
          ]}
        />
      )}
    </div>
  );
};
