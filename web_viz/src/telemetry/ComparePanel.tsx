import React, { useState } from 'react';
import { Eye, GitCompareArrows, Play, RefreshCw } from 'lucide-react';
import { CompareData, TelemetryFrame } from '../types';

interface ComparePanelProps {
  compareData: CompareData | null;
  loading: boolean;
  wsConnected: boolean;
  showCompareOverlay: boolean;
  onToggleCompareOverlay: () => void;
  onRunCompare: () => void;
  onLoadFlight: (which: 'lcvx' | 'zemzev') => void;
}

type CompareMetricTab = 'prop' | 'vz' | 'tvc' | 'g';

export const ComparePanel: React.FC<ComparePanelProps> = ({
  compareData,
  loading,
  wsConnected,
  showCompareOverlay,
  onToggleCompareOverlay,
  onRunCompare,
  onLoadFlight,
}) => {
  const [chartTab, setChartTab] = useState<CompareMetricTab>('prop');

  if (loading) {
    return (
      <div className="space-y-2.5" aria-busy="true" aria-label="Calcul comparaison A/B">
        <div className="h-8 animate-pulse rounded-lg bg-elevated" />
        <div className="h-44 animate-pulse rounded-lg border border-border-default bg-elevated" />
        <div className="h-32 animate-pulse rounded-lg border border-border-default bg-elevated" />
      </div>
    );
  }

  if (!compareData) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-border-default bg-elevated px-4 py-10 text-center">
        <GitCompareArrows size={20} strokeWidth={1.75} className="mb-2 text-text-muted" aria-hidden="true" />
        <div className="text-[13px] font-medium text-text-primary">Comparateur A/B — LCvx vs ZEM/ZEV</div>
        <p className="mt-1 text-[12px] text-text-muted">
          Exécute deux vols strictement identiques (même vent, même seed) pour comparer l'optimisation convexe ECOS SOCP
          face au guidage analytique ZEM/ZEV.
        </p>
        <button
          type="button"
          disabled={!wsConnected}
          onClick={onRunCompare}
          className="mt-3 flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          <GitCompareArrows size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Lancer Comparaison A/B</span>
        </button>
      </div>
    );
  }

  const a = compareData.lcvx.outcome;
  const b = compareData.zemzev.outcome;
  const propSaved = b.propellant_used_kg - a.propellant_used_kg;

  const rows = [
    {
      label: 'Statut',
      lcvx: a.success ? 'PASS' : 'FAIL',
      zem: b.success ? 'PASS' : 'FAIL',
      delta: a.success === b.success ? '=' : a.success ? 'LCvx' : 'ZEM',
      highlight: a.success ? 'text-status-ok' : 'text-status-danger',
    },
    {
      label: 'Erreur Pad (m)',
      lcvx: a.pos_error_m.toFixed(2),
      zem: b.pos_error_m.toFixed(2),
      delta: `${a.pos_error_m - b.pos_error_m >= 0 ? '+' : ''}${(a.pos_error_m - b.pos_error_m).toFixed(2)}`,
      highlight: a.pos_error_m <= b.pos_error_m ? 'text-status-ok' : 'text-text-secondary',
    },
    {
      label: 'Ergols consommés (kg)',
      lcvx: a.propellant_used_kg.toFixed(1),
      zem: b.propellant_used_kg.toFixed(1),
      delta: `${propSaved >= 0 ? '-' : '+'}${Math.abs(propSaved).toFixed(1)}`,
      highlight: propSaved > 0 ? 'text-status-ok' : 'text-status-warn',
    },
    {
      label: 'Vz Toucher (m/s)',
      lcvx: a.vz_touchdown_m_s.toFixed(2),
      zem: b.vz_touchdown_m_s.toFixed(2),
      delta: `${a.vz_touchdown_m_s - b.vz_touchdown_m_s >= 0 ? '+' : ''}${(
        a.vz_touchdown_m_s - b.vz_touchdown_m_s
      ).toFixed(2)}`,
      highlight: 'text-text-secondary',
    },
    {
      label: 'Charge Max (g)',
      lcvx: a.max_g_load.toFixed(2),
      zem: b.max_g_load.toFixed(2),
      delta: `${a.max_g_load - b.max_g_load >= 0 ? '+' : ''}${(a.max_g_load - b.max_g_load).toFixed(2)}`,
      highlight: a.max_g_load <= b.max_g_load ? 'text-status-ok' : 'text-text-secondary',
    },
    {
      label: 'Inclinaison (°)',
      lcvx: a.tilt_touchdown_deg.toFixed(2),
      zem: b.tilt_touchdown_deg.toFixed(2),
      delta: `${a.tilt_touchdown_deg - b.tilt_touchdown_deg >= 0 ? '+' : ''}${(
        a.tilt_touchdown_deg - b.tilt_touchdown_deg
      ).toFixed(2)}`,
      highlight: 'text-text-secondary',
    },
    {
      label: 'ESKF RMS (m)',
      lcvx: a.eskf_rms_pos_err_m.toFixed(2),
      zem: b.eskf_rms_pos_err_m.toFixed(2),
      delta: `${a.eskf_rms_pos_err_m - b.eskf_rms_pos_err_m >= 0 ? '+' : ''}${(
        a.eskf_rms_pos_err_m - b.eskf_rms_pos_err_m
      ).toFixed(2)}`,
      highlight: 'text-text-secondary',
    },
  ];

  // Multi-metric SVG comparison chart
  const extractMetric = (f: TelemetryFrame): number => {
    if (chartTab === 'prop') return f.truth.prop;
    if (chartTab === 'vz') return f.truth.vel[2];
    if (chartTab === 'tvc') return Math.hypot(f.truth.gimbal_y_deg, f.truth.gimbal_z_deg);
    return f.truth.g_load;
  };

  const w = 320;
  const h = 114;
  const padL = 38;
  const padR = 10;
  const padT = 12;
  const padB = 18;
  const maxT = Math.max(
    1,
    compareData.lcvx.frames[compareData.lcvx.frames.length - 1]?.t || 1,
    compareData.zemzev.frames[compareData.zemzev.frames.length - 1]?.t || 1
  );

  const valsA = compareData.lcvx.frames.map(extractMetric);
  const valsB = compareData.zemzev.frames.map(extractMetric);
  const allVals = [...valsA, ...valsB];
  let minY = chartTab === 'prop' || chartTab === 'tvc' || chartTab === 'g' ? 0 : Math.min(...allVals);
  let maxY = Math.max(...allVals);
  if (maxY - minY < 0.5) maxY = minY + 1;
  maxY += (maxY - minY) * 0.08;

  const sx = (t: number) => padL + (t / maxT) * (w - padL - padR);
  const sy = (v: number) => padT + (1 - (v - minY) / Math.max(1e-6, maxY - minY)) * (h - padT - padB);

  const buildPath = (frames: TelemetryFrame[], vals: number[]) => {
    if (frames.length < 2) return '';
    const step = Math.max(1, Math.floor(frames.length / 130));
    let d = '';
    for (let i = 0; i < frames.length; i += step) {
      d += (i === 0 ? 'M' : 'L') + `${sx(frames[i].t).toFixed(1)},${sy(vals[i]).toFixed(1)} `;
    }
    const last = frames.length - 1;
    d += `L${sx(frames[last].t).toFixed(1)},${sy(vals[last]).toFixed(1)}`;
    return d;
  };

  const chartTitle =
    chartTab === 'prop'
      ? 'Ergols restants (kg)'
      : chartTab === 'vz'
        ? 'Vitesse verticale Vz (m/s)'
        : chartTab === 'tvc'
          ? 'Amplitude Cardan |TVC| (°)'
          : 'Facteur de charge (g)';

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-semibold text-text-primary">
            A/B · {compareData.vehicle.name}
          </div>
          <div className="truncate font-mono text-[10.5px] tabular-nums text-text-muted">
            Seed #{compareData.seed} · Vent {compareData.wind_speed.toFixed(1)} m/s
          </div>
        </div>
        <button
          type="button"
          disabled={!wsConnected}
          onClick={onRunCompare}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[11.5px] font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-45"
        >
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>Recalculer</span>
        </button>
      </div>

      {/* Propellant Delta Banner */}
      <div className="rounded-lg border border-border-default bg-elevated px-3 py-2">
        <div className="text-[10.5px] uppercase tracking-wider text-text-muted">Bilan ergols LCvx vs ZEM/ZEV</div>
        <div className="mt-0.5 flex items-baseline justify-between font-mono tabular-nums">
          <span className={`text-[15px] font-semibold ${propSaved >= 0 ? 'text-status-ok' : 'text-status-warn'}`}>
            {propSaved >= 0 ? `−${propSaved.toFixed(1)} kg` : `+${Math.abs(propSaved).toFixed(1)} kg`}
          </span>
          <span className="text-[11px] text-text-secondary">
            {propSaved >= 0 ? 'économisés par LCvx' : 'consommés en plus'}
          </span>
        </div>
      </div>

      {/* 3D Overlay & Replay Switch */}
      <div className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => onLoadFlight('lcvx')}
          className="flex h-7 items-center justify-center gap-1 rounded-md border border-border-default bg-elevated text-[11px] font-medium text-text-primary hover:bg-hover"
        >
          <Play size={11} aria-hidden="true" />
          <span>LCvx</span>
        </button>
        <button
          type="button"
          onClick={() => onLoadFlight('zemzev')}
          className="flex h-7 items-center justify-center gap-1 rounded-md border border-border-default bg-elevated text-[11px] font-medium text-text-primary hover:bg-hover"
        >
          <Play size={11} aria-hidden="true" />
          <span>ZEM/ZEV</span>
        </button>
        <button
          type="button"
          onClick={onToggleCompareOverlay}
          className={`flex h-7 items-center justify-center gap-1 rounded-md border text-[11px] font-medium transition-colors ${
            showCompareOverlay
              ? 'border-accent bg-accent-muted text-text-primary'
              : 'border-border-default bg-elevated text-text-secondary hover:bg-hover'
          }`}
        >
          <Eye size={11} aria-hidden="true" />
          <span>Overlay 3D</span>
        </button>
      </div>

      {/* Side-by-side KPI Table */}
      <div className="overflow-hidden rounded-lg border border-border-default bg-elevated">
        <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
          <thead className="border-b border-border-default bg-surface text-[10px] text-text-muted">
            <tr>
              <th className="px-2.5 py-1.5 text-left font-medium">Métrique</th>
              <th className="px-2 py-1.5 text-right font-medium text-accent">LCvx</th>
              <th className="px-2 py-1.5 text-right font-medium text-text-primary">ZEM</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Delta</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="px-2.5 py-1.5 font-sans text-[11.5px] text-text-secondary">{r.label}</td>
                <td className="px-2 py-1.5 text-right text-text-primary">{r.lcvx}</td>
                <td className="px-2 py-1.5 text-right text-text-secondary">{r.zem}</td>
                <td className={`px-2.5 py-1.5 text-right ${r.highlight}`}>{r.delta}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Selectable Multi-Metric Comparison Chart */}
      <div className="rounded-lg border border-border-default bg-elevated px-2.5 pt-2 pb-1">
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <span className="truncate text-[10.5px] font-medium text-text-secondary">{chartTitle}</span>
          <div className="flex shrink-0 rounded border border-border-default bg-canvas p-0.5 text-[9.5px]">
            {(
              [
                ['prop', 'Ergols'],
                ['vz', 'Vz'],
                ['tvc', 'TVC'],
                ['g', 'G'],
              ] as Array<[CompareMetricTab, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setChartTab(k)}
                className={`h-4.5 rounded px-1.5 font-medium ${
                  chartTab === k ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full">
          <line x1={padL} y1={padT} x2={w - padR} y2={padT} stroke="var(--border-subtle)" />
          <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="var(--border-default)" />
          <path d={buildPath(compareData.lcvx.frames, valsA)} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
          <path
            d={buildPath(compareData.zemzev.frames, valsB)}
            fill="none"
            stroke="var(--text-secondary)"
            strokeWidth="1.3"
            strokeDasharray="4,3"
          />
          <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {Math.abs(maxY) >= 100 ? maxY.toFixed(0) : maxY.toFixed(1)}
          </text>
          <text x={padL - 4} y={h - padB} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {Math.abs(minY) >= 100 ? minY.toFixed(0) : minY.toFixed(1)}
          </text>
          <text x={padL} y={h - 4} textAnchor="start" fontSize="8" fill="var(--accent)" className="font-mono">
            ━ LCvx · ┄ ZEM
          </text>
          <text x={w - padR} y={h - 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {maxT.toFixed(1)}s
          </text>
        </svg>
      </div>
    </div>
  );
};
