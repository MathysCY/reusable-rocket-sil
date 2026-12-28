import React, { useMemo } from 'react';
import { TelemetryFrame, VehicleMeta } from '../types';

interface PhaseSpaceAndLegsProps {
  frames: TelemetryFrame[];
  currentIdx: number;
  vehicle: VehicleMeta;
}

/**
 * SpaceX GNC Engineering Suite:
 * 1) Hoverslam Phase-Space Portrait (AGL vs -Vz) with 1-eng & 3-eng analytical braking envelopes
 * 2) 4-Leg Honeycomb Crush-Core & Stability Support Polygon Monitor
 * 3) Cumulative Delta-V Loss Budget + ECOS SOCP Solver / Grid-Fin / Slosh Diagnostics
 */
export const PhaseSpaceAndLegs: React.FC<PhaseSpaceAndLegsProps> = ({
  frames,
  currentIdx,
  vehicle,
}) => {
  const safeIdx = frames.length > 0 ? Math.max(0, Math.min(frames.length - 1, currentIdx)) : -1;
  const current = safeIdx >= 0 ? frames[safeIdx] : null;

  // 1) Hoverslam Phase-Space Geometry
  const phaseData = useMemo(() => {
    if (frames.length < 2) return null;
    const w = 324;
    const h = 152;
    const padL = 40;
    const padR = 12;
    const padT = 14;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const pts = frames.map((f) => ({
      vDown: Math.max(0, -f.truth.vel[2]),
      z: Math.max(0, f.truth.agl),
      powered: f.fsw.mode === 'POWERED_DESCENT' || f.fsw.mode === 'TERMINAL_GUIDANCE',
      th: f.truth.throttle,
    }));

    const maxV = Math.max(40, ...pts.map((p) => p.vDown)) * 1.1;
    const maxZ = Math.max(120, ...pts.map((p) => p.z)) * 1.08;

    const sx = (v: number) => padL + (v / maxV) * plotW;
    const sy = (z: number) => padT + plotH - (z / maxZ) * plotH;

    // Analytical braking parabolas z = v² / (2 * a_net)
    const g0 = 9.80665;
    const avgMass = vehicle.dry_mass_kg + vehicle.initial_propellant_kg * 0.45;
    const aNet1 = Math.max(4, vehicle.max_thrust_vac_n / avgMass - g0);
    const aNet3 = Math.max(12, (vehicle.max_thrust_vac_n * 3) / avgMass - g0);

    const buildParabola = (aNet: number) => {
      const segs: string[] = [];
      for (let i = 0; i <= 40; i++) {
        const v = (i / 40) * maxV;
        const z = (v * v) / (2 * aNet);
        if (z > maxZ) {
          const vCap = Math.sqrt(2 * aNet * maxZ);
          segs.push(`L${sx(vCap).toFixed(1)},${sy(maxZ).toFixed(1)}`);
          break;
        }
        segs.push(`${i === 0 ? 'M' : 'L'}${sx(v).toFixed(1)},${sy(z).toFixed(1)}`);
      }
      return segs.join(' ');
    };

    const step = Math.max(1, Math.floor(pts.length / 160));
    const fullPath: string[] = [];
    for (let i = 0; i < pts.length; i += step) {
      fullPath.push(`${i === 0 ? 'M' : 'L'}${sx(pts[i].vDown).toFixed(1)},${sy(pts[i].z).toFixed(1)}`);
    }
    fullPath.push(`L${sx(pts[pts.length - 1].vDown).toFixed(1)},${sy(pts[pts.length - 1].z).toFixed(1)}`);

    const ignIdx = pts.findIndex((p) => p.powered && p.th > 0.05);

    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      maxV,
      maxZ,
      sx,
      sy,
      pts,
      fullPath: fullPath.join(' '),
      env1: buildParabola(aNet1),
      env3: (vehicle.num_engines ?? 1) >= 3 ? buildParabola(aNet3) : null,
      ignPt: ignIdx >= 0 ? pts[ignIdx] : null,
    };
  }, [frames, vehicle.dry_mass_kg, vehicle.initial_propellant_kg, vehicle.max_thrust_vac_n, vehicle.num_engines]);

  if (!current || !phaseData) {
    return null;
  }

  const curPhase = phaseData.pts[safeIdx] ?? phaseData.pts[phaseData.pts.length - 1];

  // 2) 4-Leg Crush-Core & CG Stability Polygon
  const legForces = current.truth.leg_forces_kn ?? [0, 0, 0, 0];
  const legCrush = current.truth.leg_crush_pct ?? [0, 0, 0, 0];
  const maxCrushForceKn = (vehicle.leg_crush_force_n ?? 420000) / 1000;
  const legSpan = Math.max(2, vehicle.leg_span_radius_m);

  // Project CG onto deck plane relative to nozzle using body tilt
  const [qw, qx, qy, qz] = current.truth.quat;
  const bx = 2 * (qx * qz + qw * qy);
  const by = 2 * (qy * qz - qw * qx);
  const cgOffsetX = bx * current.truth.cg_z;
  const cgOffsetY = by * current.truth.cg_z;
  const normCgX = Math.max(-1.25, Math.min(1.25, cgOffsetX / legSpan));
  const normCgY = Math.max(-1.25, Math.min(1.25, cgOffsetY / legSpan));
  const tipRisk = Math.abs(normCgX) + Math.abs(normCgY) > 0.72;

  // 3) Cumulative Delta-V Loss Budget
  const dvIdeal = Math.max(0, current.truth.dv_ideal ?? 0);
  const dvGrav = Math.max(0, current.truth.dv_grav ?? 0);
  const dvDrag = Math.max(0, current.truth.dv_drag ?? 0);
  const dvSteer = Math.max(0, current.truth.dv_steer ?? 0);
  const dvBp = Math.max(0, current.truth.dv_bp ?? 0);
  const dvNet = Math.max(0, dvIdeal - dvGrav - dvSteer - dvBp);
  const dvDenom = Math.max(1, dvIdeal);

  const gf = current.truth.grid_fins_deg ?? [0, 0, 0, 0];
  const slosh = current.truth.slosh_m ?? [0, 0];

  return (
    <div className="space-y-2.5">
      {/* 1. Hoverslam Phase-Space Portrait (AGL vs -Vz) */}
      <div className="rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
          <span className="truncate font-medium text-text-secondary">Phase Hoverslam (AGL / −Vz)</span>
          <div className="flex shrink-0 items-center gap-1.5 font-mono text-[9px]">
            <span className="text-status-warn">━ Vol</span>
            <span className="text-status-danger">┄ 1-Eng</span>
            {phaseData.env3 && <span className="text-accent">┄ 3-Eng</span>}
          </div>
        </div>
        <svg viewBox={`0 0 ${phaseData.w} ${phaseData.h}`} className="w-full" role="img" aria-label="Portrait de phase Hoverslam">
          {[0, 0.33, 0.66, 1].map((f) => (
            <line
              key={`ph-h-${f}`}
              x1={phaseData.padL}
              y1={phaseData.padT + f * phaseData.plotH}
              x2={phaseData.w - phaseData.padR}
              y2={phaseData.padT + f * phaseData.plotH}
              stroke="var(--border-subtle)"
              strokeWidth="0.7"
            />
          ))}
          {[0, 0.33, 0.66, 1].map((f) => (
            <line
              key={`ph-v-${f}`}
              x1={phaseData.padL + f * phaseData.plotW}
              y1={phaseData.padT}
              x2={phaseData.padL + f * phaseData.plotW}
              y2={phaseData.padT + phaseData.plotH}
              stroke="var(--border-subtle)"
              strokeWidth="0.7"
            />
          ))}

          {/* Analytical max braking envelopes */}
          <path
            d={phaseData.env1}
            fill="none"
            stroke="var(--status-danger)"
            strokeOpacity={0.7}
            strokeWidth="1.15"
            strokeDasharray="4,3"
          />
          {phaseData.env3 && (
            <path
              d={phaseData.env3}
              fill="none"
              stroke="var(--accent)"
              strokeOpacity={0.75}
              strokeWidth="1.1"
              strokeDasharray="3,3"
            />
          )}

          {/* Flown trajectory */}
          <path d={phaseData.fullPath} fill="none" stroke="var(--status-warn)" strokeWidth="1.6" />

          {/* Ignition dot */}
          {phaseData.ignPt && (
            <g>
              <circle
                cx={phaseData.sx(phaseData.ignPt.vDown)}
                cy={phaseData.sy(phaseData.ignPt.z)}
                r="2.8"
                fill="var(--status-warn)"
              />
              <text
                x={phaseData.sx(phaseData.ignPt.vDown) + 4}
                y={phaseData.sy(phaseData.ignPt.z) - 3}
                fontSize="8"
                fill="var(--status-warn)"
                className="font-mono"
              >
                IGN
              </text>
            </g>
          )}

          {/* Live playhead dot */}
          <circle
            cx={phaseData.sx(curPhase.vDown)}
            cy={phaseData.sy(curPhase.z)}
            r="3.8"
            fill="var(--accent)"
            stroke="var(--text-primary)"
            strokeWidth="1"
          />

          <text x={phaseData.padL - 4} y={phaseData.padT + 4} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            {phaseData.maxZ.toFixed(0)}m
          </text>
          <text x={phaseData.padL - 4} y={phaseData.padT + phaseData.plotH} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            0m
          </text>
          <text x={phaseData.padL} y={phaseData.h - 5} textAnchor="start" fontSize="8" fill="var(--status-ok)" className="font-mono">
            0 m/s
          </text>
          <text x={phaseData.w - phaseData.padR} y={phaseData.h - 5} textAnchor="end" fontSize="8" fill="var(--text-muted)" className="font-mono">
            Descente {phaseData.maxV.toFixed(0)} m/s
          </text>
        </svg>
      </div>

      {/* 2. 4-Leg Crush-Core & CG Stability Polygon */}
      <div className="rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="font-medium text-text-secondary">4 Jambes Crush-Core &amp; Polygone CG</span>
          <span className="font-mono text-[10px] tabular-nums text-text-muted">
            {current.truth.legs_contact}/4 appuis · {(current.truth.legs * 100).toFixed(0)}% dépl.
          </span>
        </div>
        <div className="grid grid-cols-[92px_1fr] items-center gap-3">
          {/* Top-down stability polygon SVG */}
          <svg viewBox="-50 -50 100 100" className="h-[88px] w-[88px]" aria-label="Polygone de stabilité 4 jambes">
            <circle cx="0" cy="0" r="44" fill="var(--bg-canvas)" stroke="var(--border-default)" strokeWidth="1" />
            {/* 4-leg diamond support polygon (+X, -X, +Y, -Y) */}
            <polygon
              points="34,0 0,-34 -34,0 0,34"
              fill={tipRisk ? 'rgba(239,68,68,0.12)' : 'rgba(16,185,129,0.08)'}
              stroke={tipRisk ? 'var(--status-danger)' : 'var(--status-ok)'}
              strokeWidth="1.2"
              strokeDasharray="3,2"
            />
            <line x1="-38" y1="0" x2="38" y2="0" stroke="var(--border-subtle)" strokeWidth="0.7" />
            <line x1="0" y1="-38" x2="0" y2="38" stroke="var(--border-subtle)" strokeWidth="0.7" />
            {/* 4 leg pads colored by load */}
            {[
              { x: 34, y: 0, f: legForces[0] },
              { x: -34, y: 0, f: legForces[1] },
              { x: 0, y: -34, f: legForces[2] },
              { x: 0, y: 34, f: legForces[3] },
            ].map((p, i) => (
              <circle
                key={i}
                cx={p.x}
                cy={p.y}
                r={p.f > 5 ? 5.2 : 3.4}
                fill={p.f > maxCrushForceKn * 0.8 ? 'var(--status-warn)' : p.f > 5 ? 'var(--status-ok)' : 'var(--bg-active)'}
                stroke="var(--text-primary)"
                strokeWidth="0.8"
              />
            ))}
            {/* Projected CG dot */}
            <circle
              cx={normCgX * 34}
              cy={-normCgY * 34}
              r="4.2"
              fill={tipRisk ? 'var(--status-danger)' : 'var(--accent)'}
              stroke="var(--text-primary)"
              strokeWidth="1.1"
            />
          </svg>

          {/* Per-leg Force & Crush-Core bars */}
          <div className="space-y-1.5 font-mono text-[10px] tabular-nums">
            {(['+X', '-X', '+Y', '-Y'] as const).map((lbl, i) => {
              const fkN = legForces[i] ?? 0;
              const crush = legCrush[i] ?? 0;
              const fPct = Math.min(100, (fkN / Math.max(50, maxCrushForceKn)) * 100);
              return (
                <div key={lbl} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[9.5px]">
                    <span className="text-text-secondary">Jambe {lbl}</span>
                    <span className="text-text-primary">
                      {fkN.toFixed(0)} kN · <span className={crush > 40 ? 'text-status-warn' : 'text-text-muted'}>Crush {crush.toFixed(0)}%</span>
                    </span>
                  </div>
                  <div className="flex h-1.5 gap-1">
                    <div className="flex-1 overflow-hidden rounded-full bg-active">
                      <div className="h-full bg-accent" style={{ width: `${fPct}%` }} />
                    </div>
                    <div className="w-12 overflow-hidden rounded-full bg-active">
                      <div
                        className={crush > 65 ? 'h-full bg-status-danger' : 'h-full bg-status-warn'}
                        style={{ width: `${Math.min(100, crush)}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Budget Δv + Diagnostics Solveur ECOS / Grid Fins / Slosh */}
      <div className="space-y-2 rounded-lg border border-border-default bg-elevated p-2.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-text-secondary">Budget Δv Cumulé &amp; Solveur ECOS</span>
          <span className="font-mono text-[10.5px] font-semibold tabular-nums text-text-primary">
            Δv {dvIdeal.toFixed(1)} m/s
          </span>
        </div>

        {/* Stacked Delta-V bar */}
        <div className="flex h-2 overflow-hidden rounded-full bg-active">
          <div
            className="h-full bg-accent"
            style={{ width: `${(dvNet / dvDenom) * 100}%` }}
            title={`Δv utile : ${dvNet.toFixed(1)} m/s`}
          />
          <div
            className="h-full bg-status-warn"
            style={{ width: `${(dvGrav / dvDenom) * 100}%` }}
            title={`Pertes gravité : ${dvGrav.toFixed(1)} m/s`}
          />
          <div
            className="h-full bg-purple-400"
            style={{ width: `${(dvSteer / dvDenom) * 100}%` }}
            title={`Pertes braquage : ${dvSteer.toFixed(1)} m/s`}
          />
          <div
            className="h-full bg-status-danger"
            style={{ width: `${(dvBp / dvDenom) * 100}%` }}
            title={`Contre-pression : ${dvBp.toFixed(1)} m/s`}
          />
        </div>

        <div className="grid grid-cols-4 gap-1 font-mono text-[9.5px] tabular-nums text-text-muted">
          <div>
            <span className="text-status-warn">●</span> Grav {dvGrav.toFixed(0)}
          </div>
          <div>
            <span className="text-status-ok">●</span> Aéro {dvDrag.toFixed(0)}
          </div>
          <div>
            <span className="text-purple-400">●</span> Braq {dvSteer.toFixed(1)}
          </div>
          <div>
            <span className="text-status-danger">●</span> Atmo {dvBp.toFixed(1)}
          </div>
        </div>

        {/* ECOS + Grid Fins + Slosh + Deck Swell compact diagnostic grid */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-border-subtle pt-2 font-mono text-[10px] tabular-nums">
          <div className="flex justify-between">
            <span className="text-text-muted">ECOS iter / ms</span>
            <span className="text-text-primary">
              {current.fsw.ecos_iter ?? 0} · {current.fsw.solver_ms.toFixed(1)}ms
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-text-muted">Relax gap</span>
            <span className="text-text-primary">{(current.fsw.relax_gap ?? 0).toExponential(1)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-text-muted">Slosh (x,y)</span>
            <span className="text-text-primary">
              {(slosh[0] * 100).toFixed(1)} / {(slosh[1] * 100).toFixed(1)} cm
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-text-muted">Flux / q·α</span>
            <span className="text-text-primary">
              {(current.truth.heat_kw ?? 0).toFixed(1)} kW · {((current.truth.q_alpha ?? 0) / 1000).toFixed(1)}k
            </span>
          </div>
          <div className="col-span-2 flex justify-between">
            <span className="text-text-muted">Grid Fins [0..3]</span>
            <span className="text-text-primary">
              {gf.map((a) => `${a >= 0 ? '+' : ''}${a.toFixed(1)}°`).join('  ')}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
