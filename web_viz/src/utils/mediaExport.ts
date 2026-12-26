import { FlightOutcome, TelemetryFrame, TimelineMarker, VehicleMeta } from '../types';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    'gimbal_y_deg',
    'gimbal_z_deg',
    'prop_kg',
    'eskf_pos_err_m',
    'eskf_3sig_m',
    'wind_m_s',
    'q_pa',
    'g_load',
    'solver_ms',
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
      f.truth.gimbal_y_deg.toFixed(3),
      f.truth.gimbal_z_deg.toFixed(3),
      f.truth.prop.toFixed(2),
      posErr.toFixed(4),
      sig3.toFixed(4),
      wind.toFixed(3),
      f.truth.q_pa.toFixed(1),
      f.truth.g_load.toFixed(3),
      f.fsw.solver_ms.toFixed(3),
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

export function captureCanvasPng(canvas: HTMLCanvasElement | null, label: string): boolean {
  if (!canvas) return false;
  try {
    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `rocket_sil_${label}_${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export class CanvasVideoRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  public start(canvas: HTMLCanvasElement): boolean {
    if (!canvas || typeof MediaRecorder === 'undefined') return false;
    try {
      const stream = canvas.captureStream(30);
      // Prefer VP8 over VP9 on Windows Chromium WebGL2 canvases to avoid 0-byte HW encoder failures
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : '';
      this.chunks = [];
      this.recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 })
        : new MediaRecorder(stream, { videoBitsPerSecond: 6_000_000 });
      this.recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
      };
      this.recorder.onstop = () => {
        if (this.chunks.length > 0) {
          const blob = new Blob(this.chunks, { type: 'video/webm' });
          triggerDownload(blob, `rocket_sil_capture_${Date.now()}.webm`);
        }
        this.chunks = [];
      };
      this.recorder.start(200);
      return true;
    } catch {
      return false;
    }
  }

  public stop(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.requestData();
      } catch {
        // ignore
      }
      this.recorder.stop();
    }
    this.recorder = null;
  }
}

/**
 * Automatically extract key flight phase markers for the interactive replay timeline
 */
export function extractTimelineMarkers(frames: TelemetryFrame[]): TimelineMarker[] {
  if (frames.length < 2) return [];
  const markers: TimelineMarker[] = [];
  let sawIgnition = false;
  let sawLegs = false;
  let sawTerminal = false;
  let sawTouchdown = false;
  let sawGnssFault = false;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!sawIgnition && f.fsw.mode === 'POWERED_DESCENT' && f.truth.throttle > 0.05) {
      sawIgnition = true;
      markers.push({ index: i, t: f.t, label: 'Allumage', kind: 'ignition' });
    }
    if (!sawLegs && f.cmd.deploy_legs) {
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
    if (!sawTouchdown && f.truth.legs_contact > 0) {
      sawTouchdown = true;
      markers.push({ index: i, t: f.t, label: 'Touchdown', kind: 'touchdown' });
    }
  }
  return markers;
}
