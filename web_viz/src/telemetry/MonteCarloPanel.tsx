import React, { useMemo, useState } from 'react';
import { ArrowUpDown, BarChart3, Play, RefreshCw, Search } from 'lucide-react';
import { MonteCarloData } from '../types';

interface MonteCarloPanelProps {
  mcData: MonteCarloData | null;
  loading: boolean;
  wsConnected: boolean;
  onRunCampaign: (runs: number) => void;
  onSelectRun: (runId: number) => void;
  onReplayFeatured: (which: 'median' | 'worst') => void;
  selectedRunId: number | null;
}

type SortKey = 'run_id' | 'pos_error_m' | 'vz_touchdown_m_s' | 'wind_ground_m_s';

export const MonteCarloPanel: React.FC<MonteCarloPanelProps> = ({
  mcData,
  loading,
  wsConnected,
  onRunCampaign,
  onSelectRun,
  onReplayFeatured,
  selectedRunId,
}) => {
  const [filter, setFilter] = useState<'all' | 'pass' | 'fail'>('all');
  const [searchId, setSearchId] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('pos_error_m');
  const [sortDesc, setSortDesc] = useState(true);

  const filteredRuns = useMemo(() => {
    if (!mcData) return [];
    return mcData.runs
      .filter((r) => {
        if (filter === 'pass' && !r.outcome.success) return false;
        if (filter === 'fail' && r.outcome.success) return false;
        if (searchId.trim() && !String(r.run_id).includes(searchId.trim())) return false;
        return true;
      })
      .sort((a, b) => {
        const av =
          sortKey === 'run_id'
            ? a.run_id
            : sortKey === 'wind_ground_m_s'
              ? a.inputs.wind_ground_m_s
              : a.outcome[sortKey];
        const bv =
          sortKey === 'run_id'
            ? b.run_id
            : sortKey === 'wind_ground_m_s'
              ? b.inputs.wind_ground_m_s
              : b.outcome[sortKey];
        return sortDesc ? bv - av : av - bv;
      });
  }, [mcData, filter, searchId, sortKey, sortDesc]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) {
      setSortDesc((d) => !d);
    } else {
      setSortKey(k);
      setSortDesc(true);
    }
  };

  // Structural skeleton matching final KPI + Bullseye + Table geometry (zero layout shift)
  if (loading) {
    return (
      <div className="space-y-2.5" aria-busy="true" aria-label="Calcul campagne Monte-Carlo en cours">
        <div className="flex items-center justify-between">
          <div className="h-4 w-44 animate-pulse rounded bg-elevated" />
          <div className="h-7 w-24 animate-pulse rounded bg-elevated" />
        </div>
        <div className="grid grid-cols-2 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-lg border border-border-default bg-elevated" />
          ))}
        </div>
        <div className="h-[220px] animate-pulse rounded-lg border border-border-default bg-elevated" />
        <div className="h-[180px] animate-pulse rounded-lg border border-border-default bg-elevated" />
      </div>
    );
  }

  if (!mcData) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-border-default bg-elevated px-4 py-10 text-center">
        <BarChart3 size={20} strokeWidth={1.75} className="mb-2 text-text-muted" aria-hidden="true" />
        <div className="text-[13px] font-medium text-text-primary">Aucune campagne Monte-Carlo</div>
        <p className="mt-1 text-[12px] text-text-muted">
          Exécutez 100 atterrissages dispersés en parallèle (C++ 12 threads) pour évaluer CEP50/CEP95 et sensibilités.
        </p>
        <button
          type="button"
          disabled={!wsConnected}
          onClick={() => onRunCampaign(100)}
          className="mt-3 flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Lancer 100 vols Monte-Carlo</span>
        </button>
      </div>
    );
  }

  const s = mcData.summary;
  const maxR = Math.max(6, Math.ceil(Math.max(s.max_pos_error_m, s.cep95_m * 1.4) * 1.2));
  const sz = 250;
  const cx = sz / 2;
  const cy = sz / 2;
  const sc = (sz * 0.42) / maxR;
  const sx = (x: number) => cx + x * sc;
  const sy = (y: number) => cy - y * sc;
  const [mx, my] = s.mean_landing_xy_m;

  return (
    <div className="flex flex-col gap-2.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-semibold text-text-primary">
            Campagne {s.total_runs}× · {mcData.guidance}
          </div>
          <div className="truncate font-mono text-[10.5px] tabular-nums text-text-muted">
            {s.wall_time_s.toFixed(2)}s C++ · ESKF {s.mean_eskf_pos_rms_m.toFixed(2)} m
          </div>
        </div>
        <button
          type="button"
          disabled={!wsConnected}
          onClick={() => onRunCampaign(100)}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[11.5px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>Relancer 100×</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-lg border border-border-default bg-elevated px-2.5 py-2">
          <div className="text-[10.5px] text-text-muted">Taux de succès</div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span
              className={`text-[15px] font-semibold ${
                s.success_rate_pct >= 95 ? 'text-status-ok' : 'text-status-warn'
              }`}
            >
              {s.success_rate_pct.toFixed(1)}%
            </span>
            <span className="text-[10.5px] text-text-muted">
              {s.successes}/{s.total_runs}
            </span>
          </div>
        </div>
        <div className="rounded-lg border border-border-default bg-elevated px-2.5 py-2">
          <div className="text-[10.5px] text-text-muted">CEP50 / CEP95</div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-[15px] font-semibold text-text-primary">{s.cep50_m.toFixed(2)}m</span>
            <span className="text-[10.5px] text-text-muted">P95 {s.cep95_m.toFixed(2)}m</span>
          </div>
        </div>
        <div className="rounded-lg border border-border-default bg-elevated px-2.5 py-2">
          <div className="text-[10.5px] text-text-muted">Vz Toucher</div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-[14px] font-semibold text-text-primary">{s.mean_vz_td_m_s.toFixed(2)}</span>
            <span className="text-[10.5px] text-text-muted">P95 {s.p95_vz_td_m_s.toFixed(2)} m/s</span>
          </div>
        </div>
        <div className="rounded-lg border border-border-default bg-elevated px-2.5 py-2">
          <div className="text-[10.5px] text-text-muted">Inclinaison</div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-[14px] font-semibold text-text-primary">{s.mean_tilt_td_deg.toFixed(2)}°</span>
            <span className="text-[10.5px] text-text-muted">P95 {s.p95_tilt_td_deg.toFixed(2)}°</span>
          </div>
        </div>
      </div>

      {/* Featured Replays */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onReplayFeatured('median')}
          className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-hover"
        >
          <Play size={11} strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">Médian (#{s.median_run_id})</span>
        </button>
        <button
          type="button"
          onClick={() => onReplayFeatured('worst')}
          className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-hover"
        >
          <Play size={11} strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">
            Pire cas (#{s.worst_fail_run_id >= 0 ? s.worst_fail_run_id : s.worst_pass_run_id})
          </span>
        </button>
      </div>

      {/* 2D Bullseye Dispersion SVG */}
      <div className="rounded-lg border border-border-default bg-canvas p-1.5">
        <svg viewBox={`0 0 ${sz} ${sz}`} className="w-full" role="img" aria-label="Dispersion 2D Monte-Carlo">
          <line x1={8} y1={cy} x2={sz - 8} y2={cy} stroke="var(--border-subtle)" />
          <line x1={cx} y1={8} x2={cx} y2={sz - 8} stroke="var(--border-subtle)" />
          {[2, 5, 10]
            .filter((r) => r <= maxR)
            .map((r) => (
              <g key={r}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={r * sc}
                  fill="none"
                  stroke={r === 5 ? 'var(--accent)' : 'var(--border-strong)'}
                  strokeWidth={r === 5 ? 1.3 : 0.8}
                  strokeDasharray={r === 5 ? '4,3' : '2,3'}
                />
                <text
                  x={cx + r * sc + 3}
                  y={cy - 3}
                  fontSize="8.5"
                  fill={r === 5 ? 'var(--accent)' : 'var(--text-muted)'}
                  className="font-mono"
                >
                  {r}m
                </text>
              </g>
            ))}

          <ellipse
            cx={sx(mx)}
            cy={sy(my)}
            rx={3 * s.ellipse_1sigma_a_m * sc}
            ry={3 * s.ellipse_1sigma_b_m * sc}
            transform={`rotate(${-s.ellipse_angle_deg} ${sx(mx)} ${sy(my)})`}
            fill="var(--text-secondary)"
            fillOpacity={0.05}
            stroke="var(--text-secondary)"
            strokeWidth={0.9}
            strokeDasharray="3,3"
          />
          <ellipse
            cx={sx(mx)}
            cy={sy(my)}
            rx={s.ellipse_1sigma_a_m * sc}
            ry={s.ellipse_1sigma_b_m * sc}
            transform={`rotate(${-s.ellipse_angle_deg} ${sx(mx)} ${sy(my)})`}
            fill="var(--accent)"
            fillOpacity={0.14}
            stroke="var(--accent)"
            strokeWidth={1.2}
          />

          {mcData.runs.map((r) => {
            const [x, y] = r.outcome.landing_xy_m;
            const sel = r.run_id === selectedRunId;
            return (
              <circle
                key={r.run_id}
                cx={sx(x)}
                cy={sy(y)}
                r={sel ? 4.8 : 2.6}
                fill={sel ? 'var(--accent)' : r.outcome.success ? 'var(--status-ok)' : 'var(--status-danger)'}
                fillOpacity={sel ? 1 : 0.85}
                stroke={sel ? 'var(--text-primary)' : 'var(--bg-canvas)'}
                strokeWidth={sel ? 1.3 : 0.5}
                className="cursor-pointer"
                onClick={() => onSelectRun(r.run_id)}
              >
                <title>
                  Tir #{r.run_id} | err={r.outcome.pos_error_m.toFixed(2)}m | Vz={r.outcome.vz_touchdown_m_s.toFixed(2)}
                  m/s | Vent={r.inputs.wind_ground_m_s.toFixed(1)}m/s
                </title>
              </circle>
            );
          })}
        </svg>
      </div>

      {/* Spearman Sensitivity */}
      <div className="space-y-1.5 rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="text-[10.5px] font-medium uppercase tracking-wider text-text-muted">
          Sensibilité Spearman (vs Erreur Pad)
        </div>
        {mcData.sensitivity.slice(0, 5).map((item) => {
          const pct = Math.min(100, Math.abs(item.spearman_pos_error) * 100);
          return (
            <div key={item.parameter} className="grid grid-cols-[120px_1fr_38px] items-center gap-2 text-[11px]">
              <code className="truncate font-mono text-[10.5px] text-text-secondary" title={item.parameter}>
                {item.parameter}
              </code>
              <div className="h-1.5 overflow-hidden rounded-full bg-active">
                <div
                  className={item.spearman_pos_error >= 0 ? 'h-full bg-accent' : 'h-full bg-text-secondary'}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="text-right font-mono text-[10.5px] tabular-nums text-text-primary">
                {item.spearman_pos_error.toFixed(2)}
              </span>
            </div>
          );
        })}
      </div>

      {/* Dense Filterable & Sortable 100-Run Data Table */}
      <div className="overflow-hidden rounded-lg border border-border-default bg-elevated">
        <div className="flex items-center justify-between gap-1.5 border-b border-border-default px-2 py-1.5">
          <div className="flex items-center gap-1">
            {(['all', 'pass', 'fail'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`h-6 rounded px-1.5 text-[11px] font-medium transition-colors ${
                  filter === f ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-secondary'
                }`}
              >
                {f === 'all' ? `Tous (${mcData.runs.length})` : f === 'pass' ? 'PASS' : 'FAIL'}
              </button>
            ))}
          </div>
          <div className="relative flex items-center">
            <Search size={11} className="pointer-events-none absolute left-2 text-text-muted" aria-hidden="true" />
            <input
              type="text"
              value={searchId}
              onChange={(e) => setSearchId(e.target.value)}
              placeholder="#ID"
              aria-label="Filtrer par numéro de tir"
              className="h-6 w-16 rounded border border-border-default bg-surface pl-5 pr-1.5 font-mono text-[11px] text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="max-h-[210px] overflow-y-auto">
          {filteredRuns.length === 0 ? (
            <div className="px-3 py-5 text-center text-[11.5px] text-text-muted">
              Aucun tir pour ce filtre.{' '}
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setSearchId('');
                }}
                className="text-accent hover:underline"
              >
                Réinitialiser
              </button>
            </div>
          ) : (
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 z-10 border-b border-border-default bg-surface text-[10px] text-text-muted">
                <tr>
                  <th className="px-2 py-1.5 font-medium">
                    <button type="button" onClick={() => toggleSort('run_id')} className="inline-flex items-center gap-0.5 hover:text-text-primary">
                      # <ArrowUpDown size={9} aria-hidden="true" />
                    </button>
                  </th>
                  <th className="px-1.5 py-1.5 font-medium">Stat</th>
                  <th className="px-1.5 py-1.5 text-right font-medium">
                    <button type="button" onClick={() => toggleSort('pos_error_m')} className="inline-flex items-center gap-0.5 hover:text-text-primary">
                      Err <ArrowUpDown size={9} aria-hidden="true" />
                    </button>
                  </th>
                  <th className="px-1.5 py-1.5 text-right font-medium">
                    <button type="button" onClick={() => toggleSort('vz_touchdown_m_s')} className="inline-flex items-center gap-0.5 hover:text-text-primary">
                      Vz <ArrowUpDown size={9} aria-hidden="true" />
                    </button>
                  </th>
                  <th className="px-2 py-1.5 text-right font-medium">
                    <button type="button" onClick={() => toggleSort('wind_ground_m_s')} className="inline-flex items-center gap-0.5 hover:text-text-primary">
                      Vent <ArrowUpDown size={9} aria-hidden="true" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {filteredRuns.map((r) => {
                  const sel = r.run_id === selectedRunId;
                  return (
                    <tr
                      key={r.run_id}
                      onClick={() => onSelectRun(r.run_id)}
                      className={`cursor-pointer transition-colors ${
                        sel ? 'bg-accent-muted text-text-primary' : 'text-text-secondary hover:bg-hover'
                      }`}
                    >
                      <td className="px-2 py-1.5 text-text-primary">#{r.run_id}</td>
                      <td className="px-1.5 py-1.5">
                        <span
                          className={`inline-block h-1.5 w-1.5 rounded-full ${
                            r.outcome.success ? 'bg-status-ok' : 'bg-status-danger'
                          }`}
                          title={r.outcome.success ? 'PASS' : r.outcome.failure_reason}
                        />
                      </td>
                      <td className="px-1.5 py-1.5 text-right">{r.outcome.pos_error_m.toFixed(2)}m</td>
                      <td className="px-1.5 py-1.5 text-right">{r.outcome.vz_touchdown_m_s.toFixed(2)}</td>
                      <td className="px-2 py-1.5 text-right text-text-muted">
                        {r.inputs.wind_ground_m_s.toFixed(1)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
