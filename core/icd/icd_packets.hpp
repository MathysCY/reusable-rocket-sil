#pragma once

#include "math_types.hpp"
#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace rocket::icd {

// =============================================================================
// Reference Frames (Strict Convention across Plant, Sensors, FSW, and Viz)
//   - Local Pad Frame (L, ENU): +X East, +Y North, +Z Up (AGL). Pad at (0,0,0).
//   - Body Frame (B): Origin at instantaneous CG (forces referenced to nozzle/CP
//     via axial station z_station - z_cg). +Zb along nozzle->nose axis.
//     Upright on pad => q_LB = Identity [1, 0, 0, 0].
// =============================================================================

enum class FlightMode : uint8_t {
    PREFLIGHT = 0,
    BOOST_HOP = 1,
    COAST_DESCENT = 2,
    POWERED_DESCENT = 3,
    TERMINAL_GUIDANCE = 4,
    TOUCHDOWN_SHUTDOWN = 5,
    LANDED = 6,
    ABORT = 7,
    ENTRY_BURN = 8,
    STAGE_SEP = 9,
    FLIP_MANEUVER = 10,
    BOOSTBACK_BURN = 11,
    EXOATMO_COAST = 12
};

inline const char* flight_mode_name(FlightMode m) {
    switch (m) {
        case FlightMode::PREFLIGHT:          return "PREFLIGHT";
        case FlightMode::BOOST_HOP:          return "BOOST_HOP";
        case FlightMode::COAST_DESCENT:      return "COAST_DESCENT";
        case FlightMode::POWERED_DESCENT:    return "POWERED_DESCENT";
        case FlightMode::TERMINAL_GUIDANCE:  return "TERMINAL_GUIDANCE";
        case FlightMode::TOUCHDOWN_SHUTDOWN: return "TOUCHDOWN_SHUTDOWN";
        case FlightMode::LANDED:             return "LANDED";
        case FlightMode::ABORT:              return "ABORT";
        case FlightMode::ENTRY_BURN:         return "ENTRY_BURN";
        case FlightMode::STAGE_SEP:          return "STAGE_SEP";
        case FlightMode::FLIP_MANEUVER:      return "FLIP_MANEUVER";
        case FlightMode::BOOSTBACK_BURN:     return "BOOSTBACK_BURN";
        case FlightMode::EXOATMO_COAST:      return "EXOATMO_COAST";
    }
    return "UNKNOWN";
}

/// Full 7-layer US Standard Atmosphere 1976 (0 to 120 km) shared by FSW & Guidance
inline void isa_atmosphere_simple(double altitude_m, double& rho_out, double& p_out, double& a_sound_out) {
    const double h = std::max(0.0, altitude_m);
    constexpr double kR = 287.05287;
    constexpr double kGamma = 1.4;
    double T = 288.15;
    double P = 101325.0;
    if (h <= 11000.0) {
        constexpr double L = -0.0065;
        T = 288.15 + L * h;
        P = 101325.0 * std::pow(T / 288.15, -kGravity0 / (L * kR));
    } else if (h <= 20000.0) {
        T = 216.65;
        P = 22632.06 * std::exp(-kGravity0 * (h - 11000.0) / (kR * T));
    } else if (h <= 32000.0) {
        constexpr double L = 0.001;
        T = 216.65 + L * (h - 20000.0);
        P = 5474.889 * std::pow(T / 216.65, -kGravity0 / (L * kR));
    } else if (h <= 47000.0) {
        constexpr double L = 0.0028;
        T = 228.65 + L * (h - 32000.0);
        P = 868.0187 * std::pow(T / 228.65, -kGravity0 / (L * kR));
    } else if (h <= 51000.0) {
        T = 270.65;
        P = 110.9063 * std::exp(-kGravity0 * (h - 47000.0) / (kR * T));
    } else if (h <= 71000.0) {
        constexpr double L = -0.0028;
        T = 270.65 + L * (h - 51000.0);
        P = 66.93887 * std::pow(T / 270.65, -kGravity0 / (L * kR));
    } else if (h <= 86000.0) {
        constexpr double L = -0.0020;
        T = 214.65 + L * (h - 71000.0);
        P = 3.95642 * std::pow(T / 214.65, -kGravity0 / (L * kR));
    } else {
        // Lower Thermosphere (86 -> 120+ km): smooth exponential rarefied air
        const double dh = std::min(h - 86000.0, 80000.0);
        T = 186.87 + 173.13 * (1.0 - std::exp(-dh / 22000.0));
        P = 0.37338 * std::exp(-dh / 6150.0);
    }
    p_out = P;
    rho_out = P / (kR * T);
    a_sound_out = std::sqrt(kGamma * kR * T);
}

enum class GuidanceAlgorithm : uint8_t {
    ZEM_ZEV = 0,
    LCVX = 1
};

inline const char* guidance_name(GuidanceAlgorithm g) {
    return g == GuidanceAlgorithm::LCVX ? "LCVX" : "ZEM_ZEV";
}

enum class BurnProfile : uint8_t {
    SINGLE_ENGINE = 0,
    BURN_1_3_1 = 1
};

inline const char* burn_profile_name(BurnProfile b) {
    return b == BurnProfile::BURN_1_3_1 ? "1-3-1" : "1-ENG";
}

// =============================================================================
// ASDS Offshore Drone Ship & Sea-State 6-DoF Swell Kinematics
//   Shared deterministically across Plant (contact/radar), FSW (optional deck
//   RF telemetry link feedforward), and 3D Visualization.
// =============================================================================
struct SeaStateConfig {
    bool enable_asds = false;             // True for offshore ASDS drone ship physics
    int sea_state = 0;                    // Douglas Sea Scale 0 (flat) .. 5 (rough swell)
    double deck_length_m = 92.0;          // Along +X [m]
    double deck_width_m = 54.0;           // Along +Y [m]
    Vec2 deck_center_xy = Vec2::Zero();   // Mean barge center in Local Pad ENU [m]
    bool enforce_deck_bounds = false;     // If true, landing off deck drops to ocean
    bool deck_motion_feedforward = true;  // FSW compensates barge heave velocity
    double phase_offset_rad = 0.0;        // Deterministic phase seed for Monte-Carlo
};

struct AsdsDeckState {
    double heave_m = 0.0;
    double heave_vel_m_s = 0.0;
    double pitch_rad = 0.0;
    double pitch_rate_rad_s = 0.0;
    double roll_rad = 0.0;
    double roll_rate_rad_s = 0.0;
    Vec2 center_xy = Vec2::Zero();
    double half_length_m = 46.0;
    double half_width_m = 27.0;
    bool active = false;
    bool enforce_bounds = false;

    /// Evaluate vertical surface height and vertical velocity at (x_l, y_l)
    void surface_at(double x_l, double y_l, double& z_out, double& vz_out, bool& on_deck_out) const {
        if (!active) {
            z_out = 0.0;
            vz_out = 0.0;
            on_deck_out = true;
            return;
        }
        const double dx = x_l - center_xy.x();
        const double dy = y_l - center_xy.y();
        const bool inside = (std::abs(dx) <= half_length_m) && (std::abs(dy) <= half_width_m);
        on_deck_out = inside;
        if (inside || !enforce_bounds) {
            const double sp = std::sin(pitch_rad);
            const double cp = std::cos(pitch_rad);
            const double sr = std::sin(roll_rad);
            const double cr = std::cos(roll_rad);
            z_out = heave_m - dx * sp + dy * sr;
            vz_out = heave_vel_m_s - dx * cp * pitch_rate_rad_s + dy * cr * roll_rate_rad_s;
        } else {
            // Freeboard drop to ocean surface below barge deck
            z_out = -1.8 + 0.5 * heave_m;
            vz_out = 0.5 * heave_vel_m_s;
        }
    }
};

inline AsdsDeckState evaluate_asds_deck(double t_s, const SeaStateConfig& cfg) {
    AsdsDeckState st;
    st.center_xy = cfg.deck_center_xy;
    st.half_length_m = 0.5 * cfg.deck_length_m;
    st.half_width_m = 0.5 * cfg.deck_width_m;
    st.active = cfg.enable_asds;
    st.enforce_bounds = cfg.enforce_deck_bounds;

    const int ss = static_cast<int>(clamp(static_cast<double>(cfg.sea_state), 0.0, 5.0));
    if (!cfg.enable_asds || ss <= 0) {
        return st;
    }

    // Calibrated North Atlantic swell amplitudes (heave [m], pitch/roll [deg])
    static constexpr double kHeaveAmp[6] = {0.0, 0.22, 0.52, 1.05, 1.75, 2.55};
    static constexpr double kPitchDeg[6] = {0.0, 0.65, 1.35, 2.25, 3.25, 4.30};
    static constexpr double kRollDeg[6]  = {0.0, 0.85, 1.75, 2.85, 4.10, 5.40};

    const double A_h = kHeaveAmp[ss];
    const double A_p = kPitchDeg[ss] * kDeg2Rad;
    const double A_r = kRollDeg[ss] * kDeg2Rad;

    // Two-component ocean swell spectrum (primary long swell + secondary cross-swell)
    const double w1 = 2.0 * kPi / 7.8;  // 7.8 s primary period
    const double w2 = 2.0 * kPi / 4.9;  // 4.9 s secondary period
    const double w3 = 2.0 * kPi / 6.3;  // 6.3 s beam roll period
    const double ph = cfg.phase_offset_rad;

    const double s1 = std::sin(w1 * t_s + ph);
    const double c1 = std::cos(w1 * t_s + ph);
    const double s2 = std::sin(w2 * t_s + 1.37 + 0.7 * ph);
    const double c2 = std::cos(w2 * t_s + 1.37 + 0.7 * ph);
    const double s3 = std::sin(w3 * t_s + 2.41 + 1.2 * ph);
    const double c3 = std::cos(w3 * t_s + 2.41 + 1.2 * ph);

    st.heave_m = A_h * (0.72 * s1 + 0.28 * s2);
    st.heave_vel_m_s = A_h * (0.72 * w1 * c1 + 0.28 * w2 * c2);

    st.pitch_rad = A_p * (0.75 * c1 + 0.25 * s2);
    st.pitch_rate_rad_s = A_p * (-0.75 * w1 * s1 + 0.25 * w2 * c2);

    st.roll_rad = A_r * (0.70 * s3 + 0.30 * c2);
    st.roll_rate_rad_s = A_r * (0.70 * w3 * c3 - 0.30 * w2 * s2);
    return st;
}

// =============================================================================
// Physical Vehicle Configuration
//   NOTE: In SIL Monte-Carlo, Plant receives perturbed VehicleParams while
//   FSW receives nominal VehicleParams (realistic plant-model uncertainty).
// =============================================================================
struct VehicleParams {
    std::string name = "orbital_booster";

    // Mass & Geometry
    double dry_mass_kg = 25000.0;
    double initial_propellant_kg = 12000.0;
    double propellant_capacity_kg = 12000.0; // Full landing-tank reference capacity for CG
    double height_m = 42.0;
    double diameter_m = 3.7;

    // Axial stations measured from bottom of engine nozzle (z = 0 at gimbal pivot)
    double cg_dry_z_m = 16.5;         // CG of dry structure above nozzle [m]
    double cg_prop_full_z_m = 11.5;   // CG of full propellant tank above nozzle [m]
    double cg_prop_empty_z_m = 3.5;   // CG of nearly empty propellant above nozzle [m]
    double cp_z_m = 17.2;             // Aerodynamic center of pressure above nozzle [m]
    double imu_z_m = 32.0;            // Avionics/IMU bay axial station above nozzle [m]
    double nozzle_exit_area_m2 = 0.72; // Single-engine nozzle exit area for back-pressure

    // Main Propulsion (Center engine + optional outer landing pair for 1-3-1 burn)
    int num_engines = 9;
    double max_thrust_vac_n = 850000.0; // Single-engine vacuum thrust [N]
    double min_throttle = 0.40;         // 0.40 => 340 kN (> dry weight 245 kN -> Hoverslam!)
    double isp_vac_s = 311.0;
    double isp_sl_s = 282.0;
    double engine_tau_s = 0.12;         // 1st-order throttle response time constant [s]
    double outer_engine_offset_m = 1.22; // Radial offset of outer ring engines [m]
    double tea_teb_duration_s = 0.16;   // Green TEA-TEB igniter pre-burn flash duration [s]

    // TVC Gimbal Actuator (2-axis pitch/yaw, realistic hydraulic TVC slew 60 deg/s)
    double tvc_max_angle_rad = 8.0 * kDeg2Rad;
    double tvc_max_rate_rad_s = 60.0 * kDeg2Rad;
    double tvc_omega_n_rad_s = 35.0;  // 2nd-order servo natural frequency [rad/s]
    double tvc_zeta = 0.75;           // 2nd-order servo damping ratio
    double tvc_bias_y_rad = 0.0;      // Mounting misalignment bias [rad]
    double tvc_bias_z_rad = 0.0;

    // Cold-Gas RCS (Roll always available; Pitch/Yaw interstage thrusters for coast attitude control)
    double rcs_max_torque_nm = 45000.0;          // Pure roll torque around +Zb [N*m]
    double rcs_coast_pitch_torque_nm = 160000.0; // Pitch/Yaw coast attitude control [N*m]
    double rcs_tau_s = 0.03;
    double rcs_isp_s = 70.0;                     // Cold-gas N2 specific impulse [s]

    // Aerodynamics & 4 Active Titanium Grid Fins (calibrated to tail-first Falcon 9 open-interstage + waffle fins)
    double ref_area_m2 = 10.75;       // pi * (D/2)^2
    double cd_axial_base = 0.86;      // Tail-first blunt Octaweb + open interstage scoop drag coefficient
    double cn_alpha = 1.45;           // Lifting-body slender cylinder normal force slope [1/rad]
    double cd_lateral = 0.42;         // Supercritical crossflow cylinder drag coefficient
    bool has_grid_fins = true;
    double grid_fin_z_m = 36.5;       // Axial station of grid fins above nozzle [m]
    double grid_fin_area_m2 = 1.45;   // Effective planform area per fin [m^2]
    double grid_fin_max_deflect_rad = 20.0 * kDeg2Rad;
    double grid_fin_cl_alpha = 2.6;   // Normal-force slope per fin [1/rad]

    // Liquid Propellant Slosh Dynamics (fundamental lateral mode with baffle damping)
    bool enable_slosh = true;
    double slosh_mass_fraction = 0.16; // Fraction of remaining propellant participating in slosh
    double slosh_damping_ratio = 0.09; // Anti-slosh baffle damping ratio

    // Dual-Tank LOX / RP-1 Accounting & 1st Lateral Structural Bending Flex Mode + FSW Notch Filter
    double lox_mass_fraction = 0.69;   // Kerolox O/F ~ 2.23 -> 69% LOX, 31% RP-1
    bool enable_flex_mode = true;
    bool enable_notch_filter = true;
    double flex_freq_full_hz = 2.6;    // 1st bending frequency when loaded [Hz]
    double flex_freq_dry_hz = 4.4;     // 1st bending frequency when dry [Hz]
    double flex_damping_zeta = 0.022;  // Light structural damping ratio
    double flex_modal_mass_kg = 24000.0;
    double flex_imu_slope = 0.032;     // Modal angular slope at IMU bay [rad/m]
    double flex_tvc_gain = 0.58;       // Generalized modal force coupling from lateral TVC/aero

    // Supersonic High-Altitude Re-Entry Burn Configuration
    bool enable_entry_burn = false;
    double entry_burn_start_alt_m = 18500.0;
    double entry_burn_stop_mach = 1.48;

    // Phase 3A High-Fidelity Plant Physics Models (enabled by default on orbital profiles!)
    bool enable_ground_effect = true;         // < 30 m AGL fountain/cushion thrust & reflected octaweb heat
    bool enable_fin_wake_shadow = true;       // Leeward fuselage wake attenuation & induced roll on Grid Fins
    bool enable_turbopump_pogo = true;        // Nonlinear Merlin spool-up, Helium tank pressure, cavitation & POGO
    double pogo_freq_full_hz = 14.5;          // 1st longitudinal POGO mode (loaded) [Hz]
    double pogo_freq_dry_hz = 18.5;           // 1st longitudinal POGO mode (dry) [Hz]
    double pogo_damping_zeta = 0.085;         // Nominal POGO accumulator damping ratio
    double pogo_gain = 0.018;                 // Closed-loop longitudinal POGO thrust coupling gain
    double nominal_chamber_pressure_bar = 97.0; // Merlin 1D rated chamber pressure [bar]
    double nominal_tank_pressure_bar = 3.4;   // COPV Helium regulated ullage tank pressure [bar]
    double nominal_hyd_pressure_bar = 210.0;  // Grid Fin / TVC closed-loop hydraulic pressure [bar]
    bool enable_spherical_earth = true;       // WGS-84 curvature, Coriolis (-2 Omega x v), centrifugal & J2 gravity
    double launch_latitude_deg = 28.562;      // Pad geodetic latitude (Cape Canaveral LC-39A / LZ-1) [deg]

    // Landing Legs (4 symmetric Falcon 9 Block 5 carbon/honeycomb A-frame legs)
    double leg_span_radius_m = 7.8;    // Radial footpad distance from centerline when deployed [m]
    double leg_touchdown_z_m = -3.0;   // Footpad vertical offset relative to Octaweb base z=0 (~1.9 m clear under bells) [m]
    double leg_mass_total_kg = 2100.0; // Total mass of all 4 landing leg assemblies (included in dry_mass_kg) [kg]
    double leg_stiffness_n_m = 1.8e6;  // Vertical spring stiffness per leg [N/m]
    double leg_damping_n_s_m = 2.2e5;  // Vertical damper per leg [N*s/m]
    double leg_crush_force_n = 360000.0; // Per-leg honeycomb yield threshold [N]
    double leg_max_stroke_m = 1.05;    // Max plastic crush-core stroke [m]
    double ground_friction_mu = 0.75;  // Coulomb friction coefficient on pad

    // Derived inertia helpers (thin-walled cylinder + liquid propellant column + articulating legs)
    double propellant_mass(double total_mass) const {
        return std::max(0.0, total_mass - dry_mass_kg);
    }

    double cg_z_from_nozzle(double total_mass, double leg_deploy = 0.0) const {
        const double m_prop = propellant_mass(total_mass);
        const double cap = std::max({propellant_capacity_kg, initial_propellant_kg, 1e-3});
        const double frac = clamp(m_prop / cap, 0.0, 1.0);
        const double z_prop = cg_prop_empty_z_m + frac * (cg_prop_full_z_m - cg_prop_empty_z_m);
        double z_cg = (dry_mass_kg * cg_dry_z_m + m_prop * z_prop) / std::max(total_mass, 1.0);
        const double lp = clamp(leg_deploy, 0.0, 1.0);
        if (lp > 1e-4 && leg_mass_total_kg > 1.0) {
            const double r_hull = 0.5 * diameter_m;
            const double hinge_z = 0.46 * r_hull;
            const double leg_len = std::hypot(std::max(0.5, leg_span_radius_m - r_hull), hinge_z - leg_touchdown_z_m);
            const double z_leg_stowed = hinge_z + 0.42 * leg_len;
            const double z_leg_dep = 0.5 * (hinge_z + leg_touchdown_z_m);
            z_cg += (leg_mass_total_kg / std::max(total_mass, 1.0)) * lp * (z_leg_dep - z_leg_stowed);
        }
        return z_cg;
    }

    double prop_cg_z_from_nozzle(double total_mass) const {
        const double m_prop = propellant_mass(total_mass);
        const double cap = std::max({propellant_capacity_kg, initial_propellant_kg, 1e-3});
        const double frac = clamp(m_prop / cap, 0.0, 1.0);
        return cg_prop_empty_z_m + frac * (cg_prop_full_z_m - cg_prop_empty_z_m);
    }

    Mat3 inertia_body(double total_mass, double leg_deploy = 0.0) const {
        const double r = 0.5 * diameter_m;
        const double m_prop = propellant_mass(total_mass);
        const double z_cg_stowed = cg_z_from_nozzle(total_mass, 0.0);
        const double z_cg = cg_z_from_nozzle(total_mass, leg_deploy);
        const double z_prop = prop_cg_z_from_nozzle(total_mass);

        // Dry shell inertia about its own CG + parallel axis theorem
        const double I_dry_roll = 0.65 * dry_mass_kg * r * r;
        const double I_dry_trans = dry_mass_kg * (0.5 * r * r + (height_m * height_m) / 12.0)
                                 + dry_mass_kg * std::pow(cg_dry_z_m - z_cg, 2);

        // Propellant cylinder inertia about its own CG + parallel axis theorem
        const double h_prop = std::max(1.0, 2.0 * (z_prop - cg_prop_empty_z_m + 1.0));
        const double I_prop_roll = 0.5 * m_prop * r * r;
        const double I_prop_trans = m_prop * (0.25 * r * r + (h_prop * h_prop) / 12.0)
                                  + m_prop * std::pow(z_prop - z_cg, 2);

        // Articulating landing leg inertia shift (steep wide A-frame strongly increases roll inertia!)
        double dI_leg_roll = 0.0;
        double dI_leg_trans = 0.0;
        const double lp = clamp(leg_deploy, 0.0, 1.0);
        if (lp > 1e-4 && leg_mass_total_kg > 1.0) {
            const double hinge_z = 0.46 * r;
            const double leg_len = std::hypot(std::max(0.5, leg_span_radius_m - r), hinge_z - leg_touchdown_z_m);
            const double r_stowed = r + 0.14;
            const double r_dep = 0.5 * (r + leg_span_radius_m);
            const double r_eff = r_stowed + lp * (r_dep - r_stowed);
            const double z_leg_stowed = hinge_z + 0.42 * leg_len;
            const double z_leg_dep = 0.5 * (hinge_z + leg_touchdown_z_m);
            const double z_leg = z_leg_stowed + lp * (z_leg_dep - z_leg_stowed);
            dI_leg_roll = leg_mass_total_kg * (r_eff * r_eff - r_stowed * r_stowed);
            dI_leg_trans = 0.5 * dI_leg_roll
                         + leg_mass_total_kg * (std::pow(z_leg - z_cg, 2) - std::pow(z_leg_stowed - z_cg_stowed, 2));
        }

        Mat3 J = Mat3::Zero();
        J(0, 0) = std::max(I_dry_trans + I_prop_trans + dI_leg_trans, 200.0);
        J(1, 1) = std::max(I_dry_trans + I_prop_trans + dI_leg_trans, 200.0);
        J(2, 2) = std::max(I_dry_roll + I_prop_roll + dI_leg_roll, 100.0);
        return J;
    }

    double tvc_lever_arm_m(double total_mass, double leg_deploy = 0.0) const {
        return cg_z_from_nozzle(total_mass, leg_deploy); // Nozzle gimbal pivot is at z = 0
    }
};

// =============================================================================
// Sensor Suite Configuration
// =============================================================================
struct SensorConfig {
    bool perfect_sensors = false;

    // IMU (100 Hz)
    double imu_rate_hz = 100.0;
    double accel_noise_std = 0.05;          // White noise [m/s^2] per sample
    double accel_bias_init_std = 0.04;      // Initial bias 1-sigma [m/s^2]
    double accel_bias_rw = 0.002;           // Bias random walk [m/s^2 / sqrt(s)]
    double gyro_noise_std = 0.0012;         // White noise [rad/s] per sample
    double gyro_bias_init_std = 0.0005;     // Initial bias 1-sigma [rad/s]
    double gyro_bias_rw = 0.00005;          // Bias random walk [rad/s / sqrt(s)]

    // GNSS (10 Hz)
    double gnss_rate_hz = 10.0;
    double gnss_pos_noise_std = 0.60;       // Horizontal/vertical position 1-sigma [m]
    double gnss_vel_noise_std = 0.08;       // Velocity 1-sigma [m/s]
    double gnss_latency_s = 0.08;           // Measurement latency [s]
    double gnss_dropout_start_s = -1.0;     // < 0 means no scheduled dropout
    double gnss_dropout_duration_s = 0.0;

    // Radar / Laser Altimeter (50 Hz)
    double radar_rate_hz = 50.0;
    double radar_max_range_m = 600.0;
    double radar_noise_std = 0.08;          // 1-sigma [m]
    double radar_bias_m = 0.0;

    // Magnetometer (20 Hz)
    double mag_rate_hz = 20.0;
    double mag_noise_std = 0.015;           // Unit vector noise 1-sigma

    // Optical Terrain-Relative Navigation (TRN Pad-Lock Camera, 10 Hz)
    bool enable_trn = true;
    double trn_rate_hz = 10.0;
    double trn_max_alt_m = 1400.0;
    double trn_pos_noise_base_m = 0.35;     // Base 1-sigma XY lock accuracy [m]

    // Pitot-Static / Air-Data Sensor (50 Hz, plume-invalidated during supersonic retropropulsion)
    bool enable_air_data = true;
    double air_data_q_noise_pa = 35.0;

    // Phase 3A High-Fidelity Sensor & Avionics Bus Perturbations
    bool enable_high_fidelity_sensors = true;
    double imu_scale_factor_ppm = 150.0;      // 1-sigma axis scale-factor error [ppm]
    double imu_misalign_deg = 0.04;           // 1-sigma axis non-orthogonality [deg]
    bool enable_radar_plume_interference = true; // Exhaust plume noise/bias on radar altimeter
    bool enable_plasma_blackout = true;       // RF/plasma GNSS blackout at Mach > 3.6 & high heating
    double bus_packet_drop_prob = 0.0;        // Probability of avionics bus sensor drop per tick [0..0.2]
    int bus_extra_delay_ticks = 0;            // Extra command bus latency ticks (0 = nominal 1-tick)
};

// =============================================================================
// Environment & Wind Configuration
// =============================================================================
struct WindConfig {
    Vec3 mean_wind_ground_l = Vec3(4.0, -2.0, 0.0); // Wind at z = 10 m [m/s]
    double wind_shear_per_km = 8.0;                 // Additional wind speed per km altitude [m/s/km]
    double wind_direction_shear_deg_per_km = 15.0;  // Direction rotation with altitude
    double turbulence_intensity = 1.5;              // Dryden sigma [m/s]
    double gust_start_s = -1.0;                     // Discrete 1-cosine gust start [s]
    double gust_duration_s = 3.0;
    Vec3 gust_peak_l = Vec3::Zero();                // Peak gust velocity vector [m/s]
    double air_density_scale = 1.0;                 // Monte-Carlo density perturbation
};

// =============================================================================
// ICD PACKET 1: Sensors -> Flight Computer (STRICT BOUNDARY)
// =============================================================================
struct ImuMeasurement {
    double timestamp_s = 0.0;
    Vec3 accel_specific_b = Vec3(0.0, 0.0, kGravity0);
    Vec3 gyro_b = Vec3::Zero();
    bool valid = false;
};

struct GnssMeasurement {
    double timestamp_s = 0.0;   // Time of validity (when position occurred)
    Vec3 pos_l = Vec3::Zero();
    Vec3 vel_l = Vec3::Zero();
    double latency_s = 0.0;
    bool valid = false;
};

struct RadarMeasurement {
    double timestamp_s = 0.0;
    double range_m = 0.0;       // Slant range along -Zb axis to ground/deck
    bool valid = false;
};

struct MagMeasurement {
    double timestamp_s = 0.0;
    Vec3 field_dir_b = Vec3(0.0, 1.0, 0.0); // Measured magnetic North direction in B
    bool valid = false;
};

struct TrnMeasurement {
    double timestamp_s = 0.0;
    Vec2 pos_xy_l = Vec2::Zero();           // Optical pad-lock horizontal position in Local Pad frame [m]
    double sigma_xy_m = 0.5;                // Range-dependent 1-sigma uncertainty [m]
    bool valid = false;
};

struct AirDataMeasurement {
    double timestamp_s = 0.0;
    double q_pa = 0.0;
    double mach = 0.0;
    double p_atm_pa = 101325.0;
    double rho_kg_m3 = 1.225;
    Vec3 v_air_l = Vec3::Zero();            // Measured air-relative velocity vector [m/s]
    bool valid = false;
};

struct SensorPacket {
    uint64_t tick_id = 0;
    double sim_time_s = 0.0;
    ImuMeasurement imu;
    GnssMeasurement gnss;
    RadarMeasurement radar;
    MagMeasurement mag;
    TrnMeasurement trn;
    AirDataMeasurement air_data;
    bool leg_contact_switch = false; // Microswitch on deployed landing legs
    double leg_deploy_progress = 0.0; // Leg deployment transducer [0..1] for live CG/inertia adaptation

    // ASDS Drone-Ship RF Telemetry Link (for optional heave feedforward)
    bool deck_link_valid = false;
    double deck_heave_m = 0.0;
    double deck_heave_vel_m_s = 0.0;
    double deck_pitch_rad = 0.0;
    double deck_roll_rad = 0.0;

    // Propulsion FADEC health feedback (for autonomous FDIR)
    uint16_t engine_health_mask = 0x1FF; // Bitmask of healthy engines (0 = center, 1..8 = outer)
    double chamber_pressure_ratio = 1.0; // Actual/expected thrust health ratio

    // Phase 3B Avionics Redundancy & Actuator Transducers (strict ICD measurements!)
    std::array<ImuMeasurement, 3> imu_tmr; // 3 independent IMU channels (A, B, C) for TMR voter
    bool imu_tmr_populated = false;        // True when SensorSuite fills all 3 TMR channels
    std::array<double, 4> grid_fin_pos_meas_rad = {0.0, 0.0, 0.0, 0.0}; // LVDT grid-fin angle feedback
    bool grid_fin_pos_valid = false;
    double hyd_pressure_meas_bar = 210.0;  // Hydraulic manifold pressure transducer [bar]
};

// =============================================================================
// ICD PACKET 2: Flight Computer -> Plant Actuators (STRICT BOUNDARY)
// =============================================================================
struct ActuatorCommand {
    uint64_t tick_id = 0;
    double command_time_s = 0.0;
    bool engine_ignition = false;
    uint16_t engine_cmd_mask = 0x001; // Bit 0 = center, bits 1 & 5 = outer 1-3-1 landing pair
    double throttle = 0.0;            // Normalized [0, 1] per lit engine
    double gimbal_y_rad = 0.0;        // Gimbal deflection producing pitch torque around Yb
    double gimbal_z_rad = 0.0;        // Gimbal deflection producing yaw torque around Xb
    double rcs_roll_cmd = 0.0;        // Normalized roll torque command [-1, +1]
    double rcs_pitch_cmd = 0.0;       // Normalized coast pitch torque around Yb [-1, +1]
    double rcs_yaw_cmd = 0.0;         // Normalized coast yaw torque around Xb [-1, +1]
    std::array<double, 4> grid_fin_cmd_rad = {0.0, 0.0, 0.0, 0.0}; // [+X, -X, +Y, -Y]
    bool fold_grid_fins = false;      // Fold flush during boost ascent
    bool deploy_legs = false;
};

// =============================================================================
// Telemetry Structs (For Harness Logging, Verification & 3D Visualization)
// =============================================================================
struct FswTelemetry {
    FlightMode mode = FlightMode::PREFLIGHT;
    GuidanceAlgorithm guidance_algo = GuidanceAlgorithm::ZEM_ZEV;
    BurnProfile burn_profile = BurnProfile::SINGLE_ENGINE;

    // Navigation (ESKF Estimate)
    Vec3 pos_est_l = Vec3::Zero();
    Vec3 vel_est_l = Vec3::Zero();
    Quat quat_est_lb = Quat::Identity();
    Vec3 omega_est_b = Vec3::Zero();
    Vec3 ba_est_b = Vec3::Zero();
    Vec3 bg_est_b = Vec3::Zero();
    Vec3 a_dist_est_l = Vec3::Zero();
    double mass_est_kg = 0.0;

    // ESKF 1-sigma uncertainties (diagonal sqrt of P)
    Vec3 pos_std_l = Vec3::Zero();
    Vec3 vel_std_l = Vec3::Zero();
    Vec3 att_std_rad = Vec3::Zero();

    // Filter health / diagnostics
    double nis_gnss = 0.0;
    double nis_radar = 0.0;
    double nis_trn = 0.0;
    bool gnss_healthy = true;
    bool radar_healthy = true;
    bool trn_locked = false;
    bool air_data_valid = false;
    bool notch_filter_active = false;
    Vec3 wind_est_l = Vec3::Zero();
    uint32_t gnss_reject_count = 0;
    uint32_t radar_reject_count = 0;
    double pos_nees = 0.0;
    double vel_nees = 0.0;
    double att_nees = 0.0;
    uint32_t fdir_flags = 0;
    bool offshore_abort_active = false;

    // Guidance, Control & ECOS SOCP Solver Telemetry
    double t_go_s = 0.0;
    Vec3 accel_cmd_l = Vec3::Zero();
    Vec3 thrust_cmd_l = Vec3::Zero();
    Quat quat_cmd_lb = Quat::Identity();
    double att_err_deg = 0.0;
    bool tvc_saturated = false;
    bool throttle_saturated = false;
    double solver_time_ms = 0.0;
    bool lcvx_feasible = false;
    int ecos_iter = 0;
    int ecos_exitflag = 0;
    double ecos_pres = 0.0;
    double ecos_dres = 0.0;
    double lcvx_relax_gap = 0.0;
    int active_engine_count_cmd = 0;

    // Phase 3B Flight Computer Diagnostics (TMR Voter, SCP, FTCS, Adaptive GNC)
    uint8_t imu_health_mask = 0x07;          // 3-bit mask: bit0=IMU-A, bit1=IMU-B, bit2=IMU-C
    double tmr_disagreement = 0.0;           // Max normalized pairwise IMU disagreement
    int scp_iters = 0;                       // Sequential Convex Programming iterations executed
    double scp_step_norm = 0.0;              // Max node trajectory change [m] on final SCP pass
    double scp_drag_credit_m_s = 0.0;        // Aerodynamic drag dV credited inside SCP [m/s]
    bool ftcs_active = false;                // Reconfigurable WLS Fault-Tolerant Control active
    uint8_t detected_fin_jam_mask = 0;       // 4-bit mask of Grid Fins isolated as jammed by FSW
    double thrust_eff_est = 1.0;             // Online adaptive thrust efficiency estimate eta_T
    double cg_offset_est_m = 0.0;            // Online adaptive axial CG offset estimate [m]

    // Optional downsampled planned trajectory (e.g., 16-25 points for 3D viz)
    std::vector<Vec3> planned_path_l;
};

struct PlantTruthTelemetry {
    Vec3 pos_l = Vec3::Zero();        // CG position in Local Pad ENU [m]
    Vec3 nozzle_pos_l = Vec3::Zero(); // Engine nozzle base position in ENU [m]
    Vec3 vel_l = Vec3::Zero();        // CG velocity in ENU [m/s]
    Quat quat_lb = Quat::Identity();
    Vec3 omega_b = Vec3::Zero();      // Angular velocity in Body [rad/s]
    double mass_kg = 0.0;
    double propellant_kg = 0.0;
    double cg_z_m = 0.0;
    double mass_dot_kg_s = 0.0;
    double rcs_prop_used_kg = 0.0;

    // Actual actuator states (after lag/limits)
    double actual_thrust_n = 0.0;
    double actual_throttle = 0.0;
    uint16_t active_engines_mask = 0;
    uint16_t failed_engines_mask = 0;
    double tea_teb_flash = 0.0;       // 0..1 green igniter flash intensity
    double actual_gimbal_y_rad = 0.0;
    double actual_gimbal_z_rad = 0.0;
    double actual_rcs_torque_nm = 0.0;
    Vec2 actual_rcs_coast_xy_nm = Vec2::Zero();
    std::array<double, 4> actual_grid_fins_rad = {0.0, 0.0, 0.0, 0.0};
    double grid_fin_deploy = 1.0;     // 0 = folded, 1 = deployed
    double leg_deploy_progress = 0.0; // 0 = stowed, 1 = locked

    // Environment, Loads & Forces (in Local Pad frame L for 3D visualization)
    Vec3 wind_l = Vec3::Zero();
    Vec3 force_thrust_l = Vec3::Zero();
    Vec3 force_aero_l = Vec3::Zero();
    Vec3 force_contact_l = Vec3::Zero();
    double dynamic_pressure_pa = 0.0;
    double mach = 0.0;
    double aoa_rad = 0.0;
    double alpha_deg = 0.0;           // Signed pitch angle of attack [deg]
    double beta_deg = 0.0;            // Signed yaw sideslip [deg]
    double q_alpha_pa_deg = 0.0;      // Structural bending load metric q * AoA [Pa*deg]
    double heat_flux_kw_m2 = 0.0;     // Stagnation aerodynamic heat flux [kW/m^2]
    double temp_tps_k = 295.0;        // Octaweb base thermal protection temperature [K]
    double temp_grid_fin_k = 295.0;   // Titanium grid-fin leading-edge temperature [K]
    double heat_load_mj_m2 = 0.0;     // Cumulative stagnation heat load [MJ/m^2]
    bool sonic_boom_active = false;   // Active transonic N-wave crossing
    double sonic_boom_overpressure_pa = 0.0;
    double flex_deflection_mm = 0.0;  // 1st lateral structural bending modal tip deflection [mm]
    double flex_vel_mm_s = 0.0;
    double lox_mass_kg = 0.0;
    double rp1_mass_kg = 0.0;
    double static_margin_m = 0.0;     // Instantaneous Xcp(M) - Xcg [m]
    double srp_drag_factor = 1.0;     // Supersonic retropropulsion drag shielding factor
    double g_load = 0.0;
    double g_axial = 0.0;
    double g_lateral = 0.0;
    Vec2 slosh_disp_m = Vec2::Zero(); // Lateral liquid slosh displacement [m]

    // Per-leg landing contact & crush-core state
    int legs_in_contact = 0;
    std::array<double, 4> leg_forces_n = {0.0, 0.0, 0.0, 0.0};
    std::array<double, 4> leg_stroke_m = {0.0, 0.0, 0.0, 0.0};
    std::array<double, 4> leg_crush_pct = {0.0, 0.0, 0.0, 0.0};
    bool body_struck_ground = false;
    bool off_deck_splashdown = false;
    double altitude_agl_m = 0.0;      // Lowest footpad/nozzle height above surface [m]

    // ASDS Drone Ship instantaneous pose (for synchronized 3D rendering)
    double deck_heave_m = 0.0;
    double deck_pitch_rad = 0.0;
    double deck_roll_rad = 0.0;

    // Cumulative Delta-V Loss Budget [m/s]
    double dv_ideal_m_s = 0.0;
    double dv_gravity_loss_m_s = 0.0;
    double dv_drag_loss_m_s = 0.0;
    double dv_steering_loss_m_s = 0.0;
    double dv_backpressure_loss_m_s = 0.0;

    // Phase 3A High-Fidelity Plant & Sensor Truth Diagnostics
    double ground_effect_force_n = 0.0;       // Vertical ground-effect thrust delta (< 30 m AGL) [N]
    double recirc_heat_flux_kw_m2 = 0.0;      // Reflected deck flame heat flux on octaweb TPS [kW/m^2]
    std::array<double, 4> fin_wake_eff = {1.0, 1.0, 1.0, 1.0}; // Per-fin wake exposure multiplier
    double aero_induced_roll_nm = 0.0;        // Asymmetric leeward/windward wake induced roll [N*m]
    double turbopump_rpm_pct = 0.0;           // Merlin turbopump speed [0..105 %]
    double chamber_pressure_bar = 0.0;        // Instantaneous chamber pressure [bar]
    double tank_pressure_bar = 3.4;           // Helium-pressurized LOX/RP-1 ullage pressure [bar]
    double pogo_accel_g = 0.0;                // Longitudinal POGO axial acceleration [g]
    bool cavitation_active = false;           // Low-NPSH turbopump cavitation flag
    double hyd_pressure_bar = 210.0;          // Shared Grid-Fin / TVC hydraulic circuit pressure [bar]
    uint8_t grid_fin_jam_mask = 0;            // 4-bit mask of mechanically jammed Grid Fins (CRS-16)
    double geodetic_alt_m = 0.0;              // WGS-84 geodetic altitude above curved Earth [m]
    double coriolis_accel_m_s2 = 0.0;         // Rotating-Earth Coriolis acceleration norm [m/s^2]
    bool plasma_blackout = false;             // Supersonic RF/plasma GNSS blackout active
    double radar_plume_noise_m = 0.0;         // Plume-induced radar altimeter perturbation [m]
    uint32_t bus_packet_drops = 0;            // Cumulative avionics bus dropped packets
};

struct TelemetryFrame {
    double time_s = 0.0;
    PlantTruthTelemetry truth;
    FswTelemetry fsw;
    ActuatorCommand cmd;
    bool gnss_valid = false;
    bool radar_valid = false;
};

// =============================================================================
// Initial State & Mission Configuration
// =============================================================================
struct InitialConditions {
    Vec3 pos_l = Vec3(140.0, -90.0, 1500.0);  // Initial CG position [m] (~166 m nominal cross-range)
    Vec3 vel_l = Vec3(-14.0, 9.0, -85.0);     // Initial velocity [m/s]
    Vec3 rpy_deg = Vec3(3.0, -6.0, 10.0);     // Initial roll, pitch, yaw [deg]
    Vec3 omega_deg_s = Vec3(0.5, -1.0, 0.8);  // Initial body rates [deg/s]
    bool start_as_hop = false;                // If true, launch from pad, reach hop_apogee_m, then land
    bool start_from_meco = false;             // Phase 3B: Full RTLS from MECO (70 km -> Flip -> Boostback -> LZ-1)
    double hop_apogee_m = 800.0;
    Vec3 hop_target_pad_l = Vec3(120.0, 60.0, 0.0); // Divert landing pad for Hop mode
};

struct LandingCriteria {
    double max_pos_error_m = 5.0;
    double max_vz_touchdown_m_s = 2.5;
    double max_vxy_touchdown_m_s = 1.5;
    double max_tilt_deg = 6.0;
    double max_omega_deg_s = 8.0;
    double max_g_load = 6.5;
};

struct FlightOutcome {
    bool success = false;
    std::string failure_reason;
    std::vector<std::string> failure_reasons;
    double flight_duration_s = 0.0;
    double touchdown_time_s = 0.0;
    double pos_error_m = 0.0;
    Vec2 landing_xy_m = Vec2::Zero();
    double vz_touchdown_m_s = 0.0;
    double vxy_touchdown_m_s = 0.0;
    double tilt_touchdown_deg = 0.0;
    double max_tilt_after_contact_deg = 0.0;
    double omega_touchdown_deg_s = 0.0;
    double propellant_remaining_kg = 0.0;
    double propellant_used_kg = 0.0;
    double rcs_prop_used_kg = 0.0;
    double max_q_pa = 0.0;
    double max_q_alpha_pa_deg = 0.0;
    double max_heat_flux_kw_m2 = 0.0;
    double max_g_load = 0.0;
    double peak_leg_force_n = 0.0;
    double max_leg_crush_pct = 0.0;
    double dv_ideal_m_s = 0.0;
    double dv_gravity_loss_m_s = 0.0;
    double dv_drag_loss_m_s = 0.0;
    double dv_steering_loss_m_s = 0.0;
    double dv_backpressure_loss_m_s = 0.0;
    double max_temp_tps_k = 295.0;
    double max_temp_grid_fin_k = 295.0;
    double total_heat_load_mj_m2 = 0.0;
    double max_flex_deflection_mm = 0.0;
    bool sonic_boom_occurred = false;
    double trn_lock_pct = 0.0;
    double eskf_rms_pos_err_m = 0.0;
    double eskf_rms_vel_err_m_s = 0.0;
    double eskf_rms_att_err_deg = 0.0;
    double mean_nees_pos = 0.0;
    bool tipped_over = false;
    bool body_struck_ground = false;
    bool off_deck_splashdown = false;
    bool offshore_divert_triggered = false;
};

} // namespace rocket::icd
