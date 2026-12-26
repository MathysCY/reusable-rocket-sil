import React, { useState } from 'react';
import { Activity } from 'lucide-react';
import { TelemetryFrame, VehicleMeta, VisibleCharts } from '../types';

interface Series {
  label: string;
  colorVar: string;
  values: number[];
  dashed?: boolean;
}

const InteractiveChart: React.FC<{
  title: string;
  unit: string;
  times: number[];
  series: Series[];
  symmetric?: boolean;
  hoverIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
  onSeekIdx?: (idx: number) => void;
}> = ({ title, unit, times, series, symmetric = false, hoverIdx, onHoverIdx, onSeekIdx }) => {
  const w = 324;
  const h = 104;
  const padL = 38;
  const padR = 8;
  const padT = 12;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals = series.flatMap((s) => s.values).filter(Number.isFinite);
  let yMin = allVals.length ? Math.min(...allVals) : -1;
  let yMax = allVals.length ? Math.max(...allVals) : 1;
  if (symmetric) {
    const absMax = Math.max(0.5, Math.abs(yMin), Math.abs(yMax));
    yMin = -absMax * 1.12;
    yMax = absMax * 1.12;
  } else {
    const span = Math.max(0.5, yMax - yMin);
    yMin -= span * 0.08;
    yMax += span * 0.1;
  }

  const tMin = times.length ? times[0] : 0;
  const tMax = times.length ? Math.max(tMin + 1, times[times.length - 1]) : 10;

  const sx = (t: number) => padL + ((t - tMin) / (tMax - tMin)) * plotW;
  const sy = (v: number) => padT + plotH - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

  const activeIdx = hoverIdx !== null && hoverIdx < times.length ? hoverIdx : times.length - 1;

  const pointerToIdx = (e: React.MouseEvent<SVGSVGElement>): number | null => {
    if (times.length < 2) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
    const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
    const targetT = tMin + frac * (tMax - tMin);
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < targetT) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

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
                {val !== null && <span className="text-text-primary">{val.toFixed(1)}</span>}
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
        <line x1={padL} y1={padT} x2={w - padR} y2={padT} stroke="var(--border-subtle)" strokeWidth="0.8" />
        <line
          x1={padL}
          y1={padT + plotH / 2}
          x2={w - padR}
          y2={padT + plotH / 2}
          stroke="var(--border-subtle)"
          strokeWidth="0.8"
        />
        <line
          x1={padL}
          y1={padT + plotH}
          x2={w - padR}
          y2={padT + plotH}
          stroke="var(--border-default)"
          strokeWidth="1"
        />
        {yMin < 0 && yMax > 0 && (
          <line
            x1={padL}
            y1={sy(0)}
            x2={w - padR}
            y2={sy(0)}
            stroke="var(--border-strong)"
            strokeWidth="0.8"
            strokeDasharray="3,3"
          />
        )}

        {series.map((s) => {
          if (times.length < 2) return null;
          const step = Math.max(1, Math.floor(times.length / 180));
          let d = '';
          for (let i = 0; i < times.length; i += step) {
            const x = sx(times[i]).toFixed(1);
            const y = sy(s.values[i]).toFixed(1);
            d += (i === 0 ? 'M' : 'L') + `${x},${y} `;
          }
          const last = times.length - 1;
          d += `L${sx(times[last]).toFixed(1)},${sy(s.values[last]).toFixed(1)}`;
          return (
            <path
              key={s.label}
              d={d}
              fill="none"
              stroke={`var(${s.colorVar})`}
              strokeWidth={s.dashed ? 1.1 : 1.5}
              strokeDasharray={s.dashed ? '4,3' : undefined}
            />
          );
        })}

        {/* Synchronized Hover Crosshair */}
        {hoverIdx !== null && hoverIdx < times.length && (
          <g>
            <line
              x1={sx(times[hoverIdx])}
              y1={padT}
              x2={sx(times[hoverIdx])}
              y2={padT + plotH}
              stroke="var(--text-secondary)"
              strokeWidth="0.8"
              strokeDasharray="2,2"
            />
            {series.map((s) => (
              <circle
                key={s.label}
                cx={sx(times[hoverIdx])}
                cy={sy(s.values[hoverIdx])}
                r="2.4"
                fill={`var(${s.colorVar})`}
                stroke="var(--bg-canvas)"
                strokeWidth="0.8"
              />
            ))}
          </g>
        )}

        <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize="8.5" fill="var(--text-muted)" className="font-mono">
          {yMax.toFixed(1)}
        </text>
        <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize="8.5" fill="var(--text-muted)" className="font-mono">
          {yMin.toFixed(1)}
        </text>
        <text x={w - padR} y={h - 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
          {hoverIdx !== null && hoverIdx < times.length
            ? `T+${times[hoverIdx].toFixed(2)}s (${unit})`
            : `${tMax.toFixed(1)}s (${unit})`}
        </text>
      </svg>
    </div>
  );
};

export const TelemetryPlots: React.FC<{
  history: TelemetryFrame[];
  vehicle: VehicleMeta;
  visibleCharts: VisibleCharts;
  onSeekIdx?: (idx: number) => void;
  onStartFlight?: () => void;
}> = ({ history, visibleCharts, onSeekIdx, onStartFlight }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (history.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-border-default bg-elevated px-4 py-10 text-center">
        <Activity size={20} strokeWidth={1.75} className="mb-2 text-text-muted" aria-hidden="true" />
        <div className="text-[13px] font-medium text-text-primary">Aucune télémétrie active</div>
        <p className="mt-1 text-[12px] text-text-muted">
          Lancez un vol SIL ou chargez un replay pour inspecter les courbes interactives.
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

  const times = history.map((f) => f.t);
  const altTrue = history.map((f) => f.truth.agl);
  const vzTrue = history.map((f) => f.truth.vel[2]);

  const posErrNorm = history.map((f) =>
    Math.hypot(
      f.truth.pos[0] - f.fsw.pos[0],
      f.truth.pos[1] - f.fsw.pos[1],
      f.truth.pos[2] - f.fsw.pos[2]
    )
  );
  const pos3Sig = history.map(
    (f) => 3 * Math.hypot(f.fsw.pos_std[0], f.fsw.pos_std[1], f.fsw.pos_std[2])
  );

  const nisGnss = history.map((f) => Math.min(20, f.fsw.nis_gnss));
  const baNorm = history.map((f) =>
    f.fsw.ba_est ? Math.hypot(f.fsw.ba_est[0], f.fsw.ba_est[1], f.fsw.ba_est[2]) * 10 : 0
  );

  const throttlePct = history.map((f) => f.truth.throttle * 100);
  const twrScaled = history.map((f) => (f.truth.thrust_n / Math.max(1, f.truth.mass * 9.80665)) * 25); // 25% = 1.0 TWR visual scale or plot real TWR separately
  const cmdThrottlePct = history.map((f) => f.cmd.throttle * 100);

  const gimbalY = history.map((f) => f.truth.gimbal_y_deg);
  const gimbalZ = history.map((f) => f.truth.gimbal_z_deg);
  const tiltDeg = history.map((f) => f.truth.tilt_deg);

  const qKpa = history.map((f) => f.truth.q_pa / 1000);
  const machX10 = history.map((f) => f.truth.mach * 10);
  const aoaDeg = history.map((f) => Math.min(35, f.truth.aoa_deg));

  const gLoad = history.map((f) => f.truth.g_load);
  const contactKn = history.map((f) => (f.truth.f_contact_n || 0) / 100000); // ×100 kN to fit cleanly with G

  const anyVisible = Object.values(visibleCharts).some(Boolean);
  if (!anyVisible) {
    return (
      <div className="rounded-lg border border-border-default bg-elevated p-6 text-center text-[12px] text-text-muted">
        Toutes les courbes sont masquées. Réactivez-les dans Paramètres (`Ctrl+,`) → Affichage &amp; Modules.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {onSeekIdx && (
        <div className="px-0.5 text-[10.5px] text-text-muted">
          Survol : lecture synchronisée · Clic : sauter à l'instant en 3D
        </div>
      )}

      {visibleCharts.altVz && (
        <InteractiveChart
          title="Altitude AGL & Vitesse Vz"
          unit="m | m/s"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'AGL', colorVar: '--chart-primary', values: altTrue },
            { label: 'Vz', colorVar: '--chart-secondary', values: vzTrue },
          ]}
        />
      )}
      {visibleCharts.eskfPos && (
        <InteractiveChart
          title="ESKF Erreur Position vs 3σ"
          unit="m"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: '|e|', colorVar: '--chart-tertiary', values: posErrNorm },
            { label: '3σ', colorVar: '--chart-primary', values: pos3Sig, dashed: true },
          ]}
        />
      )}
      {visibleCharts.eskfHealth && (
        <InteractiveChart
          title="Santé ESKF (NIS GNSS χ² & |ba|×10)"
          unit="χ² | dm/s²"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'NIS', colorVar: '--chart-primary', values: nisGnss },
            { label: '|ba|×10', colorVar: '--chart-secondary', values: baNorm },
          ]}
        />
      )}
      {visibleCharts.propTwr && (
        <InteractiveChart
          title="Poussée Moteur (Réel / Cmd / TWR×25)"
          unit="%"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'Réel', colorVar: '--chart-tertiary', values: throttlePct },
            { label: 'Cmd', colorVar: '--text-muted', values: cmdThrottlePct, dashed: true },
            { label: 'TWR×25', colorVar: '--chart-primary', values: twrScaled, dashed: true },
          ]}
        />
      )}
      {visibleCharts.tvcAtt && (
        <InteractiveChart
          title="Cardan TVC & Inclinaison"
          unit="deg"
          times={times}
          symmetric
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'δy', colorVar: '--chart-primary', values: gimbalY },
            { label: 'δz', colorVar: '--chart-quaternary', values: gimbalZ },
            { label: 'Tilt', colorVar: '--chart-secondary', values: tiltDeg },
          ]}
        />
      )}
      {visibleCharts.aeroMach && (
        <InteractiveChart
          title="Aérodynamique : Max-Q, Mach×10 & AoA"
          unit="kPa | M | °"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'kPa', colorVar: '--chart-tertiary', values: qKpa },
            { label: 'M×10', colorVar: '--chart-primary', values: machX10 },
            { label: 'AoA°', colorVar: '--chart-secondary', values: aoaDeg, dashed: true },
          ]}
        />
      )}
      {visibleCharts.loadsContact && (
        <InteractiveChart
          title="Charge G & Effort Contact Jambes (×100 kN)"
          unit="g | 100kN"
          times={times}
          hoverIdx={hoverIdx}
          onHoverIdx={setHoverIdx}
          onSeekIdx={onSeekIdx}
          series={[
            { label: 'G', colorVar: '--chart-primary', values: gLoad },
            { label: 'F_leg', colorVar: '--chart-tertiary', values: contactKn },
          ]}
        />
      )}
    </div>
  );
};
