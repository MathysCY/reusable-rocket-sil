import React from 'react';
import { CheckCircle2, FileText, ShieldAlert, XCircle } from 'lucide-react';
import { FlightOutcome, TelemetryFrame, VehicleMeta } from '../types';
import { exportEngineeringReportHtml } from '../utils/mediaExport';

interface QualificationCardProps {
  outcome: FlightOutcome | null;
  frames: TelemetryFrame[];
  vehicle: VehicleMeta;
  guidance: string;
  missionName: string;
  onCaptureHeroPng?: () => string | null;
}

interface CriterionRow {
  name: string;
  spec: string;
  valueStr: string;
  ratio: number;
  pass: boolean;
}

export const QualificationCard: React.FC<QualificationCardProps> = ({
  outcome,
  frames,
  vehicle,
  guidance,
  missionName,
  onCaptureHeroPng,
}) => {
  if (!outcome) {
    return (
      <div className="rounded-lg border border-border-default bg-elevated p-5 text-center text-[12px] text-text-muted">
        Terminez un vol SIL ou chargez un replay pour consulter la matrice de qualification GNC.
      </div>
    );
  }

  const rows: CriterionRow[] = [
    {
      name: 'Précision Pad',
      spec: '≤ 5.00 m',
      valueStr: `${outcome.pos_error_m.toFixed(2)} m`,
      ratio: outcome.pos_error_m / 5.0,
      pass: outcome.pos_error_m <= 5.0,
    },
    {
      name: 'Vitesse verticale Vz',
      spec: '≤ 2.50 m/s',
      valueStr: `${outcome.vz_touchdown_m_s.toFixed(2)} m/s`,
      ratio: outcome.vz_touchdown_m_s / 2.5,
      pass: outcome.vz_touchdown_m_s <= 2.5,
    },
    {
      name: 'Vitesse latérale Vxy',
      spec: '≤ 1.50 m/s',
      valueStr: `${outcome.vxy_touchdown_m_s.toFixed(2)} m/s`,
      ratio: outcome.vxy_touchdown_m_s / 1.5,
      pass: outcome.vxy_touchdown_m_s <= 1.5,
    },
    {
      name: 'Inclinaison toucher',
      spec: '≤ 6.00°',
      valueStr: `${outcome.tilt_touchdown_deg.toFixed(2)}°`,
      ratio: outcome.tilt_touchdown_deg / 6.0,
      pass: outcome.tilt_touchdown_deg <= 6.0,
    },
    {
      name: 'Taux angulaire ω',
      spec: '≤ 8.00°/s',
      valueStr: `${outcome.omega_touchdown_deg_s.toFixed(2)}°/s`,
      ratio: outcome.omega_touchdown_deg_s / 8.0,
      pass: outcome.omega_touchdown_deg_s <= 8.0,
    },
    {
      name: 'Charge structurale',
      spec: '≤ 6.50 g',
      valueStr: `${outcome.max_g_load.toFixed(2)} g`,
      ratio: outcome.max_g_load / 6.5,
      pass: outcome.max_g_load <= 6.5,
    },
    {
      name: 'Stabilité post-contact',
      spec: 'Non basculé',
      valueStr: outcome.tipped_over
        ? 'BASCULÉ'
        : outcome.body_struck_ground
          ? 'IMPACT TUYÈRE'
          : `${outcome.max_tilt_after_contact_deg.toFixed(1)}° max`,
      ratio: outcome.tipped_over || outcome.body_struck_ground ? 1.5 : outcome.max_tilt_after_contact_deg / 25.0,
      pass: !outcome.tipped_over && !outcome.body_struck_ground,
    },
    {
      name: 'Réserve ergols',
      spec: '> 1.0 kg',
      valueStr: `${outcome.propellant_remaining_kg.toFixed(0)} kg`,
      ratio: outcome.propellant_remaining_kg > 1 ? 0.35 : 1.5,
      pass: outcome.propellant_remaining_kg > 1.0,
    },
  ];

  const passCount = rows.filter((r) => r.pass).length;
  const reasons = outcome.failure_reasons && outcome.failure_reasons.length > 0
    ? outcome.failure_reasons
    : outcome.failure_reason && !outcome.success
      ? [outcome.failure_reason]
      : [];

  return (
    <div className="space-y-2.5">
      {/* Verdict Header */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border-default bg-elevated px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {outcome.success ? (
            <CheckCircle2 size={16} strokeWidth={1.75} className="shrink-0 text-status-ok" aria-hidden="true" />
          ) : (
            <XCircle size={16} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-text-primary">
              {outcome.success ? 'QUALIFIÉ (PASS)' : `ÉCHEC · ${outcome.failure_reason}`}
            </div>
            <div className="font-mono text-[10.5px] tabular-nums text-text-muted">
              {passCount}/{rows.length} critères · {outcome.propellant_used_kg.toFixed(0)} kg brûlés
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={frames.length === 0}
          onClick={() =>
            exportEngineeringReportHtml(
              frames,
              vehicle,
              outcome,
              guidance,
              missionName,
              onCaptureHeroPng ? onCaptureHeroPng() : null
            )
          }
          title="Télécharger le dossier débriefing imprimable HTML/PDF (capture 3D HD + courbes SVG + budget Δv)"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-surface px-2.5 text-[11px] font-medium text-text-primary hover:bg-hover disabled:opacity-45"
        >
          <FileText size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>Rapport PDF</span>
        </button>
      </div>

      {/* Multi-reason failure & safety badges */}
      {(reasons.length > 0 || outcome.offshore_divert_triggered || outcome.off_deck_splashdown) && (
        <div className="flex flex-wrap gap-1.5 rounded-lg border border-status-danger/30 bg-status-danger/8 px-2.5 py-2">
          {outcome.offshore_divert_triggered && (
            <span className="inline-flex items-center gap-1 rounded border border-status-warn/40 bg-status-warn/15 px-1.5 py-0.5 font-mono text-[9.5px] text-status-warn">
              <ShieldAlert size={10} /> PAD-SAVE OFFSHORE
            </span>
          )}
          {outcome.off_deck_splashdown && (
            <span className="inline-flex items-center rounded border border-status-danger/40 bg-status-danger/15 px-1.5 py-0.5 font-mono text-[9.5px] text-status-danger">
              HORS PONT ASDS
            </span>
          )}
          {reasons.map((r) => (
            <span
              key={r}
              className="inline-flex items-center rounded border border-status-danger/35 bg-canvas/70 px-1.5 py-0.5 font-mono text-[9.5px] text-status-danger"
            >
              {r}
            </span>
          ))}
        </div>
      )}

      {/* Criteria Matrix */}
      <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-default bg-elevated">
        {rows.map((r) => (
          <div key={r.name} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11.5px]">
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-text-secondary">{r.name}</span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-text-primary">{r.valueStr}</span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-active">
                  <div
                    className={r.pass ? 'h-full bg-status-ok' : 'h-full bg-status-danger'}
                    style={{ width: `${Math.min(100, Math.max(4, r.ratio * 100))}%` }}
                  />
                </div>
                <span className="w-[74px] shrink-0 whitespace-nowrap text-right font-mono text-[9.5px] text-text-muted">
                  {r.spec}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Navigation ESKF & Structural Peak Summary */}
      <div className="grid grid-cols-3 divide-x divide-border-subtle rounded-lg border border-border-default bg-elevated text-center font-mono tabular-nums">
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">ESKF Pos</div>
          <div className="text-[11.5px] font-semibold text-text-primary">{outcome.eskf_rms_pos_err_m.toFixed(2)} m</div>
        </div>
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">Pic Jambe</div>
          <div className="text-[11.5px] font-semibold text-text-primary">
            {((outcome.peak_leg_force_n ?? 0) / 1000).toFixed(0)} kN
          </div>
        </div>
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">Crush-Core</div>
          <div className="text-[11.5px] font-semibold text-accent">
            {(outcome.max_leg_crush_pct ?? 0).toFixed(1)}%
          </div>
        </div>
      </div>
    </div>
  );
};
