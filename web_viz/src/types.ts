export type Vec2Tuple = [number, number];
export type Vec3Tuple = [number, number, number];
export type Vec4Tuple = [number, number, number, number];
export type QuatTuple = [number, number, number, number]; // [w, x, y, z]

export interface VehicleMeta {
  name: string;
  dry_mass_kg: number;
  initial_propellant_kg: number;
  propellant_capacity_kg?: number;
  height_m: number;
  diameter_m: number;
  num_engines?: number;
  has_grid_fins?: boolean;
  tvc_max_angle_deg?: number;
  leg_span_radius_m: number;
  leg_touchdown_z_m: number;
  leg_crush_force_n?: number;
  leg_max_stroke_m?: number;
  max_thrust_vac_n: number;
  min_throttle: number;
  isp_vac_s?: number;
  isp_sl_s?: number;
  enable_entry_burn?: boolean;
  enable_flex_mode?: boolean;
  enable_notch_filter?: boolean;
  enable_ground_effect?: boolean;
  enable_fin_wake_shadow?: boolean;
  enable_turbopump_pogo?: boolean;
  enable_spherical_earth?: boolean;
  launch_latitude_deg?: number;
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
  mdot?: number;
  rcs_prop_kg?: number;
  thrust_n: number;
  throttle: number;
  eng_mask?: number;
  fail_mask?: number;
  tea_teb?: number;
  gimbal_y_deg: number;
  gimbal_z_deg: number;
  rcs_nm: number;
  rcs_xy_nm?: Vec2Tuple;
  grid_fins_deg?: Vec4Tuple;
  gf_deploy?: number;
  legs: number;
  wind: Vec3Tuple;
  f_thrust: Vec3Tuple;
  f_aero: Vec3Tuple;
  f_contact?: Vec3Tuple;
  f_contact_n?: number;
  q_pa: number;
  mach: number;
  aoa_deg: number;
  alpha_deg?: number;
  beta_deg?: number;
  q_alpha?: number;
  heat_kw?: number;
  t_tps_k?: number;
  t_fin_k?: number;
  heat_load_mj?: number;
  sonic_boom?: boolean;
  boom_pa?: number;
  flex_mm?: number;
  flex_v?: number;
  lox_kg?: number;
  rp1_kg?: number;
  static_margin?: number;
  srp_drag?: number;
  g_load: number;
  g_ax?: number;
  g_lat?: number;
  slosh_m?: Vec2Tuple;
  tilt_deg: number;
  agl: number;
  legs_contact: number;
  leg_forces_kn?: Vec4Tuple;
  leg_stroke_m?: Vec4Tuple;
  leg_crush_pct?: Vec4Tuple;
  body_strike?: boolean;
  splashdown?: boolean;
  deck_heave?: number;
  deck_pitch_deg?: number;
  deck_roll_deg?: number;
  dv_ideal?: number;
  dv_grav?: number;
  dv_drag?: number;
  dv_steer?: number;
  dv_bp?: number;
  // Phase 3A High-Fidelity Plant & Sensor Truth Diagnostics
  ge_n?: number;
  recirc_kw?: number;
  fin_wake?: Vec4Tuple;
  ind_roll_nm?: number;
  tp_rpm?: number;
  p_ch_bar?: number;
  p_tank_bar?: number;
  pogo_g?: number;
  cavit?: boolean;
  p_hyd_bar?: number;
  fin_jam_mask?: number;
  geo_alt?: number;
  cor_a?: number;
  plasma?: boolean;
  rad_plume?: number;
  bus_drops?: number;
}

export interface FswTelemetry {
  mode: string;
  guidance: string;
  burn_profile?: string;
  pos: Vec3Tuple;
  vel: Vec3Tuple;
  quat: QuatTuple;
  quat_cmd?: QuatTuple;
  omega?: Vec3Tuple;
  a_dist?: Vec3Tuple;
  mass: number;
  pos_std: Vec3Tuple;
  vel_std: Vec3Tuple;
  att_std_deg: Vec3Tuple;
  nis_gnss: number;
  nis_radar: number;
  nis_trn?: number;
  gnss_ok: boolean;
  radar_ok?: boolean;
  trn_locked?: boolean;
  air_data_ok?: boolean;
  notch_on?: boolean;
  wind_est?: Vec3Tuple;
  accel_cmd?: Vec3Tuple;
  gnss_rej?: number;
  radar_rej?: number;
  pos_nees?: number;
  vel_nees?: number;
  att_nees?: number;
  gnss_valid?: boolean;
  radar_valid?: boolean;
  ba_est?: Vec3Tuple;
  bg_est_deg_s?: Vec3Tuple;
  fdir: number;
  offshore_abort?: boolean;
  att_err_deg?: number;
  tvc_sat?: boolean;
  th_sat?: boolean;
  t_go: number;
  solver_ms: number;
  lcvx_ok: boolean;
  ecos_iter?: number;
  ecos_flag?: number;
  ecos_pres?: number;
  ecos_dres?: number;
  relax_gap?: number;
  eng_cmd_cnt?: number;
  plan?: Vec3Tuple[];
  // Phase 3B Flight Computer (100 Hz FSW): TMR Voter, SCP Aero-Drag, FTCS WLS, Adaptive GNC
  imu_mask?: number;
  tmr_diff?: number;
  scp_iter?: number;
  scp_step?: number;
  scp_drag?: number;
  ftcs_on?: boolean;
  fsw_jam_mask?: number;
  eta_t_est?: number;
  cg_off_est?: number;
}

export interface CmdTelemetry {
  ignition: boolean;
  eng_mask?: number;
  throttle: number;
  gimbal_y_deg: number;
  gimbal_z_deg: number;
  rcs: number;
  rcs_pitch?: number;
  rcs_yaw?: number;
  grid_fins_deg?: Vec4Tuple;
  fold_gf?: boolean;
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
  failure_reasons?: string[];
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
  rcs_prop_used_kg?: number;
  max_q_pa: number;
  max_q_alpha_pa_deg?: number;
  max_heat_flux_kw_m2?: number;
  max_g_load: number;
  peak_leg_force_n?: number;
  max_leg_crush_pct?: number;
  dv_ideal_m_s?: number;
  dv_gravity_loss_m_s?: number;
  dv_drag_loss_m_s?: number;
  dv_steering_loss_m_s?: number;
  dv_backpressure_loss_m_s?: number;
  max_temp_tps_k?: number;
  max_temp_grid_fin_k?: number;
  total_heat_load_mj_m2?: number;
  max_flex_deflection_mm?: number;
  sonic_boom_occurred?: boolean;
  trn_lock_pct?: number;
  eskf_rms_pos_err_m: number;
  eskf_rms_vel_err_m_s: number;
  eskf_rms_att_err_deg: number;
  mean_nees_pos: number;
  tipped_over: boolean;
  body_struck_ground?: boolean;
  off_deck_splashdown?: boolean;
  offshore_divert_triggered?: boolean;
}

export interface FlightBundle {
  vehicle: VehicleMeta;
  target_pad: Vec3Tuple;
  guidance: string;
  burn_profile?: string;
  sea_state?: number;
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
    init_alt_m?: number;
    init_vxy_m_s?: number;
    init_vz_m_s: number;
    init_tilt_deg: number;
    wind_ground_m_s: number;
    wind_shear_m_s_km?: number;
    gust_peak_m_s: number;
    density_pert_pct?: number;
    mass_pert_pct: number;
    prop_pert_pct?: number;
    isp_pert_pct?: number;
    tvc_bias_deg: number;
    aero_cd_pert_pct: number;
    cp_shift_m?: number;
  };
  path: Vec3Tuple[];
}

export interface MonteCarloData {
  vehicle: VehicleMeta;
  guidance: string;
  burn_profile?: string;
  sea_state?: number;
  summary: {
    total_runs: number;
    successes: number;
    success_rate_pct: number;
    wall_time_s: number;
    cep50_m: number;
    cep95_m: number;
    cep99_m?: number;
    max_pos_error_m: number;
    mean_landing_xy_m: [number, number];
    ellipse_1sigma_a_m: number;
    ellipse_1sigma_b_m: number;
    ellipse_angle_deg: number;
    mean_vz_td_m_s: number;
    p95_vz_td_m_s: number;
    p95_vxy_td_m_s?: number;
    mean_tilt_td_deg: number;
    p95_tilt_td_deg: number;
    p95_max_g_load?: number;
    mean_prop_used_kg: number;
    min_prop_remaining_kg: number;
    mean_eskf_pos_rms_m: number;
    median_run_id: number;
    worst_pass_run_id: number;
    worst_fail_run_id: number;
    failure_counts?: Record<string, number>;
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

export interface TradeStudyCell {
  row: number;
  col: number;
  x_val: number;
  y_val: number;
  success: boolean;
  failure_reason: string;
  pos_error_m: number;
  vz_td: number;
  vxy_td: number;
  prop_rem_kg: number;
  max_g: number;
  max_q_alpha: number;
  max_t_fin_k: number;
}

export interface TradeStudyData {
  x_param: string;
  y_param: string;
  x_values: number[];
  y_values: number[];
  total_cells: number;
  pass_count: number;
  elapsed_ms: number;
  cells: TradeStudyCell[];
}

export type CameraMode = 'director' | 'track' | 'pad' | 'onboard' | 'nozzle' | 'free';
export type UiMode = 'webcast' | 'engineer';
export type LandingSite = 'asds' | 'lz1';
export type SkyPreset = 'golden' | 'night' | 'day';
export type QualityPreset = 'cinema' | 'balanced' | 'performance';

export type ThemePreset = 'obsidian' | 'carbon' | 'graphite' | 'midnight';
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
  qAlphaThermal: boolean;
  eskfNees: boolean;
  propInternal: boolean;
}

export interface AppPreferences {
  uiMode: UiMode;
  theme: ThemePreset;
  accent: AccentPreset;
  density: DensityPreset;
  radiusStyle: RadiusPreset;
  units: UnitSystem;
  telemetryDecimals: 1 | 2;
  audioVolume: number; // 0..100
  audioMix: {
    engine: number; // 0..100
    aero: number; // 0..100
    rcs: number; // 0..100
  };
  simulation: {
    defaultSpeed: 0.5 | 1 | 2;
    defaultCamera: CameraMode;
    defaultSky: SkyPreset;
    defaultQuality: QualityPreset;
    autoExpandTelemetry: boolean;
    showStartupPrompt: boolean;
  };
  visibleModules: VisibleModules;
  visibleCharts: VisibleCharts;
  render3d: {
    fov: number;
    cameraShake: number; // 0..100
    bloomIntensity: number; // 0..150
    vignetteEnabled: boolean;
    showIipReticle: boolean;
    groundParticles: boolean;
    shadows: boolean;
  };
  sil: {
    wsUrl: string;
    jitterBufferMs: number;
    hudRefreshHz: 5 | 10 | 20 | 30;
  };
}

export interface MissionProfile {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  profile: 'orbital' | 'hopper';
  guidance: 'lcvx' | 'zemzev';
  burnProfile: '1-eng' | '1-3-1';
  site: LandingSite;
  seaState: number; // 0..5 Douglas Sea Scale
  deckFeedforward: boolean;
  enforceDeckBounds: boolean;
  offshoreAbortEnabled: boolean;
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
  schedEngineOutS: number;
  schedEngineOutIdx: number;
  // Live injection defaults
  gustAmp: number;
  gustDuration: number;
  gnssDropoutDuration: number;
  radarDropoutDuration: number;
  tvcBiasY: number;
  tvcBiasZ: number;
  thrustLossPct: number;
  // Supersonic Entry Burn, Grid Fins, Flex/Notch, Slosh & Optical TRN
  hasGridFins?: boolean;
  enableSlosh?: boolean;
  enableAirData?: boolean;
  enableEntryBurn?: boolean;
  entryBurnStartAltM?: number;
  entryBurnStopMach?: number;
  enableFlexMode?: boolean;
  enableNotchFilter?: boolean;
  enableTrn?: boolean;
  // Phase 3A High-Fidelity Plant Physics & CRS-16 / POGO Scheduled Faults
  enableGroundEffect?: boolean;
  enableFinWakeShadow?: boolean;
  enableTurbopumpPogo?: boolean;
  enableSphericalEarth?: boolean;
  launchLatitudeDeg?: number;
  enableHighFidelitySensors?: boolean;
  enableRadarPlumeInterference?: boolean;
  enablePlasmaBlackout?: boolean;
  busPacketDropProb?: number;
  schedFinJamS?: number;
  schedFinJamIdx?: number;
  schedFinJamDeg?: number;
  schedHydLeakS?: number;
  schedHydLeakRate?: number;
  schedPogoFaultS?: number;
  // Phase 3B Flight Computer: 70 km MECO Space RTLS & TMR IMU Fault Injection
  startFromMeco?: boolean;
  schedImuFaultS?: number;
  schedImuFaultCh?: number;
  schedImuFaultType?: number;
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
  kind: 'flip' | 'boostback' | 'entry_burn' | 'sonic_boom' | 'ignition' | 'legs' | 'terminal' | 'touchdown' | 'fault';
}
