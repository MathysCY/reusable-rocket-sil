import React, { useState } from 'react';
import { Grid3X3, Loader2, Play } from 'lucide-react';
import { TradeStudyCell, TradeStudyData } from '../types';

interface TradeStudyPanelProps {
  tradeData: TradeStudyData | null;
  loading: boolean;
  wsConnected: boolean;
  onRunTrade: (preset: 'wind_prop' | 'alt_wind' | 'range_wind') => void;
  onReplayCell: (row: number, col: number) => void;
}

type MetricKey = 'error' | 'fuel' | 'gload' | 'tfin';

const PARAM_LABELS: Record<string, string> = {
  wind_speed: 'Vent sol (m/s)',
  propellant_kg: 'Ergols init (kg)',
  init_alt_m: 'Altitude (m)',
  init_crossrange_m: 'Déport XY (m)',
  wind_shear: 'Cisaillement',
};

export const TradeStudyPanel: React.FC<TradeStudyPanelProps> = ({
  tradeData,
  loading,
  wsConnected,
  onRunTrade,
  onReplayCell,
}) => {
  const [preset, setPreset] = useState<'wind_prop' | 'alt_wind' | 'range_wind'>('wind_prop');
  const [metric, setMetric] = useState<MetricKey>('error');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const cellColor = (cell: TradeStudyCell): string => {
    if (!cell.success) return 'rgba(239, 68, 68, 0.34)';
    if (metric === 'error') {
      if (cell.pos_error_m <= 1.5) return 'rgba(16, 185, 129, 0.42)';
      if (cell.pos_error_m <= 3.5) return 'rgba(16, 185, 129, 0.24)';
      return 'rgba(245, 158, 11, 0.28)';
    }
    if (metric === 'fuel') {
      return cell.prop_rem_kg > 2500
        ? 'rgba(16, 185, 129, 0.38)'
        : cell.prop_rem_kg > 900
          ? 'rgba(59, 130, 246, 0.28)'
          : 'rgba(245, 158, 11, 0.32)';
    }
    if (metric === 'gload') {
      return cell.max_g < 4.0
        ? 'rgba(16, 185, 129, 0.34)'
        : cell.max_g < 5.5
          ? 'rgba(245, 158, 11, 0.30)'
          : 'rgba(239, 68, 68, 0.30)';
    }
    const tC = (cell.max_t_fin_k ?? 293.15) - 273.15;
    return tC < 150 ? 'rgba(59, 130, 246, 0.26)' : tC < 500 ? 'rgba(245, 158, 11, 0.30)' : 'rgba(239, 68, 68, 0.32)';
  };

  const cellValueText = (cell: TradeStudyCell): string => {
    if (!cell.success) return 'FAIL';
    if (metric === 'error') return `${cell.pos_error_m.toFixed(1)}m`;
    if (metric === 'fuel') return `${(cell.prop_rem_kg / 1000).toFixed(1)}t`;
    if (metric === 'gload') return `${cell.max_g.toFixed(1)}g`;
    return `${((cell.max_t_fin_k ?? 293.15) - 273.15).toFixed(0)}°`;
  };

  return (
    <div className="space-y-3">
      {/* Configuration & Launch Card */}
      <div className="space-y-2.5 rounded-lg border border-border-default bg-elevated p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-text-primary">
            <Grid3X3 size={13} className="text-accent" aria-hidden="true" />
            <span>Matrice Paramétrique 2D (5×5)</span>
          </div>
          <span className="font-mono text-[10px] text-text-muted">C++ Multi-Thread</span>
        </div>
        <p className="text-[11px] leading-snug text-text-secondary">
          Balaye 25 combinaisons de vol en parallèle pour cartographier le domaine de vol sûr. Cliquez sur une cellule
          pour la rejouer en 3D.
        </p>

        <div className="grid grid-cols-3 gap-1 rounded-md border border-border-default bg-canvas p-1 text-[10.5px]">
          {(
            [
              ['wind_prop', 'Vent × Ergols'],
              ['alt_wind', 'Alt × Vent'],
              ['range_wind', 'Déport × Vent'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setPreset(k)}
              className={`h-6.5 rounded px-1.5 font-medium transition-colors ${
                preset === k ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={!wsConnected || loading}
          onClick={() => onRunTrade(preset)}
          className="flex h-8 w-full items-center justify-center gap-2 rounded-md bg-accent px-3 text-[12px] font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          {loading ? (
            <>
              <Loader2 size={13} className="animate-spin" />
              <span>Calcul des 25 vols 6-DoF...</span>
            </>
          ) : (
            <>
              <Play size={12} fill="currentColor" />
              <span>Lancer Matrice 5×5 (25 vols)</span>
            </>
          )}
        </button>
      </div>

      {/* Interactive Heatmap Results */}
      {tradeData && (
        <div className="space-y-2.5 rounded-lg border border-border-default bg-elevated p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[11.5px] font-semibold text-text-primary">
                Enveloppe : {tradeData.pass_count}/{tradeData.total_cells} PASS (
                {((tradeData.pass_count / Math.max(1, tradeData.total_cells)) * 100).toFixed(0)}%)
              </div>
              <div className="font-mono text-[10px] text-text-muted">
                Calculé en {(tradeData.elapsed_ms / 1000).toFixed(2)} s · Clic cellule = Replay 3D
              </div>
            </div>
            <div className="flex rounded border border-border-default bg-canvas p-0.5 font-mono text-[9.5px]">
              {(
                [
                  ['error', 'Pad'],
                  ['fuel', 'Ergols'],
                  ['gload', 'G'],
                  ['tfin', 'T°'],
                ] as Array<[MetricKey, string]>
              ).map(([mk, lbl]) => (
                <button
                  key={mk}
                  type="button"
                  onClick={() => setMetric(mk)}
                  className={`h-5 rounded px-1.5 ${
                    metric === mk ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="text-[10px] font-mono text-text-muted">
            Y : {PARAM_LABELS[tradeData.y_param] ?? tradeData.y_param} · X :{' '}
            {PARAM_LABELS[tradeData.x_param] ?? tradeData.x_param}
          </div>

          {/* 5x5 Heatmap Grid (Y descending top-to-bottom) */}
          <div className="overflow-x-auto">
            <div
              className="grid gap-1"
              style={{
                gridTemplateColumns: `46px repeat(${tradeData.x_values.length}, minmax(44px, 1fr))`,
              }}
            >
              {[...tradeData.y_values]
                .map((yVal, iy) => ({ yVal, iy }))
                .reverse()
                .map(({ yVal, iy }) => (
                  <React.Fragment key={`row-${iy}`}>
                    <div className="flex items-center justify-end pr-1 font-mono text-[9.5px] tabular-nums text-text-muted">
                      {yVal >= 1000 ? `${(yVal / 1000).toFixed(1)}k` : yVal.toFixed(0)}
                    </div>
                    {tradeData.x_values.map((xVal, col) => {
                      const cell = tradeData.cells.find((c) => c.col === col && c.row === iy);
                      if (!cell) return <div key={`${col}-${iy}`} />;
                      const key = `${iy}-${col}`;
                      const isSel = selectedKey === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setSelectedKey(key);
                            onReplayCell(iy, col);
                          }}
                          title={`X=${xVal}, Y=${yVal} · ${cell.success ? 'PASS' : cell.failure_reason} · Err=${cell.pos_error_m.toFixed(2)}m · Prop=${cell.prop_rem_kg.toFixed(0)}kg · Cliquer pour rejouer en 3D`}
                          style={{ backgroundColor: cellColor(cell) }}
                          className={`flex h-10 flex-col items-center justify-center rounded border font-mono text-[10px] tabular-nums transition-transform hover:scale-[1.04] ${
                            isSel ? 'border-accent ring-1 ring-accent' : 'border-border-subtle'
                          }`}
                        >
                          <span className="font-semibold text-text-primary">{cellValueText(cell)}</span>
                          <span className="text-[8.5px] text-text-secondary">
                            {cell.success ? `${cell.vz_td.toFixed(1)}m/s` : '✕'}
                          </span>
                        </button>
                      );
                    })}
                  </React.Fragment>
                ))}

              {/* X-axis tick labels */}
              <div />
              {tradeData.x_values.map((xVal, ix) => (
                <div
                  key={`xlab-${ix}`}
                  className="pt-0.5 text-center font-mono text-[9.5px] tabular-nums text-text-muted"
                >
                  {xVal >= 1000 ? `${(xVal / 1000).toFixed(1)}k` : xVal.toFixed(0)}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
