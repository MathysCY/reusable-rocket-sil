import { FlightOutcome, TelemetryFrame, TimelineMarker, VehicleMeta } from '../types';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Keep object URL alive for 30 s so large HD PNGs / multi-MB WebM videos always finish downloading
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function exportTelemetryCsv(frames: TelemetryFrame[], vehicleName: string): void {
  if (!frames.length) return;
  const header = [
    't_s',
    'mode',
    'agl_m',
    'pos_x_m',
    'pos_y_m',
    'pos_z_m',
    'vel_x_m_s',
    'vel_y_m_s',
    'vel_z_m_s',
    'tilt_deg',
    'throttle',
    'eng_mask',
    'gimbal_y_deg',
    'gimbal_z_deg',
    'prop_kg',
    'dv_ideal_m_s',
    'dv_grav_m_s',
    'eskf_pos_err_m',
    'eskf_3sig_m',
    'pos_nees',
    'wind_m_s',
    'q_pa',
    'q_alpha_pa_deg',
    'mach',
    'g_load',
    'deck_heave_m',
    'ecos_iter',
    'solver_ms',
    'p_ch_bar',
    'p_tank_bar',
    'p_hyd_bar',
    'pogo_g',
    'ge_n',
    'recirc_kw',
    'ind_roll_nm',
    'fin_jam_mask',
    'geo_alt_m',
    'coriolis_m_s2',
    'imu_mask',
    'scp_iter',
    'scp_drag_m_s',
    'ftcs_on',
    'eta_t_est',
    'cg_off_est_m',
  ].join(',');

  const rows = frames.map((f) => {
    const posErr = Math.hypot(
      f.truth.pos[0] - f.fsw.pos[0],
      f.truth.pos[1] - f.fsw.pos[1],
      f.truth.pos[2] - f.fsw.pos[2]
    );
    const sig3 = 3 * Math.hypot(f.fsw.pos_std[0], f.fsw.pos_std[1], f.fsw.pos_std[2]);
    const wind = Math.hypot(f.truth.wind[0], f.truth.wind[1]);
    return [
      f.t.toFixed(3),
      f.fsw.mode,
      f.truth.agl.toFixed(3),
      f.truth.pos[0].toFixed(3),
      f.truth.pos[1].toFixed(3),
      f.truth.pos[2].toFixed(3),
      f.truth.vel[0].toFixed(3),
      f.truth.vel[1].toFixed(3),
      f.truth.vel[2].toFixed(3),
      f.truth.tilt_deg.toFixed(3),
      f.truth.throttle.toFixed(4),
      f.truth.eng_mask ?? 0,
      f.truth.gimbal_y_deg.toFixed(3),
      f.truth.gimbal_z_deg.toFixed(3),
      f.truth.prop.toFixed(2),
      (f.truth.dv_ideal ?? 0).toFixed(2),
      (f.truth.dv_grav ?? 0).toFixed(2),
      posErr.toFixed(4),
      sig3.toFixed(4),
      (f.fsw.pos_nees ?? 0).toFixed(3),
      wind.toFixed(3),
      f.truth.q_pa.toFixed(1),
      (f.truth.q_alpha ?? 0).toFixed(1),
      f.truth.mach.toFixed(4),
      f.truth.g_load.toFixed(3),
      (f.truth.deck_heave ?? 0).toFixed(3),
      f.fsw.ecos_iter ?? 0,
      f.fsw.solver_ms.toFixed(3),
      (f.truth.p_ch_bar ?? 0).toFixed(2),
      (f.truth.p_tank_bar ?? 3.4).toFixed(3),
      (f.truth.p_hyd_bar ?? 210).toFixed(2),
      (f.truth.pogo_g ?? 0).toFixed(4),
      (f.truth.ge_n ?? 0).toFixed(1),
      (f.truth.recirc_kw ?? 0).toFixed(2),
      (f.truth.ind_roll_nm ?? 0).toFixed(1),
      f.truth.fin_jam_mask ?? 0,
      (f.truth.geo_alt ?? f.truth.agl).toFixed(2),
      (f.truth.cor_a ?? 0).toFixed(5),
      f.fsw.imu_mask ?? 7,
      f.fsw.scp_iter ?? 0,
      (f.fsw.scp_drag ?? 0).toFixed(2),
      f.fsw.ftcs_on ? 1 : 0,
      (f.fsw.eta_t_est ?? 1.0).toFixed(4),
      (f.fsw.cg_off_est ?? 0.0).toFixed(4),
    ].join(',');
  });

  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, `rocket_sil_${vehicleName}_${Date.now()}.csv`);
}

export function exportFlightJson(
  frames: TelemetryFrame[],
  vehicle: VehicleMeta,
  targetPad: [number, number, number],
  guidance: string,
  outcome: FlightOutcome | null
): void {
  if (!frames.length) return;
  const payload = {
    vehicle,
    target_pad: targetPad,
    guidance,
    outcome,
    frames,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  triggerDownload(blob, `flight_${vehicle.name}_${guidance.toLowerCase()}_${Date.now()}.json`);
}

export function captureCanvasPng(
  canvas: HTMLCanvasElement | null,
  label: string,
  renderNow?: () => void,
  onSaved?: (filename: string, sizeKb: number) => void,
  onError?: (reason: string) => void
): boolean {
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    onError?.('Le viewport 3D n’est pas prêt.');
    return false;
  }
  try {
    if (renderNow) renderNow();
    const filename = `rocket_sil_${label}_${Date.now()}.png`;
    // Prefer canvas.toBlob over base64 dataURL (supports 2K/4K HD screenshots without Chromium URL truncation!)
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (!blob || blob.size === 0) {
          onError?.('Image PNG vide (buffer WebGL indisponible).');
          return;
        }
        triggerDownload(blob, filename);
        onSaved?.(filename, Math.round(blob.size / 1024));
      }, 'image/png');
      return true;
    }
    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    onSaved?.(filename, Math.round((dataUrl.length * 0.75) / 1024));
    return true;
  } catch (err) {
    onError?.(err instanceof Error ? err.message : 'Erreur capture PNG');
    return false;
  }
}

export class CanvasVideoRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];

  public start(
    canvas: HTMLCanvasElement,
    callbacks?: {
      onSaved?: (filename: string, sizeMb: number) => void;
      onError?: (reason: string) => void;
    }
  ): boolean {
    if (!canvas || typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      callbacks?.onError?.('MediaRecorder / captureStream non supporté par ce navigateur.');
      return false;
    }
    try {
      this.cleanupStream();
      const stream = canvas.captureStream(30);
      this.stream = stream;

      const candidates = [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
      ];
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      this.chunks = [];
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
        : new MediaRecorder(stream, { videoBitsPerSecond: 8_000_000 });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
      };
      recorder.onerror = () => {
        this.cleanupStream();
        callbacks?.onError?.('Erreur pendant l’encodage vidéo WebM.');
      };
      recorder.onstop = () => {
        const type = mimeType ? mimeType.split(';')[0] : 'video/webm';
        if (this.chunks.length > 0) {
          const blob = new Blob(this.chunks, { type });
          const filename = `rocket_sil_capture_${Date.now()}.webm`;
          triggerDownload(blob, filename);
          callbacks?.onSaved?.(filename, blob.size / (1024 * 1024));
        } else {
          callbacks?.onError?.('Aucune image vidéo enregistrée (durée trop courte).');
        }
        this.chunks = [];
        this.cleanupStream();
      };

      this.recorder = recorder;
      recorder.start(250);
      return true;
    } catch (err) {
      this.cleanupStream();
      callbacks?.onError?.(err instanceof Error ? err.message : 'Impossible de démarrer la capture vidéo.');
      return false;
    }
  }

  public stop(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        this.cleanupStream();
      }
    } else {
      this.cleanupStream();
    }
    this.recorder = null;
  }

  private cleanupStream(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}

/**
 * Automatically extract key flight phase & anomaly markers for interactive timeline & charts
 */
export function extractTimelineMarkers(frames: TelemetryFrame[]): TimelineMarker[] {
  if (frames.length < 2) return [];
  const markers: TimelineMarker[] = [];
  let sawFlip = false;
  let sawBoostback = false;
  let sawEntryBurn = false;
  let sawSonicBoom = false;
  let sawIgnition = false;
  let saw3Eng = false;
  let sawEngineOut = false;
  let sawLegs = false;
  let sawTerminal = false;
  let sawTouchdown = false;
  let sawGnssFault = false;
  let sawRadarFault = false;
  let sawOffshore = false;
  let sawFtcs = false;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!sawFlip && f.fsw.mode === 'FLIP_MANEUVER') {
      sawFlip = true;
      markers.push({ index: i, t: f.t, label: 'Flip 180°', kind: 'flip' });
    }
    if (!sawBoostback && f.fsw.mode === 'BOOSTBACK_BURN') {
      sawBoostback = true;
      markers.push({ index: i, t: f.t, label: 'Boostback', kind: 'boostback' });
    }
    if (!sawEntryBurn && f.fsw.mode === 'ENTRY_BURN') {
      sawEntryBurn = true;
      markers.push({ index: i, t: f.t, label: 'Entry Burn', kind: 'entry_burn' });
    }
    if (!sawFtcs && f.fsw.ftcs_on) {
      sawFtcs = true;
      markers.push({ index: i, t: f.t, label: 'FTCS WLS', kind: 'fault' });
    }
    if (!sawSonicBoom && f.truth.sonic_boom) {
      sawSonicBoom = true;
      markers.push({ index: i, t: f.t, label: 'Bang Sonique', kind: 'sonic_boom' });
    }
    if (!sawIgnition && f.fsw.mode === 'POWERED_DESCENT' && f.truth.throttle > 0.05) {
      sawIgnition = true;
      markers.push({ index: i, t: f.t, label: 'Allumage', kind: 'ignition' });
    }
    if (!saw3Eng && ((f.truth.eng_mask ?? 0) & 0x023) === 0x023) {
      saw3Eng = true;
      markers.push({ index: i, t: f.t, label: '3 Moteurs', kind: 'ignition' });
    }
    if (!sawEngineOut && (f.fsw.fdir & (1 << 6)) !== 0) {
      sawEngineOut = true;
      markers.push({ index: i, t: f.t, label: 'Engine-Out', kind: 'fault' });
    }
    if (!sawLegs && f.cmd.deploy_legs && f.fsw.mode !== 'BOOST_HOP') {
      sawLegs = true;
      markers.push({ index: i, t: f.t, label: 'Jambes', kind: 'legs' });
    }
    if (!sawTerminal && f.fsw.mode === 'TERMINAL_GUIDANCE') {
      sawTerminal = true;
      markers.push({ index: i, t: f.t, label: 'Terminal', kind: 'terminal' });
    }
    if (!sawGnssFault && (f.fsw.fdir & 1) !== 0) {
      sawGnssFault = true;
      markers.push({ index: i, t: f.t, label: 'GNSS Lost', kind: 'fault' });
    }
    if (!sawRadarFault && (f.fsw.fdir & (1 << 4)) !== 0) {
      sawRadarFault = true;
      markers.push({ index: i, t: f.t, label: 'Radar Lost', kind: 'fault' });
    }
    if (!sawOffshore && (f.fsw.fdir & (1 << 8)) !== 0) {
      sawOffshore = true;
      markers.push({ index: i, t: f.t, label: 'Divert Mer', kind: 'fault' });
    }
    if (!sawTouchdown && f.truth.legs_contact > 0 && f.t > 2.5) {
      sawTouchdown = true;
      markers.push({ index: i, t: f.t, label: 'Touchdown', kind: 'touchdown' });
    }
  }
  return markers;
}

/**
 * Generates an Executive SpaceX-grade printable HTML/PDF Flight Debrief Report with:
 * - Embedded live 3D WebGL PNG hero snapshot
 * - 8-criterion Qualification Matrix with visual margin bars
 * - Vector SVG panels: Tactical XY Ground Track, Altitude, Vz, G-Load, Q-alpha / T_fin Thermal, Propellant
 * - Full Δv Waterfall Budget (including Backpressure & Aero Drag) + FDIR Event Chronology
 */
export function exportEngineeringReportHtml(
  frames: TelemetryFrame[],
  vehicle: VehicleMeta,
  outcome: FlightOutcome,
  guidance: string,
  missionName: string,
  heroImageDataUrl?: string | null
): void {
  if (!frames.length) return;

  const makeSvgLine = (vals: number[], color: string, label: string, unit: string, limit?: number) => {
    const w = 440;
    const h = 118;
    const padL = 44;
    const padR = 12;
    const padT = 14;
    const padB = 20;
    let minV = Math.min(...vals, limit ?? Infinity);
    let maxV = Math.max(...vals, limit ?? -Infinity);
    if (!Number.isFinite(minV)) minV = 0;
    if (!Number.isFinite(maxV) || maxV - minV < 1e-3) maxV = minV + 1;
    const span = maxV - minV;
    minV -= span * 0.08;
    maxV += span * 0.08;
    const t0 = frames[0].t;
    const tSpan = Math.max(0.1, frames[frames.length - 1].t - t0);
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const toX = (t: number) => padL + ((t - t0) / tSpan) * pw;
    const toY = (v: number) => padT + ph - ((v - minV) / (maxV - minV)) * ph;

    const step = Math.max(1, Math.floor(frames.length / 240));
    const pts: string[] = [];
    for (let i = 0; i < frames.length; i += step) {
      pts.push(`${i === 0 ? 'M' : 'L'}${toX(frames[i].t).toFixed(1)},${toY(vals[i]).toFixed(1)}`);
    }
    const last = frames.length - 1;
    pts.push(`L${toX(frames[last].t).toFixed(1)},${toY(vals[last]).toFixed(1)}`);

    const limSvg =
      limit !== undefined && limit >= minV && limit <= maxV
        ? `<line x1="${padL}" y1="${toY(limit).toFixed(1)}" x2="${w - padR}" y2="${toY(limit).toFixed(1)}" stroke="#f59e0b" stroke-dasharray="4,3" stroke-width="1.2"/><text x="${w - padR - 4}" y="${(toY(limit) - 3).toFixed(1)}" text-anchor="end" fill="#f59e0b" font-size="9">Lim ${limit}${unit}</text>`
        : '';

    return `<div class="chart"><h4>${label} (${unit})</h4><svg viewBox="0 0 ${w} ${h}" width="100%">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#334155"/>
      <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#334155"/>
      ${limSvg}
      <path d="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.8"/>
      <text x="${padL - 4}" y="${padT + 8}" text-anchor="end" fill="#94a3b8" font-size="9">${maxV.toFixed(1)}</text>
      <text x="${padL - 4}" y="${padT + ph}" text-anchor="end" fill="#94a3b8" font-size="9">${minV.toFixed(1)}</text>
      <text x="${w - padR}" y="${h - 4}" text-anchor="end" fill="#94a3b8" font-size="9">T+${frames[last].t.toFixed(1)}s</text>
    </svg></div>`;
  };

  // Vector Top-Down XY Radar SVG for Debrief
  const makeRadarSvg = () => {
    const maxXY = Math.max(
      40,
      ...frames.map((f) => Math.max(Math.abs(f.truth.nozzle_pos[0]), Math.abs(f.truth.nozzle_pos[1])))
    );
    const span = Math.ceil((maxXY * 1.15) / 10) * 10;
    const cx = 110;
    const cy = 92;
    const rPx = 76;
    const step = Math.max(1, Math.floor(frames.length / 180));
    const pts: string[] = [];
    for (let i = 0; i < frames.length; i += step) {
      const px = cx + (frames[i].truth.nozzle_pos[0] / span) * rPx;
      const py = cy - (frames[i].truth.nozzle_pos[1] / span) * rPx;
      pts.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    const endX = cx + (outcome.landing_xy_m[0] / span) * rPx;
    const endY = cy - (outcome.landing_xy_m[1] / span) * rPx;
    return `<div class="chart"><h4>Trace Sol Tactique XY (±${span} m)</h4><svg viewBox="0 0 220 184" width="100%">
      <circle cx="${cx}" cy="${cy}" r="${rPx}" fill="none" stroke="#334155"/>
      <circle cx="${cx}" cy="${cy}" r="${(rPx * 0.5).toFixed(1)}" fill="none" stroke="#1e293b" stroke-dasharray="3,3"/>
      <line x1="${cx - rPx}" y1="${cy}" x2="${cx + rPx}" y2="${cy}" stroke="#1e293b"/>
      <line x1="${cx}" y1="${cy - rPx}" x2="${cx}" y2="${cy + rPx}" stroke="#1e293b"/>
      <circle cx="${cx}" cy="${cy}" r="${Math.max(2.5, (5 / span) * rPx).toFixed(1)}" fill="none" stroke="#10b981" stroke-width="1.2"/>
      <path d="${pts.join(' ')}" fill="none" stroke="#f59e0b" stroke-width="1.8"/>
      <circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="3.5" fill="${outcome.success ? '#10b981' : '#ef4444'}"/>
      <text x="${cx}" y="12" text-anchor="middle" fill="#94a3b8" font-size="9">N · Toucher [${outcome.landing_xy_m[0].toFixed(1)}, ${outcome.landing_xy_m[1].toFixed(1)}] m</text>
    </svg></div>`;
  };

  const dvIdeal = outcome.dv_ideal_m_s ?? 0;
  const dvGrav = outcome.dv_gravity_loss_m_s ?? 0;
  const dvDrag = outcome.dv_drag_loss_m_s ?? 0;
  const dvSteer = outcome.dv_steering_loss_m_s ?? 0;
  const dvBp = outcome.dv_backpressure_loss_m_s ?? 0;
  const peakFinC = (outcome.max_temp_grid_fin_k ?? 293.15) - 273.15;
  const markers = extractTimelineMarkers(frames);

  const criteria = [
    ['Précision Pad', '≤ 5.00 m', `${outcome.pos_error_m.toFixed(2)} m`, outcome.pos_error_m <= 5.0],
    ['Vitesse verticale Vz', '≤ 2.50 m/s', `${outcome.vz_touchdown_m_s.toFixed(2)} m/s`, outcome.vz_touchdown_m_s <= 2.5],
    ['Vitesse latérale Vxy', '≤ 1.50 m/s', `${outcome.vxy_touchdown_m_s.toFixed(2)} m/s`, outcome.vxy_touchdown_m_s <= 1.5],
    ['Inclinaison toucher', '≤ 6.00°', `${outcome.tilt_touchdown_deg.toFixed(2)}°`, outcome.tilt_touchdown_deg <= 6.0],
    ['Taux angulaire ω', '≤ 8.00°/s', `${outcome.omega_touchdown_deg_s.toFixed(2)}°/s`, outcome.omega_touchdown_deg_s <= 8.0],
    ['Facteur de charge', '≤ 6.50 g', `${outcome.max_g_load.toFixed(2)} g`, outcome.max_g_load <= 6.5],
    ['Stabilité post-contact', 'Intact', outcome.tipped_over ? 'BASCULÉ' : `${outcome.max_tilt_after_contact_deg.toFixed(1)}° max`, !outcome.tipped_over && !outcome.body_struck_ground],
    ['Réserve ergols', '> 1.0 kg', `${outcome.propellant_remaining_kg.toFixed(0)} kg`, outcome.propellant_remaining_kg > 1.0],
  ] as const;

  const heroBlock = heroImageDataUrl
    ? `<div class="hero"><img src="${heroImageDataUrl}" alt="Capture 3D du vol"/><div class="hero-cap">Capture 3D temps réel — ${missionName} (${vehicle.name})</div></div>`
    : '';

  const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8"/>
<title>Dossier Débriefing Vol SIL — ${missionName}</title>
<style>
  body { font-family: Inter, system-ui, sans-serif; background: #090a0c; color: #ededef; margin: 0; padding: 28px; }
  .wrap { max-width: 1040px; margin: 0 auto; }
  .hdr { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #252a34; padding-bottom: 14px; margin-bottom: 16px; }
  h1 { margin: 0; font-size: 20px; }
  .badge { padding: 5px 14px; border-radius: 6px; font-weight: 700; font-family: monospace; font-size: 13px; }
  .pass { background: #064e3b; color: #34d399; }
  .fail { background: #7f1d1d; color: #fca5a5; }
  .hero { margin-bottom: 16px; border: 1px solid #252a34; border-radius: 10px; overflow: hidden; background: #000; }
  .hero img { display: block; width: 100%; max-height: 320px; object-fit: cover; }
  .hero-cap { padding: 6px 12px; font-size: 11px; color: #9ca3af; font-family: monospace; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
  .kpi { background: #111317; border: 1px solid #252a34; border-radius: 8px; padding: 11px; }
  .kpi .l { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #9ca3af; }
  .kpi .v { font-size: 17px; font-weight: 700; font-family: monospace; margin-top: 4px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 16px; }
  .chart { background: #111317; border: 1px solid #252a34; border-radius: 8px; padding: 12px; break-inside: avoid; }
  .chart h4 { margin: 0 0 6px; font-size: 12px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; background: #111317; border: 1px solid #252a34; break-inside: avoid; }
  th, td { padding: 7px 10px; border-bottom: 1px solid #1e222a; text-align: left; font-family: monospace; }
  th { color: #9ca3af; font-family: Inter, sans-serif; }
  .ok { color: #34d399; font-weight: 700; }
  .ko { color: #f87171; font-weight: 700; }
  .print-btn { background: #2563eb; color: #fff; border: 0; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; margin-left: 10px; }
  @media print {
    body { background: #fff; color: #111; padding: 10px; }
    .print-btn { display: none; }
    .kpi, .chart, table, .hero { background: #fff; border-color: #cbd5e1; }
    .chart h4, th { color: #334155; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <div>
      <h1>Dossier de Qualification Vol 6-DoF — ${missionName}</h1>
      <div style="color:#9ca3af;font-size:12px;margin-top:4px;">Véhicule: ${vehicle.name} · Guidage: ${guidance} · Durée: ${outcome.flight_duration_s.toFixed(2)} s · ${frames.length} trames · Exporté le ${new Date().toLocaleString('fr-FR')}</div>
    </div>
    <div>
      <span class="badge ${outcome.success ? 'pass' : 'fail'}">${outcome.success ? 'QUALIFIÉ (PASS)' : `ÉCHEC — ${outcome.failure_reason}`}</span>
      <button class="print-btn" onclick="window.print()">Imprimer / PDF</button>
    </div>
  </div>
  ${heroBlock}
  <div class="kpis">
    <div class="kpi"><div class="l">Précision Cible</div><div class="v">${outcome.pos_error_m.toFixed(2)} m</div></div>
    <div class="kpi"><div class="l">Toucher Vz / Vxy</div><div class="v">${outcome.vz_touchdown_m_s.toFixed(2)} / ${outcome.vxy_touchdown_m_s.toFixed(2)} m/s</div></div>
    <div class="kpi"><div class="l">Ergols Brûlés / Reste</div><div class="v">${outcome.propellant_used_kg.toFixed(0)} / ${outcome.propellant_remaining_kg.toFixed(0)} kg</div></div>
    <div class="kpi"><div class="l">Pic T° Grid Fins / Flex</div><div class="v">${peakFinC.toFixed(0)}°C · ${(outcome.max_flex_deflection_mm ?? 0).toFixed(1)} mm</div></div>
    <div class="kpi"><div class="l">Charge Max / Max-Q</div><div class="v">${outcome.max_g_load.toFixed(2)} g · ${(outcome.max_q_pa / 1000).toFixed(1)} kPa</div></div>
    <div class="kpi"><div class="l">Δv Idéal / Contre-Pres.</div><div class="v">${dvIdeal.toFixed(0)} / −${dvBp.toFixed(0)} m/s</div></div>
    <div class="kpi"><div class="l">ESKF RMS / NEES</div><div class="v">${outcome.eskf_rms_pos_err_m.toFixed(2)} m / ${outcome.mean_nees_pos.toFixed(2)}</div></div>
    <div class="kpi"><div class="l">Optique TRN / Bang Sonique</div><div class="v">${(outcome.trn_lock_pct ?? 0).toFixed(0)}% · ${outcome.sonic_boom_occurred ? 'OUI' : 'NON'}</div></div>
  </div>

  <div class="grid2">
    <div>
      <h3 style="font-size:13px;margin:0 0 8px;">Matrice de Qualification (8 Critères)</h3>
      <table>
        <tr><th>Critère</th><th>Spéc.</th><th>Mesure</th><th>Verdict</th></tr>
        ${criteria.map(([n, s, v, ok]) => `<tr><td>${n}</td><td>${s}</td><td>${v}</td><td class="${ok ? 'ok' : 'ko'}">${ok ? 'PASS' : 'FAIL'}</td></tr>`).join('')}
      </table>
    </div>
    ${makeRadarSvg()}
  </div>

  <div class="grid2">
    ${makeSvgLine(frames.map((f) => f.truth.agl), '#3b82f6', 'Altitude AGL', 'm')}
    ${makeSvgLine(frames.map((f) => f.truth.vel[2]), '#10b981', 'Vitesse Verticale Vz', 'm/s', -2.5)}
    ${makeSvgLine(frames.map((f) => (f.truth.t_fin_k ?? 293.15) - 273.15), '#f97316', 'Température Grid Fins Titane', '°C', 750)}
    ${makeSvgLine(frames.map((f) => f.truth.g_load), '#f59e0b', 'Facteur de Charge Structural', 'g', 6.5)}
  </div>

  <div class="grid2">
    <div>
      <h3 style="font-size:13px;margin:0 0 8px;">Bilan Δv Propulsif &amp; Charges</h3>
      <table>
        <tr><th>Poste</th><th>Valeur</th></tr>
        <tr><td>Δv Idéal Consommé</td><td>${dvIdeal.toFixed(1)} m/s</td></tr>
        <tr><td>Pertes Gravitationnelles</td><td>−${dvGrav.toFixed(1)} m/s</td></tr>
        <tr><td>Freinage Aérodynamique</td><td>+${dvDrag.toFixed(1)} m/s</td></tr>
        <tr><td>Pertes Contre-Pression Atmosphérique</td><td>−${dvBp.toFixed(1)} m/s</td></tr>
        <tr><td>Pertes Braquage TVC (Cosine)</td><td>−${dvSteer.toFixed(1)} m/s</td></tr>
        <tr><td>Effort Pic Jambe / Crush-Core</td><td>${((outcome.peak_leg_force_n ?? 0) / 1000).toFixed(1)} kN / ${(outcome.max_leg_crush_pct ?? 0).toFixed(1)}%</td></tr>
        <tr><td>Azote Froid RCS Consommé</td><td>${(outcome.rcs_prop_used_kg ?? 0).toFixed(2)} kg</td></tr>
      </table>
    </div>
    <div>
      <h3 style="font-size:13px;margin:0 0 8px;">Chronologie des Événements Clés &amp; FDIR</h3>
      <table>
        <tr><th>Temps</th><th>Événement</th><th>Catégorie</th></tr>
        ${markers.map((m) => `<tr><td>T+${m.t.toFixed(2)} s</td><td>${m.label}</td><td>${m.kind.toUpperCase()}</td></tr>`).join('')}
      </table>
    </div>
  </div>
</div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  triggerDownload(blob, `debrief_vol_${vehicle.name}_${Date.now()}.html`);
}
