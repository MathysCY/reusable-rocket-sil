import { QuatTuple, TelemetryFrame, Vec3Tuple } from '../types';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/**
 * Shortest-path unit quaternion SLERP for [w, x, y, z] tuples
 */
function slerpQuat(q0: QuatTuple, q1: QuatTuple, t: number): QuatTuple {
  let w1 = q1[0];
  let x1 = q1[1];
  let y1 = q1[2];
  let z1 = q1[3];

  let dot = q0[0] * w1 + q0[1] * x1 + q0[2] * y1 + q0[3] * z1;
  if (dot < 0) {
    dot = -dot;
    w1 = -w1;
    x1 = -x1;
    y1 = -y1;
    z1 = -z1;
  }

  let s0: number;
  let s1: number;
  if (dot > 0.9995) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
    const sinTheta = Math.sin(theta);
    s0 = Math.sin((1 - t) * theta) / sinTheta;
    s1 = Math.sin(t * theta) / sinTheta;
  }

  const rw = s0 * q0[0] + s1 * w1;
  const rx = s0 * q0[1] + s1 * x1;
  const ry = s0 * q0[2] + s1 * y1;
  const rz = s0 * q0[3] + s1 * z1;
  const invLen = 1 / Math.max(1e-12, Math.hypot(rw, rx, ry, rz));
  return [rw * invLen, rx * invLen, ry * invLen, rz * invLen];
}

/**
 * Smoothly interpolates all 6-DoF rigid-body & actuator fields between two telemetry frames
 */
export function interpolateTelemetryFrame(
  f0: TelemetryFrame,
  f1: TelemetryFrame,
  rawAlpha: number
): TelemetryFrame {
  const a = Math.max(0, Math.min(1, rawAlpha));
  if (a <= 1e-4) return f0;
  if (a >= 1 - 1e-4) return f1;

  return {
    t: lerp(f0.t, f1.t, a),
    truth: {
      ...f1.truth,
      pos: lerpVec3(f0.truth.pos, f1.truth.pos, a),
      nozzle_pos: lerpVec3(f0.truth.nozzle_pos, f1.truth.nozzle_pos, a),
      vel: lerpVec3(f0.truth.vel, f1.truth.vel, a),
      quat: slerpQuat(f0.truth.quat, f1.truth.quat, a),
      omega: lerpVec3(f0.truth.omega, f1.truth.omega, a),
      mass: lerp(f0.truth.mass, f1.truth.mass, a),
      prop: lerp(f0.truth.prop, f1.truth.prop, a),
      cg_z: lerp(f0.truth.cg_z, f1.truth.cg_z, a),
      thrust_n: lerp(f0.truth.thrust_n, f1.truth.thrust_n, a),
      throttle: lerp(f0.truth.throttle, f1.truth.throttle, a),
      gimbal_y_deg: lerp(f0.truth.gimbal_y_deg, f1.truth.gimbal_y_deg, a),
      gimbal_z_deg: lerp(f0.truth.gimbal_z_deg, f1.truth.gimbal_z_deg, a),
      rcs_nm: lerp(f0.truth.rcs_nm, f1.truth.rcs_nm, a),
      legs: lerp(f0.truth.legs, f1.truth.legs, a),
      wind: lerpVec3(f0.truth.wind, f1.truth.wind, a),
      f_thrust: lerpVec3(f0.truth.f_thrust, f1.truth.f_thrust, a),
      f_aero: lerpVec3(f0.truth.f_aero, f1.truth.f_aero, a),
      q_pa: lerp(f0.truth.q_pa, f1.truth.q_pa, a),
      mach: lerp(f0.truth.mach, f1.truth.mach, a),
      aoa_deg: lerp(f0.truth.aoa_deg, f1.truth.aoa_deg, a),
      g_load: lerp(f0.truth.g_load, f1.truth.g_load, a),
      tilt_deg: lerp(f0.truth.tilt_deg, f1.truth.tilt_deg, a),
      agl: lerp(f0.truth.agl, f1.truth.agl, a),
    },
    fsw: {
      ...f1.fsw,
      pos: lerpVec3(f0.fsw.pos, f1.fsw.pos, a),
      vel: lerpVec3(f0.fsw.vel, f1.fsw.vel, a),
      quat: slerpQuat(f0.fsw.quat, f1.fsw.quat, a),
      mass: lerp(f0.fsw.mass, f1.fsw.mass, a),
      pos_std: lerpVec3(f0.fsw.pos_std, f1.fsw.pos_std, a),
      vel_std: lerpVec3(f0.fsw.vel_std, f1.fsw.vel_std, a),
      att_std_deg: lerpVec3(f0.fsw.att_std_deg, f1.fsw.att_std_deg, a),
      t_go: lerp(f0.fsw.t_go, f1.fsw.t_go, a),
    },
    cmd: {
      ...f1.cmd,
      throttle: lerp(f0.cmd.throttle, f1.cmd.throttle, a),
      gimbal_y_deg: lerp(f0.cmd.gimbal_y_deg, f1.cmd.gimbal_y_deg, a),
      gimbal_z_deg: lerp(f0.cmd.gimbal_z_deg, f1.cmd.gimbal_z_deg, a),
      rcs: lerp(f0.cmd.rcs, f1.cmd.rcs, a),
    },
  };
}

/**
 * O(log N) continuous time lookup + interpolation over recorded replay frames
 */
export function sampleFramesAtTime(
  frames: TelemetryFrame[],
  simTime: number
): { frame: TelemetryFrame; index: number; finished: boolean } {
  const n = frames.length;
  if (n === 1 || simTime <= frames[0].t) {
    return { frame: frames[0], index: 0, finished: false };
  }
  const last = frames[n - 1];
  if (simTime >= last.t) {
    return { frame: last, index: n - 1, finished: true };
  }

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= simTime) lo = mid;
    else hi = mid;
  }

  const f0 = frames[lo];
  const f1 = frames[hi];
  const dt = Math.max(1e-6, f1.t - f0.t);
  const alpha = (simTime - f0.t) / dt;
  return {
    frame: interpolateTelemetryFrame(f0, f1, alpha),
    index: lo,
    finished: false,
  };
}
