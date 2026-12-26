export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number]; // [w, x, y, z]

export interface VehicleMeta {
  name: string;
  dry_mass_kg: number;
  initial_propellant_kg: number;
  height_m: number;
  diameter_m: number;
  leg_span_radius_m: number;
  leg_touchdown_z_m: number;
  max_thrust_vac_n: number;
  min_throttle: number;
  isp_vac_s?: number;
  isp_sl_s?: number;
}

export interface TruthTelemetry {
  pos: Vec3Tuple;
  nozzle_pos: Vec3Tuple;
  vel: Vec3Tuple;
  quat: QuatTuple;
  omega: Vec3Tuple;
  mass: number;
  prop: number;
  cg_z: number;
  thrust_n: number;
  throttle: number;
  gimbal_y_deg: number;
  gimbal_z_deg: number;
  rcs_nm: number;
  legs: number;
  wind: Vec3Tuple;
  f_thrust: Vec3Tuple;
  f_aero: Vec3Tuple;
  f_contact_n?: number;
  q_pa: number;
  mach: number;
  aoa_deg: number;
  g_load: number;
  tilt_deg: number;
  agl: number;
  legs_contact: number;
}

export interface FswTelemetry {
  mode: string;
  guidance: string;
  pos: Vec3Tuple;
  vel: Vec3Tuple;
  quat: QuatTuple;
  mass: number;
  pos_std: Vec3Tuple;
  vel_std: Vec3Tuple;
  att_std_deg: Vec3Tuple;
  nis_gnss: number;
  nis_radar: number;
  gnss_ok: boolean;
  gnss_valid?: boolean;
  radar_valid?: boolean;
  ba_est?: Vec3Tuple;
  bg_est_deg_s?: Vec3Tuple;
  fdir: number;
  t_go: number;
  solver_ms: number;
  lcvx_ok: boolean;
  plan?: Vec3Tuple[];
}

export interface CmdTelemetry {
  ignition: boolean;
  throttle: number;
  gimbal_y_deg: number;
  gimbal_z_deg: number;
  rcs: number;
  deploy_legs: boolean;
}

export interface TelemetryFrame {
  t: number;
  truth: TruthTelemetry;
  fsw: FswTelemetry;
  cmd: CmdTelemetry;
}

export interface FlightOutcome {
  success: boolean;
  failure_reason: string;
  flight_duration_s: number;
  touchdown_time_s: number;
  pos_error_m: number;
  landing_xy_m: [number, number];
  vz_touchdown_m_s: number;
  vxy_touchdown_m_s: number;
  tilt_touchdown_deg: number;
  max_tilt_after_contact_deg: number;
  omega_touchdown_deg_s: number;
  propellant_remaining_kg: number;
  propellant_used_kg: number;
  max_q_pa: number;
  max_g_load: number;
  eskf_rms_pos_err_m: number;
  eskf_rms_vel_err_m_s: number;
  eskf_rms_att_err_deg: number;
  mean_nees_pos: number;
  tipped_over: boolean;
}

export interface FlightBundle {
  vehicle: VehicleMeta;
  target_pad: Vec3Tuple;
  guidance: string;
  outcome: FlightOutcome;
  frames: TelemetryFrame[];
}

export interface CompareData {
  vehicle: VehicleMeta;
  target_pad: Vec3Tuple;
  seed: number;
  wind_speed: number;
  wind_dir_deg: number;
  lcvx: {
    guidance: string;
    outcome: FlightOutcome;
    frames: TelemetryFrame[];
  };
  zemzev: {
    guidance: string;
    outcome: FlightOutcome;
    frames: TelemetryFrame[];
  };
}

export interface MonteCarloRun {
  run_id: number;
  seed: number;
  outcome: FlightOutcome;
  inputs: {
    init_offset_m: number;
    init_vz_m_s: number;
    init_tilt_deg: number;
    wind_ground_m_s: number;
    gust_peak_m_s: number;
    mass_pert_pct: number;
    tvc_bias_deg: number;
    aero_cd_pert_pct: number;
  };
  path: Vec3Tuple[];
}

export interface MonteCarloData {
  vehicle: VehicleMeta;
  guidance: string;
  summary: {
    total_runs: number;
    successes: number;
    success_rate_pct: number;
    wall_time_s: number;
    cep50_m: number;
    cep95_m: number;
    max_pos_error_m: number;
    mean_landing_xy_m: [number, number];
    ellipse_1sigma_a_m: number;
    ellipse_1sigma_b_m: number;
    ellipse_angle_deg: number;
    mean_vz_td_m_s: number;
    p95_vz_td_m_s: number;
    mean_tilt_td_deg: number;
    p95_tilt_td_deg: number;
    mean_prop_used_kg: number;
    min_prop_remaining_kg: number;
    mean_eskf_pos_rms_m: number;
    median_run_id: number;
    worst_pass_run_id: number;
    worst_fail_run_id: number;
  };
  sensitivity: Array<{
    parameter: string;
    spearman_pos_error: number;
    spearman_prop_used: number;
    spearman_vz_td: number;
  }>;
  runs: MonteCarloRun[];
  featured_median_frames: TelemetryFrame[];
  featured_worst_frames: TelemetryFrame[];
}

export type CameraMode = 'track' | 'pad' | 'onboard' | 'nozzle' | 'drone' | 'free';
export type LandingSite = 'asds' | 'lz1';
export type SkyPreset = 'golden' | 'night' | 'day';
export type QualityPreset = 'cinema' | 'balanced' | 'performance';

export type ThemePreset = 'obsidian' | 'carbon' | 'graphite';
export type AccentPreset = 'blue' | 'mono' | 'amber' | 'emerald' | 'crimson';
export type DensityPreset = 'compact' | 'standard';
export type RadiusPreset = 'sharp' | 'balanced';
export type UnitSystem = 'si' | 'flight';

export interface VisibleModules {
  adi: boolean;
  tvcScope: boolean;
  propellantBar: boolean;
  secondaryTelemetry: boolean;
  liveFaults: boolean;
  eventLog: boolean;
  phaseTimeline: boolean;
  viewportBar: boolean;
  fpsMonitor: boolean;
}

export interface VisibleCharts {
  altVz: boolean;
  eskfPos: boolean;
  eskfHealth: boolean;
  propTwr: boolean;
  tvcAtt: boolean;
  aeroMach: boolean;
  loadsContact: boolean;
}

export interface AppPreferences {
  theme: ThemePreset;
  accent: AccentPreset;
  density: DensityPreset;
  radiusStyle: RadiusPreset;
  units: UnitSystem;
  visibleModules: VisibleModules;
  visibleCharts: VisibleCharts;
  render3d: {
    fov: number;
    cameraShake: number; // 0..100
    groundParticles: boolean;
    shadows: boolean;
  };
  sil: {
    wsUrl: string;
    jitterBufferMs: number;
    hudRefreshHz: 5 | 10 | 20;
  };
}

export interface MissionProfile {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  profile: 'orbital' | 'hopper';
  guidance: 'lcvx' | 'zemzev';
  hop: boolean;
  perfectSensors: boolean;
  // Vehicle & Propellant
  initialPropellantKg: number;
  dryMassKg: number;
  minThrottle: number;
  // 6-DoF Initial Conditions
  initAltM: number;
  initXM: number;
  initYM: number;
  initVxMs: number;
  initVyMs: number;
  initVzMs: number;
  initTiltDeg: number;
  // Hop Target
  hopApogeeM: number;
  hopTargetXM: number;
  hopTargetYM: number;
  // Atmosphere & Wind
  windSpeed: number;
  windDirDeg: number;
  windShearPerKm: number;
  turbulenceIntensity: number;
  seed: number;
  // Scheduled faults (< 0 = disabled)
  schedGustStartS: number;
  schedGustAmp: number;
  schedGustDurS: number;
  schedGnssStartS: number;
  schedGnssDurS: number;
  // Live injection defaults
  gustAmp: number;
  gustDuration: number;
  gnssDropoutDuration: number;
  radarDropoutDuration: number;
  tvcBiasY: number;
  tvcBiasZ: number;
  thrustLossPct: number;
}

export interface EventEntry {
  id: number;
  timeLabel: string;
  simTime?: number;
  level: 'info' | 'ok' | 'warn' | 'danger';
  text: string;
}

export interface TimelineMarker {
  index: number;
  t: number;
  label: string;
  kind: 'ignition' | 'legs' | 'terminal' | 'touchdown' | 'fault';
}
