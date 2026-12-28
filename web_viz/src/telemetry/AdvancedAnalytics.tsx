import React, { useMemo } from 'react';
import { Activity, Flame, Layers, Waves } from 'lucide-react';
import { FlightOutcome, TelemetryFrame, VehicleMeta } from '../types';

interface AdvancedAnalyticsProps {
  frames: TelemetryFrame[];
  currentIdx: number;
  vehicle: VehicleMeta;
  outcome: FlightOutcome | null;
  notchEnabled: boolean;
  onToggleNotch?: (enabled: boolean) => void;
}

/**
 * Computes single-sided Hann-windowed magnitude spectrum (0..maxFreqHz) in pure TypeScript
 */
function computeMagnitudeSpectrum(
  samples: number[],
  fsHz: number,
  maxFreqHz = 12,
  bins = 64
): Array<{ freq: number; amp: number }> {
  const n = samples.length;
  if (n < 16 || fsHz <= 1) return [];
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;

  const windowed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    windowed[i] = (samples[i] - mean) * w;
  }

  const out: Array<{ freq: number; amp: number }> = [];
  const scale = 4.0 / n; // Hann coherent gain compensation
  for (let b = 0; b < bins; b++) {
    const freq = (b / (bins - 1)) * maxFreqHz;
    if (freq > fsHz * 0.48) break;
    const w = (2 * Math.PI * freq) / fsHz;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const ang = w * i;
      re += windowed[i] * Math.cos(ang);
      im -= windowed[i] * Math.sin(ang);
    }
    out.push({ freq, amp: Math.hypot(re, im) * scale });
  }
  return out;
}

export const AdvancedAnalytics: React.FC<AdvancedAnalyticsProps> = ({
  frames,
  currentIdx,
  vehicle,
  outcome,
  notchEnabled,
  onToggleNotch,
}) => {
  const safeIdx = frames.length > 0 ? Math.max(0, Math.min(frames.length - 1, currentIdx)) : -1;
  const f = safeIdx >= 0 ? frames[safeIdx] : null;

  // 1. True Δv Waterfall Accounting
  const dvBudget = useMemo(() => {
    const src = outcome ?? null;
    const dvIdeal = src?.dv_ideal_m_s ?? f?.truth.dv_ideal ?? 0;
    const dvGrav = src?.dv_gravity_loss_m_s ?? f?.truth.dv_grav ?? 0;
    const dvDrag = src?.dv_drag_loss_m_s ?? f?.truth.dv_drag ?? 0;
    const dvSteer = src?.dv_steering_loss_m_s ?? f?.truth.dv_steer ?? 0;
    const dvBp = src?.dv_backpressure_loss_m_s ?? f?.truth.dv_bp ?? 0;
    const dvNet = Math.max(0, dvIdeal - dvGrav - dvSteer - dvBp + dvDrag);
    return { dvIdeal, dvGrav, dvDrag, dvSteer, dvBp, dvNet };
  }, [outcome, f]);

  // 2. Pure-TS FFT Spectral Analysis on Structural Bending Flex (mm) & Slosh (mm)
  const fftData = useMemo(() => {
    if (frames.length < 24) return null;
    const end = Math.min(frames.length - 1, Math.max(23, safeIdx));
    const start = Math.max(0, end - 256);
    const slice = frames.slice(start, end + 1);
    const dtAvg =
      slice.length > 1 ? Math.max(0.005, (slice[slice.length - 1].t - slice[0].t) / (slice.length - 1)) : 0.04;
    const fsHz = 1 / dtAvg;

    const flexSamples = slice.map((fr) => fr.truth.flex_mm ?? 0);
    const sloshSamples = slice.map((fr) => (fr.truth.slosh_m ? fr.truth.slosh_m[0] * 1000 : 0));

    const maxF = Math.min(12, Math.floor(fsHz * 0.48));
    const flexSpec = computeMagnitudeSpectrum(flexSamples, fsHz, maxF, 56);
    const sloshSpec = computeMagnitudeSpectrum(sloshSamples, fsHz, maxF, 56);

    let peakFlexF = 0;
    let peakFlexA = 0;
    for (const p of flexSpec) {
      if (p.freq > 0.6 && p.amp > peakFlexA) {
        peakFlexA = p.amp;
        peakFlexF = p.freq;
      }
    }

    const curProp = f?.truth.prop ?? vehicle.initial_propellant_kg;
    const cap = Math.max(vehicle.propellant_capacity_kg ?? vehicle.initial_propellant_kg, 1);
    const propFrac = Math.max(0, Math.min(1, curProp / cap));
    const expectedFlexHz = 4.2 + propFrac * (2.6 - 4.2);

    return { flexSpec, sloshSpec, maxF, peakFlexF, peakFlexA, expectedFlexHz, fsHz };
  }, [frames, safeIdx, f, vehicle]);

  // 3. Aerothermal & Dual-Tank Peak Metrics
  const aeroStats = useMemo(() => {
    const tFinC = (f?.truth.t_fin_k ?? 293.15) - 273.15;
    const peakFinC = (outcome?.max_temp_grid_fin_k ?? f?.truth.t_fin_k ?? 293.15) - 273.15;
    const heatKw = f?.truth.heat_kw ?? 0;
    const heatLoad = outcome?.total_heat_load_mj_m2 ?? f?.truth.heat_load_mj ?? 0;
    const qAlphaKpaDeg = (f?.truth.q_alpha ?? 0) / 1000;
    const staticMargin = f?.truth.static_margin ?? 0;
    const srpReliefPct = Math.max(0, (1 - (f?.truth.srp_drag ?? 1)) * 100);
    const loxKg = f?.truth.lox_kg ?? (f ? f.truth.prop * 0.703 : vehicle.initial_propellant_kg * 0.703);
    const rp1Kg = f?.truth.rp1_kg ?? (f ? f.truth.prop * 0.297 : vehicle.initial_propellant_kg * 0.297);
    return { tFinC, peakFinC, heatKw, heatLoad, qAlphaKpaDeg, staticMargin, srpReliefPct, loxKg, rp1Kg };
  }, [f, outcome, vehicle.initial_propellant_kg]);

  const dvRows = [
    { label: 'Δv Idéal', val: dvBudget.dvIdeal, color: 'var(--accent)', sign: '' },
    { label: '− Gravité', val: dvBudget.dvGrav, color: '#ef4444', sign: '−' },
    { label: '+ Traînée Aéro', val: dvBudget.dvDrag, color: '#10b981', sign: '+' },
    { label: '− Contre-Pression', val: dvBudget.dvBp, color: '#f59e0b', sign: '−' },
    { label: '− Braquage TVC', val: dvBudget.dvSteer, color: '#a855f7', sign: '−' },
  ];
  const dvScale = Math.max(100, dvBudget.dvIdeal, dvBudget.dvNet);

  return (
    <div className="space-y-2.5">
      {/* 1. True Δv Waterfall Budget */}
      <div className="rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-primary">
            <Layers size={12} className="text-accent" aria-hidden="true" />
            <span>Bilan Δv Propulsif (Waterfall)</span>
          </div>
          <span className="font-mono text-[10.5px] font-semibold text-accent">
            Net {dvBudget.dvNet.toFixed(0)} m/s
          </span>
        </div>
        <div className="space-y-1.5 font-mono text-[10px] tabular-nums">
          {dvRows.map((row) => {
            const pct = Math.min(100, Math.max(1.5, (row.val / dvScale) * 100));
            return (
              <div key={row.label} className="grid grid-cols-[96px_1fr_54px] items-center gap-2">
                <span className="truncate font-sans text-[10.5px] text-text-secondary">{row.label}</span>
                <div className="h-2 overflow-hidden rounded-sm bg-canvas">
                  <div className="h-full rounded-sm" style={{ width: `${pct}%`, backgroundColor: row.color }} />
                </div>
                <span className="text-right text-text-primary">
                  {row.sign}
                  {row.val.toFixed(0)} m/s
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Pure-TS FFT Structural Bending Flex & Slosh Spectrum + Live Notch Toggle */}
      <div className="rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-primary">
            <Waves size={12} className="text-accent" aria-hidden="true" />
            <span>Spectre FFT Flexion &amp; Slosh</span>
          </div>
          {onToggleNotch && (
            <button
              type="button"
              onClick={() => onToggleNotch(!notchEnabled)}
              title="Activer ou couper le filtre Biquad Notch anti-flexion du calculateur FSW"
              className={`h-5.5 rounded border px-2 font-mono text-[9.5px] font-semibold transition-colors ${
                notchEnabled
                  ? 'border-status-ok/40 bg-status-ok/15 text-status-ok'
                  : 'border-status-warn/45 bg-status-warn/15 text-status-warn'
              }`}
            >
              NOTCH {notchEnabled ? 'ON' : 'OFF'}
            </button>
          )}
        </div>

        {fftData && fftData.flexSpec.length > 2 ? (
          <>
            <svg viewBox="0 0 300 92" className="w-full rounded border border-border-subtle bg-canvas">
              {(() => {
                const w = 300;
                const h = 92;
                const padL = 28;
                const padR = 8;
                const padT = 10;
                const padB = 18;
                const pw = w - padL - padR;
                const ph = h - padT - padB;
                const maxA = Math.max(
                  0.8,
                  ...fftData.flexSpec.map((p) => p.amp),
                  ...fftData.sloshSpec.map((p) => p.amp * 0.25)
                );
                const sx = (hz: number) => padL + (hz / Math.max(1, fftData.maxF)) * pw;
                const sy = (a: number) => padT + ph - Math.min(1, a / maxA) * ph;

                const flexPath = fftData.flexSpec
                  .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.freq).toFixed(1)},${sy(p.amp).toFixed(1)}`)
                  .join(' ');
                const sloshPath = fftData.sloshSpec
                  .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.freq).toFixed(1)},${sy(p.amp * 0.25).toFixed(1)}`)
                  .join(' ');

                const notchX = sx(Math.min(fftData.maxF, fftData.expectedFlexHz));
                return (
                  <>
                    <line x1={padL} y1={padT + ph} x2={w - padR} y2={padT + ph} stroke="var(--border-default)" />
                    <line x1={padL} y1={padT} x2={padL} y2={padT + ph} stroke="var(--border-default)" />
                    {/* Scheduled Notch Filter frequency marker */}
                    <line
                      x1={notchX}
                      y1={padT}
                      x2={notchX}
                      y2={padT + ph}
                      stroke={notchEnabled ? '#10b981' : '#f59e0b'}
                      strokeDasharray="3,2"
                      strokeWidth="1"
                    />
                    <text
                      x={Math.min(w - padR - 2, notchX + 3)}
                      y={padT + 8}
                      fontSize="7.5"
                      fill={notchEnabled ? '#10b981' : '#f59e0b'}
                      className="font-mono"
                    >
                      f₁ {fftData.expectedFlexHz.toFixed(1)}Hz
                    </text>
                    <path d={sloshPath} fill="none" stroke="#f59e0b" strokeWidth="1" strokeOpacity="0.65" />
                    <path d={flexPath} fill="none" stroke="#22d3ee" strokeWidth="1.45" />
                    <text x={padL - 3} y={padT + 6} textAnchor="end" fontSize="7.5" fill="var(--text-muted)" className="font-mono">
                      {maxA.toFixed(1)}
                    </text>
                    <text x={padL - 3} y={padT + ph} textAnchor="end" fontSize="7.5" fill="var(--text-muted)" className="font-mono">
                      0mm
                    </text>
                    {[0, 3, 6, 9, 12]
                      .filter((hz) => hz <= fftData.maxF)
                      .map((hz) => (
                        <text
                          key={hz}
                          x={sx(hz)}
                          y={h - 4}
                          textAnchor="middle"
                          fontSize="7.5"
                          fill="var(--text-muted)"
                          className="font-mono"
                        >
                          {hz}Hz
                        </text>
                      ))}
                  </>
                );
              })()}
            </svg>
            <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] tabular-nums text-text-muted">
              <span>
                Flex max {(outcome?.max_flex_deflection_mm ?? Math.abs(f?.truth.flex_mm ?? 0)).toFixed(1)} mm · Pic{' '}
                {fftData.peakFlexF.toFixed(1)} Hz
              </span>
              <span className="text-text-secondary">Cyan=Flex · Ambre=Slosh</span>
            </div>
          </>
        ) : (
          <div className="py-3 text-center text-[11px] text-text-muted">
            En attente de 24 trames pour l’analyse spectrale FFT...
          </div>
        )}
      </div>

      {/* 3. Aerothermal TPS, Supersonic Margin & Dual-Tank LOX/RP-1 */}
      <div className="rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-primary">
            <Flame size={12} className="text-status-warn" aria-hidden="true" />
            <span>Aérothermique, Stabilité &amp; Réservoirs</span>
          </div>
          {f?.truth.sonic_boom || outcome?.sonic_boom_occurred ? (
            <span className="rounded border border-accent/40 bg-accent-muted px-1.5 py-0.5 font-mono text-[9px] font-semibold text-accent">
              BANG SONIQUE
            </span>
          ) : (
            <span className="flex items-center gap-1 font-mono text-[9.5px] text-text-muted">
              <Activity size={10} />
              TRN {outcome?.trn_lock_pct !== undefined ? `${outcome.trn_lock_pct.toFixed(0)}%` : f?.fsw.trn_locked ? 'LOCK' : 'WAIT'}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[10.5px] tabular-nums">
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">T° Grid Fins</span>
            <span className={aeroStats.tFinC > 350 ? 'font-semibold text-status-warn' : 'text-text-primary'}>
              {aeroStats.tFinC.toFixed(0)}°C (max {aeroStats.peakFinC.toFixed(0)}°)
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">Flux / Charge</span>
            <span className="text-text-primary">
              {aeroStats.heatKw.toFixed(1)} kW · {aeroStats.heatLoad.toFixed(2)} MJ
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">Q·α Struct.</span>
            <span className="text-text-primary">{aeroStats.qAlphaKpaDeg.toFixed(0)} kPa·°</span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">Marge Stat.</span>
            <span className="text-text-primary">
              {aeroStats.staticMargin >= 0 ? '+' : ''}
              {aeroStats.staticMargin.toFixed(2)} m
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">LOX / RP-1</span>
            <span className="text-text-primary">
              {(aeroStats.loxKg / 1000).toFixed(2)}t / {(aeroStats.rp1Kg / 1000).toFixed(2)}t
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-text-muted">Effet SRP</span>
            <span className="text-accent">−{aeroStats.srpReliefPct.toFixed(0)}% Cd</span>
          </div>
        </div>
      </div>
    </div>
  );
};
