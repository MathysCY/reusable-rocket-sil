#!/usr/bin/env node
/**
 * Standalone Monte-Carlo Qualification Report Generator (HTML + SVG)
 * Zero external dependencies — reads JSON output from `rocket_cli mc --out ...`
 */
import fs from 'node:fs';
import path from 'node:path';

const inPath = process.argv[2];
const outPath = process.argv[3] || (inPath ? inPath.replace(/\.json$/i, '.html') : 'mc_report.html');

if (!inPath || !fs.existsSync(inPath)) {
  console.error('Usage: node tools/generate_mc_report.mjs <mc_report.json> [out.html]');
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(inPath, 'utf-8'));
const s = data.summary;
const runs = data.runs || [];
const sens = data.sensitivity || [];

// Compute bullseye plot scale
const maxR = Math.max(8, Math.ceil(Math.max(s.max_pos_error_m, s.cep95_m * 1.4) * 1.15));
const svgSize = 420;
const cx = svgSize / 2;
const cy = svgSize / 2;
const scale = (svgSize * 0.43) / maxR;

function toSvgX(x) { return cx + x * scale; }
function toSvgY(y) { return cy - y * scale; }

const rings = [2, 5, 10, 20, 50].filter((r) => r <= maxR);
const ringSvg = rings.map((r) => `
  <circle cx="${cx}" cy="${cy}" r="${(r * scale).toFixed(1)}" fill="none" stroke="${r === 5 ? '#38bdf8' : '#334155'}" stroke-width="${r === 5 ? 1.8 : 1}" stroke-dasharray="${r === 5 ? '5,4' : '2,3'}" />
  <text x="${(cx + r * scale + 3).toFixed(1)}" y="${cy - 4}" fill="${r === 5 ? '#38bdf8' : '#94a3b8'}" font-size="10">${r}m</text>
`).join('');

const dotsSvg = runs.map((r) => {
  const [x, y] = r.outcome.landing_xy_m;
  const col = r.outcome.success ? '#22c55e' : '#ef4444';
  return `<circle cx="${toSvgX(x).toFixed(1)}" cy="${toSvgY(y).toFixed(1)}" r="3.4" fill="${col}" fill-opacity="0.82" stroke="#0f172a" stroke-width="0.6"><title>Run #${r.run_id} | err=${r.outcome.pos_error_m.toFixed(2)}m | vz=${r.outcome.vz_touchdown_m_s.toFixed(2)}m/s | tilt=${r.outcome.tilt_touchdown_deg.toFixed(2)}deg | ${r.outcome.success ? 'PASS' : r.outcome.failure_reason}</title></circle>`;
}).join('\n');

const [mx, my] = s.mean_landing_xy_m;
const ellRot = -s.ellipse_angle_deg;
const e1a = s.ellipse_1sigma_a_m * scale;
const e1b = s.ellipse_1sigma_b_m * scale;
const e3a = 3 * e1a;
const e3b = 3 * e1b;

// Histogram helper
function renderHistogram(values, title, unit, color, limitVal) {
  const bins = 16;
  const minV = 0;
  const maxV = Math.max(limitVal * 1.15, ...values) * 1.05 || 1;
  const counts = new Array(bins).fill(0);
  for (const v of values) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(((v - minV) / (maxV - minV)) * bins)));
    counts[idx]++;
  }
  const maxC = Math.max(1, ...counts);
  const w = 360, h = 150, padL = 32, padB = 26, padT = 16, padR = 12;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const bw = plotW / bins;
  const bars = counts.map((c, i) => {
    const bh = (c / maxC) * plotH;
    const x = padL + i * bw + 1;
    const y = padT + plotH - bh;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}" rx="2" opacity="0.85" />`;
  }).join('');
  const limX = padL + (limitVal / maxV) * plotW;
  return `
    <div class="card">
      <h3>${title}</h3>
      <svg viewBox="0 0 ${w} ${h}" width="100%">
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#475569" />
        ${bars}
        ${limitVal > 0 && limX <= w - padR ? `<line x1="${limX.toFixed(1)}" y1="${padT}" x2="${limX.toFixed(1)}" y2="${padT + plotH}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="4,3"/><text x="${(limX + 3).toFixed(1)}" y="${padT + 10}" fill="#f59e0b" font-size="9">Limit ${limitVal}${unit}</text>` : ''}
        <text x="${padL}" y="${h - 6}" fill="#94a3b8" font-size="10">0</text>
        <text x="${w - padR - 36}" y="${h - 6}" fill="#94a3b8" font-size="10">${maxV.toFixed(1)} ${unit}</text>
      </svg>
    </div>
  `;
}

const sensRows = sens.map((item) => {
  const rho = item.spearman_pos_error;
  const pct = Math.min(100, Math.abs(rho) * 100);
  const col = rho >= 0 ? '#38bdf8' : '#a78bfa';
  return `
    <tr>
      <td><code>${item.parameter}</code></td>
      <td style="width:45%"><div class="bar-bg"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${col}"></div></div></td>
      <td class="num">${rho >= 0 ? '+' : ''}${rho.toFixed(3)}</td>
      <td class="num">${item.spearman_prop_used >= 0 ? '+' : ''}${item.spearman_prop_used.toFixed(3)}</td>
    </tr>
  `;
}).join('');

const failureCounts = {};
for (const r of runs) {
  if (!r.outcome.success) {
    failureCounts[r.outcome.failure_reason] = (failureCounts[r.outcome.failure_reason] || 0) + 1;
  }
}
const failSummary = Object.keys(failureCounts).length === 0
  ? '<span class="badge pass">0 Failures — 100% Qualified</span>'
  : Object.entries(failureCounts).map(([k, v]) => `<span class="badge fail">${k}: ${v}</span>`).join(' ');

const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Rapport Monte-Carlo GNC — ${data.vehicle.name} (${data.guidance})</title>
<style>
  body { font-family: Inter, system-ui, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 28px; }
  .wrap { max-width: 1200px; margin: 0 auto; }
  h1 { margin: 0 0 6px; font-size: 24px; color: #f8fafc; }
  .sub { color: #94a3b8; font-size: 13px; margin-bottom: 20px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .kpi { background: #111827; border: 1px solid #1e293b; border-radius: 10px; padding: 14px; }
  .kpi .lbl { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #94a3b8; }
  .kpi .val { font-size: 22px; font-weight: 700; margin-top: 4px; color: #f8fafc; }
  .kpi .subv { font-size: 11px; color: #64748b; margin-top: 2px; }
  .grid2 { display: grid; grid-template-columns: 440px 1fr; gap: 18px; margin-bottom: 18px; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 18px; }
  .card { background: #111827; border: 1px solid #1e293b; border-radius: 12px; padding: 16px; }
  .card h3 { margin: 0 0 10px; font-size: 14px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { padding: 7px 8px; border-bottom: 1px solid #1e293b; text-align: left; }
  th { color: #94a3b8; font-weight: 600; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .bar-bg { background: #1e293b; height: 8px; border-radius: 4px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 4px; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; margin-right: 6px; }
  .badge.pass { background: #14532d; color: #86efac; }
  .badge.fail { background: #7f1d1d; color: #fca5a5; }
</style>
</head>
<body>
<div class="wrap">
  <h1>Campagne de Qualification Monte-Carlo 6-DoF — ${data.vehicle.name}</h1>
  <div class="sub">Guidage : <strong>${data.guidance}</strong> &middot; ${s.total_runs} vols SIL 6-DoF en ${s.wall_time_s.toFixed(2)} s &middot; ${failSummary}</div>

  <div class="kpis">
    <div class="kpi"><div class="lbl">Taux de Succès</div><div class="val" style="color:${s.success_rate_pct >= 95 ? '#22c55e' : '#f59e0b'}">${s.success_rate_pct.toFixed(1)}%</div><div class="subv">${s.successes} / ${s.total_runs} atterrissages</div></div>
    <div class="kpi"><div class="lbl">CEP50 / CEP95</div><div class="val">${s.cep50_m.toFixed(2)} m</div><div class="subv">CEP95: ${s.cep95_m.toFixed(2)} m | Max: ${s.max_pos_error_m.toFixed(2)} m</div></div>
    <div class="kpi"><div class="lbl">Vitesse Toucher Vz</div><div class="val">${s.mean_vz_td_m_s.toFixed(2)} m/s</div><div class="subv">P95: ${s.p95_vz_td_m_s.toFixed(2)} m/s (limite 2.5)</div></div>
    <div class="kpi"><div class="lbl">Inclinaison Toucher</div><div class="val">${s.mean_tilt_td_deg.toFixed(2)}&deg;</div><div class="subv">P95: ${s.p95_tilt_td_deg.toFixed(2)}&deg; (limite 6.0&deg;)</div></div>
    <div class="kpi"><div class="lbl">Ergols Consommés</div><div class="val">${s.mean_prop_used_kg.toFixed(0)} kg</div><div class="subv">Marge min: ${s.min_prop_remaining_kg.toFixed(0)} kg</div></div>
    <div class="kpi"><div class="lbl">ESKF RMS Position</div><div class="val">${s.mean_eskf_pos_rms_m.toFixed(2)} m</div><div class="subv">Moyenne sur ${s.total_runs} vols</div></div>
  </div>

  <div class="grid2">
    <div class="card">
      <h3>Dispersion d'Atterrissage 2D (Ellipses 1&sigma; / 3&sigma; &amp; Cible 5 m)</h3>
      <svg viewBox="0 0 ${svgSize} ${svgSize}" width="100%" style="background:#0f172a;border-radius:8px;">
        <line x1="16" y1="${cy}" x2="${svgSize - 16}" y2="${cy}" stroke="#1e293b" />
        <line x1="${cx}" y1="16" x2="${cx}" y2="${svgSize - 16}" stroke="#1e293b" />
        ${ringSvg}
        <ellipse cx="${toSvgX(mx).toFixed(1)}" cy="${toSvgY(my).toFixed(1)}" rx="${e3a.toFixed(1)}" ry="${e3b.toFixed(1)}" transform="rotate(${ellRot.toFixed(1)} ${toSvgX(mx).toFixed(1)} ${toSvgY(my).toFixed(1)})" fill="#38bdf8" fill-opacity="0.06" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="4,3" />
        <ellipse cx="${toSvgX(mx).toFixed(1)}" cy="${toSvgY(my).toFixed(1)}" rx="${e1a.toFixed(1)}" ry="${e1b.toFixed(1)}" transform="rotate(${ellRot.toFixed(1)} ${toSvgX(mx).toFixed(1)} ${toSvgY(my).toFixed(1)})" fill="#38bdf8" fill-opacity="0.14" stroke="#38bdf8" stroke-width="1.5" />
        ${dotsSvg}
        <text x="12" y="20" fill="#94a3b8" font-size="11">Nord (+Y)</text>
        <text x="${svgSize - 60}" y="${cy - 8}" fill="#94a3b8" font-size="11">Est (+X)</text>
      </svg>
    </div>

    <div class="card">
      <h3>Analyse de Sensibilité (Corrélation de Spearman)</h3>
      <table>
        <thead><tr><th>Paramètre dispersé</th><th>Impact Erreur Cible</th><th style="text-align:right">&rho; (Pos)</th><th style="text-align:right">&rho; (Ergols)</th></tr></thead>
        <tbody>${sensRows}</tbody>
      </table>
    </div>
  </div>

  <div class="grid3">
    ${renderHistogram(runs.map((r) => r.outcome.pos_error_m), 'Erreur Horizontale au Toucher', 'm', '#38bdf8', 5.0)}
    ${renderHistogram(runs.map((r) => r.outcome.vz_touchdown_m_s), 'Vitesse Verticale au Toucher |Vz|', 'm/s', '#22c55e', 2.5)}
    ${renderHistogram(runs.map((r) => r.outcome.tilt_touchdown_deg), 'Inclinaison au Toucher', 'deg', '#a78bfa', 6.0)}
  </div>
</div>
</body>
</html>`;

fs.writeFileSync(outPath, html, 'utf-8');
console.log(`Monte-Carlo HTML report generated -> ${path.resolve(outPath)}`);
