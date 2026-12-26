import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TelemetryFrame, UnitSystem, Vec3Tuple, VehicleMeta, VisibleModules } from '../types';

interface FlightInstrumentsProps {
  frame: TelemetryFrame | null;
  vehicle: VehicleMeta;
  targetPad: Vec3Tuple;
  units: UnitSystem;
  visible: VisibleModules;
}

function computeBodyTiltAngles(quat: [number, number, number, number]) {
  const [w, x, y, z] = quat;
  const zx = 2 * (x * z + w * y);
  const zy = 2 * (y * z - w * x);
  const zz = 1 - 2 * (x * x + y * y);
  const pitchDeg = Math.atan2(zx, Math.max(0.01, zz)) * (180 / Math.PI);
  const rollDeg = Math.atan2(zy, Math.max(0.01, zz)) * (180 / Math.PI);
  return { pitchDeg, rollDeg };
}

/**
 * Clean avionic flight instrument column (ZERO card soup):
 * - Unified 3-column primary readout bar separated by 1px hairlines
 * - Optional ADI + TVC Scope
 * - Propellant + Tsiolkovsky Δv gauge
 * - Dense tabular key-value telemetry ledger with collapsible aerospace sections
 */
export const FlightInstruments: React.FC<FlightInstrumentsProps> = ({
  frame,
  vehicle,
  targetPad,
  units,
  visible,
}) => {
  const [openSec, setOpenSec] = useState<'prop' | 'aero' | 'eskf' | 'all'>('all');

  const g0 = 9.80665;
  const isFlight = units === 'flight';

  const fmtVel = (vMs: number) =>
    isFlight ? `${(vMs * 3.6).toFixed(0)} km/h` : `${vMs.toFixed(2)} m/s`;
  const fmtMass = (kg: number) =>
    isFlight ? `${(kg / 1000).toFixed(2)} t` : `${kg.toFixed(0)} kg`;

  const padDist = frame
    ? Math.hypot(frame.truth.nozzle_pos[0] - targetPad[0], frame.truth.nozzle_pos[1] - targetPad[1])
    : 0;
  const vxy = frame ? Math.hypot(frame.truth.vel[0], frame.truth.vel[1]) : 0;
  const windMag = frame ? Math.hypot(frame.truth.wind[0], frame.truth.wind[1]) : 0;
  const eskfPosErr = frame
    ? Math.hypot(
        frame.truth.pos[0] - frame.fsw.pos[0],
        frame.truth.pos[1] - frame.fsw.pos[1],
        frame.truth.pos[2] - frame.fsw.pos[2]
      )
    : 0;

  // Derived propulsion & aerospace physics
  const massKg = frame ? frame.truth.mass : vehicle.dry_mass_kg + vehicle.initial_propellant_kg;
  const propKg = frame ? frame.truth.prop : vehicle.initial_propellant_kg;
  const propPct = Math.max(0, Math.min(100, (propKg / Math.max(1, vehicle.initial_propellant_kg)) * 100));
  const ispVac = vehicle.isp_vac_s || 311;
  const ispEff = vehicle.isp_sl_s ? (vehicle.isp_sl_s + ispVac) * 0.5 : 292;
  const deltaVRem = ispEff * g0 * Math.log(Math.max(1.0, massKg / Math.max(1, vehicle.dry_mass_kg)));
  const thrustKn = frame ? frame.truth.thrust_n / 1000 : 0;
  const twr = frame ? frame.truth.thrust_n / Math.max(1, massKg * g0) : 0;
  const mdot = frame && frame.truth.throttle > 0.01 ? (frame.truth.throttle * vehicle.max_thrust_vac_n) / (ispVac * g0) : 0;
  const omegaMag = frame
    ? Math.hypot(frame.truth.omega[0], frame.truth.omega[1], frame.truth.omega[2]) * (180 / Math.PI)
    : 0;
  const contactKn = frame ? (frame.truth.f_contact_n || 0) / 1000 : 0;
  const baNorm = frame?.fsw.ba_est
    ? Math.hypot(frame.fsw.ba_est[0], frame.fsw.ba_est[1], frame.fsw.ba_est[2])
    : 0;
  const bgNorm = frame?.fsw.bg_est_deg_s
    ? Math.hypot(frame.fsw.bg_est_deg_s[0], frame.fsw.bg_est_deg_s[1], frame.fsw.bg_est_deg_s[2])
    : 0;

  const angles = frame ? computeBodyTiltAngles(frame.truth.quat) : { pitchDeg: 0, rollDeg: 0 };
  const pitchShift = Math.max(-24, Math.min(24, angles.pitchDeg * 0.9));
  const rollRot = Math.max(-45, Math.min(45, angles.rollDeg));

  const showBothScopes = visible.adi && visible.tvcScope;

  const Row: React.FC<{ label: string; value: string; accent?: boolean }> = ({ label, value, accent }) => (
    <div className="flex h-6 items-center justify-between gap-2 px-2.5 text-[11.5px]">
      <span className="truncate text-text-muted">{label}</span>
      <span
        className={`shrink-0 font-mono tabular-nums ${
          accent ? 'font-medium text-accent' : 'text-text-primary'
        }`}
      >
        {value}
      </span>
    </div>
  );

  const toggleSec = (s: 'prop' | 'aero' | 'eskf') =>
    setOpenSec((cur) => (cur === 'all' ? s : cur === s ? 'all' : s));

  return (
    <div className="space-y-2.5">
      {/* 1. Primary Avionics Readout Strip (3-column hairline block — zero mini-card soup) */}
      <div className="grid grid-cols-3 divide-x divide-border-subtle overflow-hidden rounded-lg border border-border-default bg-elevated">
        <div className="px-2 py-2">
          <div className="text-[9.5px] font-medium uppercase tracking-wider text-text-muted">AGL</div>
          <div className="mt-0.5 truncate font-mono text-[14px] font-semibold tabular-nums text-text-primary">
            {frame ? `${frame.truth.agl.toFixed(1)}m` : '—'}
          </div>
        </div>
        <div className="px-2 py-2">
          <div className="text-[9.5px] font-medium uppercase tracking-wider text-text-muted">Vz</div>
          <div className="mt-0.5 truncate font-mono text-[13.5px] font-semibold tabular-nums text-text-primary">
            {frame ? (isFlight ? `${(frame.truth.vel[2] * 3.6).toFixed(0)}` : `${frame.truth.vel[2].toFixed(1)}`) : '—'}
            <span className="ml-0.5 text-[9px] font-normal text-text-muted">{isFlight ? 'k/h' : 'm/s'}</span>
          </div>
        </div>
        <div className="px-2 py-2">
          <div className="text-[9.5px] font-medium uppercase tracking-wider text-text-muted">Pad</div>
          <div className="mt-0.5 truncate font-mono text-[14px] font-semibold tabular-nums text-accent">
            {frame ? `${padDist.toFixed(2)}m` : '—'}
          </div>
        </div>
      </div>

      {/* 2. ADI Horizon & TVC Gimbal Scope (individually toggleable in Settings) */}
      {(visible.adi || visible.tvcScope) && (
        <div className={`grid gap-2 ${showBothScopes ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {visible.adi && (
            <div className="rounded-lg border border-border-default bg-elevated p-2">
              <div className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-text-muted">
                <span>ADI Horizon</span>
                <span className="font-mono tabular-nums text-text-secondary">
                  {frame ? `${frame.truth.tilt_deg.toFixed(1)}°` : '0.0°'}
                </span>
              </div>
              <div className="flex justify-center">
                <svg viewBox="-40 -40 80 80" className="h-[78px] w-[78px]" aria-label="Horizon artificiel">
                  <defs>
                    <clipPath id="adi-clip-v3">
                      <circle cx="0" cy="0" r="35" />
                    </clipPath>
                  </defs>
                  <circle cx="0" cy="0" r="36" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="1" />
                  <g clipPath="url(#adi-clip-v3)">
                    <g transform={`rotate(${-rollRot.toFixed(1)}) translate(0, ${pitchShift.toFixed(1)})`}>
                      <rect x="-50" y="-60" width="100" height="60" fill="var(--bg-surface)" />
                      <rect x="-50" y="0" width="100" height="60" fill="var(--bg-active)" />
                      <line x1="-50" y1="0" x2="50" y2="0" stroke="var(--accent)" strokeWidth="1.2" />
                      {[-18, -9, 9, 18].map((py) => (
                        <line
                          key={py}
                          x1={Math.abs(py) === 18 ? -12 : -7}
                          y1={py}
                          x2={Math.abs(py) === 18 ? 12 : 7}
                          y2={py}
                          stroke="var(--text-muted)"
                          strokeWidth="0.7"
                        />
                      ))}
                    </g>
                  </g>
                  <path
                    d="M -14 0 L -5 0 L 0 4 L 5 0 L 14 0"
                    fill="none"
                    stroke="var(--text-primary)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                  <circle cx="0" cy="0" r="1.4" fill="var(--accent)" />
                </svg>
              </div>
              <div className="mt-0.5 flex justify-between font-mono text-[9.5px] tabular-nums text-text-muted">
                <span>P {angles.pitchDeg.toFixed(1)}°</span>
                <span>R {angles.rollDeg.toFixed(1)}°</span>
              </div>
            </div>
          )}

          {visible.tvcScope && (
            <div className="rounded-lg border border-border-default bg-elevated p-2">
              <div className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-text-muted">
                <span>Cardan TVC</span>
                <span className="font-mono tabular-nums text-text-secondary">±10°</span>
              </div>
              <div className="flex justify-center">
                <svg viewBox="-12 -12 24 24" className="h-[78px] w-[78px]" aria-label="Angle cardan TVC">
                  <circle cx="0" cy="0" r="10.5" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="0.45" />
                  <circle
                    cx="0"
                    cy="0"
                    r="5.25"
                    fill="none"
                    stroke="var(--border-subtle)"
                    strokeWidth="0.35"
                    strokeDasharray="1,1"
                  />
                  <line x1="-10.5" y1="0" x2="10.5" y2="0" stroke="var(--border-default)" strokeWidth="0.35" />
                  <line x1="0" y1="-10.5" x2="0" y2="10.5" stroke="var(--border-default)" strokeWidth="0.35" />
                  <circle
                    cx={Math.max(-10, Math.min(10, frame ? frame.cmd.gimbal_y_deg : 0))}
                    cy={Math.max(-10, Math.min(10, frame ? -frame.cmd.gimbal_z_deg : 0))}
                    r="1.5"
                    fill="none"
                    stroke="var(--text-muted)"
                    strokeWidth="0.45"
                  />
                  <circle
                    cx={Math.max(-10, Math.min(10, frame ? frame.truth.gimbal_y_deg : 0))}
                    cy={Math.max(-10, Math.min(10, frame ? -frame.truth.gimbal_z_deg : 0))}
                    r="1.15"
                    fill="var(--accent)"
                  />
                </svg>
              </div>
              <div className="mt-0.5 flex justify-between font-mono text-[9.5px] tabular-nums text-text-muted">
                <span>δy {frame ? frame.truth.gimbal_y_deg.toFixed(1) : '0.0'}°</span>
                <span>δz {frame ? frame.truth.gimbal_z_deg.toFixed(1) : '0.0'}°</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. Propellant & Tsiolkovsky Δv Remaining Gauge */}
      {visible.propellantBar && (
        <div className="rounded-lg border border-border-default bg-elevated px-2.5 py-2">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="text-text-secondary">Ergols &amp; Δv restant</span>
            <span className="font-mono tabular-nums text-text-primary">
              {fmtMass(propKg)} <span className="text-text-muted">({propPct.toFixed(0)}%)</span>
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-active">
            <div
              className={`h-full transition-all duration-100 ${
                propPct < 8 ? 'bg-status-danger' : propPct < 20 ? 'bg-status-warn' : 'bg-accent'
              }`}
              style={{ width: `${propPct}%` }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-text-muted">
            <span>Δv {deltaVRem.toFixed(0)} m/s</span>
            <span>Masse {fmtMass(massKg)}</span>
          </div>
        </div>
      )}

      {/* 4. Dense Avionic Key-Value Telemetry Ledger (Zero Card Soup) */}
      {visible.secondaryTelemetry && (
        <div className="overflow-hidden rounded-lg border border-border-default bg-elevated">
          {/* Sensor Link Status Strip */}
          <div className="flex items-center justify-between border-b border-border-default bg-surface px-2.5 py-1.5 font-mono text-[10px]">
            <span className="text-text-muted">{frame ? frame.fsw.mode.replace('_', ' ') : 'STANDBY'}</span>
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1 text-text-secondary">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    frame?.fsw.gnss_ok ? 'bg-status-ok' : 'bg-status-danger'
                  }`}
                />
                GNSS
              </span>
              <span className="flex items-center gap-1 text-text-secondary">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    frame && frame.truth.agl <= 600 && frame.fsw.radar_valid !== false
                      ? 'bg-status-ok'
                      : 'bg-text-muted'
                  }`}
                />
                RADAR
              </span>
              <span className="flex items-center gap-1 text-text-secondary">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    frame?.fsw.lcvx_ok ? 'bg-accent' : 'bg-text-muted'
                  }`}
                />
                LCVX
              </span>
            </div>
          </div>

          {/* Section: Propulsion */}
          <button
            type="button"
            onClick={() => toggleSec('prop')}
            className="flex h-6 w-full items-center justify-between border-b border-border-subtle bg-canvas/40 px-2 text-[10px] font-medium uppercase tracking-wider text-text-muted hover:text-text-secondary"
          >
            <span>Propulsion &amp; Inertie</span>
            {openSec === 'all' || openSec === 'prop' ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </button>
          {(openSec === 'all' || openSec === 'prop') && (
            <div className="divide-y divide-border-subtle">
              <Row label="Poussée / Régime" value={frame ? `${thrustKn.toFixed(0)} kN · ${(frame.truth.throttle * 100).toFixed(0)}%` : '—'} />
              <Row label="TWR / Débit ṁ" value={frame ? `${twr.toFixed(2)} · ${mdot.toFixed(0)} kg/s` : '—'} />
              <Row label="CG depuis tuyère" value={frame ? `${frame.truth.cg_z.toFixed(2)} m` : '—'} />
            </div>
          )}

          {/* Section: Aero & Dynamics */}
          <button
            type="button"
            onClick={() => toggleSec('aero')}
            className="flex h-6 w-full items-center justify-between border-y border-border-subtle bg-canvas/40 px-2 text-[10px] font-medium uppercase tracking-wider text-text-muted hover:text-text-secondary"
          >
            <span>Dynamique &amp; Aéro</span>
            {openSec === 'all' || openSec === 'aero' ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </button>
          {(openSec === 'all' || openSec === 'aero') && (
            <div className="divide-y divide-border-subtle">
              <Row label="Vitesse Vxy / ω" value={frame ? `${fmtVel(vxy)} · ${omegaMag.toFixed(1)}°/s` : '—'} />
              <Row label="Mach / AoA" value={frame ? `M ${frame.truth.mach.toFixed(2)} · ${frame.truth.aoa_deg.toFixed(1)}°` : '—'} />
              <Row label="Max-Q / Vent" value={frame ? `${(frame.truth.q_pa / 1000).toFixed(2)} kPa · ${windMag.toFixed(1)} m/s` : '—'} />
              <Row label="Charge G / Contact" value={frame ? `${frame.truth.g_load.toFixed(2)}g · ${contactKn.toFixed(0)} kN` : '—'} />
            </div>
          )}

          {/* Section: ESKF Navigation */}
          <button
            type="button"
            onClick={() => toggleSec('eskf')}
            className="flex h-6 w-full items-center justify-between border-y border-border-subtle bg-canvas/40 px-2 text-[10px] font-medium uppercase tracking-wider text-text-muted hover:text-text-secondary"
          >
            <span>Navigation ESKF-15</span>
            {openSec === 'all' || openSec === 'eskf' ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </button>
          {(openSec === 'all' || openSec === 'eskf') && (
            <div className="divide-y divide-border-subtle">
              <Row label="Erreur |e_pos|" value={frame ? `${eskfPosErr.toFixed(2)} m` : '—'} accent />
              <Row
                label="NIS GNSS / Radar"
                value={frame ? `${frame.fsw.nis_gnss.toFixed(2)} · ${frame.fsw.nis_radar.toFixed(2)}` : '—'}
              />
              <Row
                label="Biais |ba| / |bg|"
                value={frame ? `${baNorm.toFixed(3)} m/s² · ${bgNorm.toFixed(3)}°/s` : '—'}
              />
              <Row
                label="Solveur / t_go"
                value={frame ? `${frame.fsw.solver_ms.toFixed(1)} ms · ${frame.fsw.t_go.toFixed(1)} s` : '—'}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
