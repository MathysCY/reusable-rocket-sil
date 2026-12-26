import React from 'react';
import { CheckCircle2, FileText, XCircle } from 'lucide-react';
import { FlightOutcome, VehicleMeta } from '../types';

interface QualificationCardProps {
  outcome: FlightOutcome | null;
  vehicle: VehicleMeta;
  guidance: string;
}

interface CriterionRow {
  name: string;
  spec: string;
  valueStr: string;
  ratio: number; // value / limit (<= 1 is pass)
  pass: boolean;
}

function downloadHtmlScorecard(outcome: FlightOutcome, vehicle: VehicleMeta, guidance: string, rows: CriterionRow[]) {
  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Rapport Qualification GNC — ${vehicle.name}</title>
<style>
  body { background:#090a0c; color:#ededef; font-family:Inter,system-ui,sans-serif; margin:32px auto; max-width:760px; padding:0 20px; }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { color:#9ca3af; font-size:13px; margin-bottom:20px; }
  .badge { display:inline-block; padding:4px 10px; border-radius:6px; font-weight:600; font-size:12px; font-family:monospace; }
  .pass { background:rgba(16,185,129,0.14); color:#10b981; border:1px solid rgba(16,185,129,0.35); }
  .fail { background:rgba(239,68,68,0.14); color:#ef4444; border:1px solid rgba(239,68,68,0.35); }
  table { width:100%; border-collapse:collapse; margin-top:18px; background:#111317; border:1px solid rgba(255,255,255,0.1); }
  th, td { padding:9px 12px; border-bottom:1px solid rgba(255,255,255,0.06); text-align:left; font-size:13px; }
  th { color:#9ca3af; font-weight:500; font-size:11px; text-transform:uppercase; }
  td.mono { font-family:ui-monospace,monospace; text-align:right; }
</style></head><body>
<h1>Bilan de Qualification GNC — ${vehicle.name}</h1>
<div class="sub">Guidage : ${guidance} · Durée : ${outcome.flight_duration_s.toFixed(2)} s · Touchdown : T+${outcome.touchdown_time_s.toFixed(2)} s</div>
<span class="badge ${outcome.success ? 'pass' : 'fail'}">${outcome.success ? 'QUALIFIÉ (PASS)' : 'ÉCHEC : ' + outcome.failure_reason}</span>
<table><thead><tr><th>Critère</th><th>Spécification</th><th style="text-align:right">Mesure</th><th style="text-align:right">Statut</th></tr></thead><tbody>
${rows.map((r) => `<tr><td>${r.name}</td><td style="color:#9ca3af">${r.spec}</td><td class="mono">${r.valueStr}</td><td class="mono" style="color:${r.pass ? '#10b981' : '#ef4444'}">${r.pass ? 'PASS' : 'FAIL'}</td></tr>`).join('')}
</tbody></table>
<p style="margin-top:18px;color:#9ca3af;font-size:12px;font-family:monospace;">
ESKF RMS Pos: ${outcome.eskf_rms_pos_err_m.toFixed(2)} m · Vel: ${outcome.eskf_rms_vel_err_m_s.toFixed(2)} m/s · Att: ${outcome.eskf_rms_att_err_deg.toFixed(2)}° · NEES moyen: ${outcome.mean_nees_pos.toFixed(2)} (réf 3.0)
</p></body></html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `qualification_${vehicle.name}_${Date.now()}.html`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const QualificationCard: React.FC<QualificationCardProps> = ({ outcome, vehicle, guidance }) => {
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
      valueStr: outcome.tipped_over ? 'BASCULÉ' : `${outcome.max_tilt_after_contact_deg.toFixed(1)}° max`,
      ratio: outcome.tipped_over ? 1.5 : outcome.max_tilt_after_contact_deg / 25.0,
      pass: !outcome.tipped_over,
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

  return (
    <div className="space-y-2.5">
      {/* Verdict Header */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border-default bg-elevated px-3 py-2.5">
        <div className="flex items-center gap-2">
          {outcome.success ? (
            <CheckCircle2 size={16} strokeWidth={1.75} className="text-status-ok" aria-hidden="true" />
          ) : (
            <XCircle size={16} strokeWidth={1.75} className="text-status-danger" aria-hidden="true" />
          )}
          <div>
            <div className="text-[12.5px] font-semibold text-text-primary">
              {outcome.success ? 'QUALIFIÉ (PASS)' : `ÉCHEC · ${outcome.failure_reason}`}
            </div>
            <div className="font-mono text-[10.5px] tabular-nums text-text-muted">
              {passCount}/{rows.length} critères · {outcome.propellant_used_kg.toFixed(0)} kg consommés
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => downloadHtmlScorecard(outcome, vehicle, guidance, rows)}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-surface px-2.5 text-[11px] font-medium text-text-primary hover:bg-hover"
        >
          <FileText size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>HTML</span>
        </button>
      </div>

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

      {/* Navigation ESKF Summary */}
      <div className="grid grid-cols-3 divide-x divide-border-subtle rounded-lg border border-border-default bg-elevated text-center font-mono tabular-nums">
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">ESKF Pos</div>
          <div className="text-[12px] font-semibold text-text-primary">{outcome.eskf_rms_pos_err_m.toFixed(2)} m</div>
        </div>
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">ESKF Att</div>
          <div className="text-[12px] font-semibold text-text-primary">{outcome.eskf_rms_att_err_deg.toFixed(2)}°</div>
        </div>
        <div className="py-1.5">
          <div className="font-sans text-[9.5px] text-text-muted">NEES (3.0)</div>
          <div className="text-[12px] font-semibold text-accent">{outcome.mean_nees_pos.toFixed(2)}</div>
        </div>
      </div>
    </div>
  );
};
