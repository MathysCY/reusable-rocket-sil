#pragma once

#include "math_types.hpp"
#include <array>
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
    ABORT = 7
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
    }
    return "UNKNOWN";
}

enum class GuidanceAlgorithm : uint8_t {
    ZEM_ZEV = 0,
    LCVX = 1
};

inline const char* guidance_name(GuidanceAlgorithm g) {
    return g == GuidanceAlgorithm::LCVX ? "LCVX" : "ZEM_ZEV";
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
    double height_m = 42.0;
    double diameter_m = 3.7;

    // Axial stations measured from bottom of engine nozzle (z = 0 at gimbal pivot)
    double cg_dry_z_m = 16.5;         // CG of dry structure above nozzle [m]
    double cg_prop_full_z_m = 11.5;   // CG of full propellant tank above nozzle [m]
    double cg_prop_empty_z_m = 3.5;   // CG of nearly empty propellant above nozzle [m]
    double cp_z_m = 17.2;             // Aerodynamic center of pressure above nozzle [m]
    double imu_z_m = 32.0;            // Avionics/IMU bay axial station above nozzle [m]
    double nozzle_exit_area_m2 = 0.72; // Nozzle exit area for atmospheric back-pressure

    // Main Propulsion
    double max_thrust_vac_n = 850000.0;
    double min_throttle = 0.40;       // 0.40 => 340 kN (> dry weight 245 kN -> Hoverslam!)
    double isp_vac_s = 311.0;
    double isp_sl_s = 282.0;
    double engine_tau_s = 0.12;       // 1st-order throttle response time constant [s]

    // TVC Gimbal Actuator (2-axis pitch/yaw, realistic hydraulic TVC slew 60 deg/s)
    double tvc_max_angle_rad = 8.0 * kDeg2Rad;
    double tvc_max_rate_rad_s = 60.0 * kDeg2Rad;
    double tvc_omega_n_rad_s = 35.0;  // 2nd-order servo natural frequency [rad/s]
    double tvc_zeta = 0.75;           // 2nd-order servo damping ratio
    double tvc_bias_y_rad = 0.0;      // Mounting misalignment bias [rad]
    double tvc_bias_z_rad = 0.0;

    // Cold-Gas RCS (Roll always available; Pitch/Yaw interstage thrusters for coast attitude control)
    double rcs_max_torque_nm = 45000.0;        // Pure roll torque around +Zb [N*m]
    double rcs_coast_pitch_torque_nm = 160000.0; // Pitch/Yaw coast attitude control [N*m]
    double rcs_tau_s = 0.03;

    // Aerodynamics
    double ref_area_m2 = 10.75;       // pi * (D/2)^2
    double cd_axial_base = 0.75;      // Base axial drag coefficient (tail-first descent)
    double cn_alpha = 1.4;            // Normal force slope dCn/dAlpha [1/rad]
    double cd_lateral = 0.42;         // Supercritical Re crossflow cylinder drag coefficient

    // Landing Legs (4 symmetric pads around vehicle base)
    double leg_span_radius_m = 5.5;   // Radial footpad distance from centerline when deployed [m]
    double leg_touchdown_z_m = -1.2;  // Footpad vertical offset relative to nozzle [m]
    double leg_stiffness_n_m = 1.8e6; // Vertical spring stiffness per leg [N/m]
    double leg_damping_n_s_m = 2.2e5; // Vertical damper per leg [N*s/m]
    double ground_friction_mu = 0.75; // Coulomb friction coefficient on pad

    // Derived inertia helpers (thin-walled cylinder + liquid propellant column)
    double propellant_mass(double total_mass) const {
        return std::max(0.0, total_mass - dry_mass_kg);
    }

    double cg_z_from_nozzle(double total_mass) const {
        const double m_prop = propellant_mass(total_mass);
        const double frac = initial_propellant_kg > 1e-3
            ? clamp(m_prop / initial_propellant_kg, 0.0, 1.0)
            : 0.0;
        const double z_prop = cg_prop_empty_z_m + frac * (cg_prop_full_z_m - cg_prop_empty_z_m);
        return (dry_mass_kg * cg_dry_z_m + m_prop * z_prop) / std::max(total_mass, 1.0);
    }

    Mat3 inertia_body(double total_mass) const {
        const double r = 0.5 * diameter_m;
        const double m_prop = propellant_mass(total_mass);
        const double frac = initial_propellant_kg > 1e-3
            ? clamp(m_prop / initial_propellant_kg, 0.0, 1.0)
            : 0.0;
        const double z_cg = cg_z_from_nozzle(total_mass);
        const double z_prop = cg_prop_empty_z_m + frac * (cg_prop_full_z_m - cg_prop_empty_z_m);

        // Dry shell inertia about its own CG + parallel axis theorem
        const double I_dry_roll = 0.65 * dry_mass_kg * r * r;
        const double I_dry_trans = dry_mass_kg * (0.5 * r * r + (height_m * height_m) / 12.0)
                                 + dry_mass_kg * std::pow(cg_dry_z_m - z_cg, 2);

        // Propellant cylinder inertia about its own CG + parallel axis theorem
        const double h_prop = std::max(1.0, 2.0 * (z_prop - cg_prop_empty_z_m + 1.0));
        const double I_prop_roll = 0.5 * m_prop * r * r;
        const double I_prop_trans = m_prop * (0.25 * r * r + (h_prop * h_prop) / 12.0)
                                  + m_prop * std::pow(z_prop - z_cg, 2);

        Mat3 J = Mat3::Zero();
        J(0, 0) = I_dry_trans + I_prop_trans;
        J(1, 1) = I_dry_trans + I_prop_trans;
        J(2, 2) = std::max(I_dry_roll + I_prop_roll, 100.0);
        return J;
    }

    double tvc_lever_arm_m(double total_mass) const {
        return cg_z_from_nozzle(total_mass); // Nozzle is at z = 0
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
    double range_m = 0.0;       // Slant range along -Zb axis to ground
    bool valid = false;
};

struct MagMeasurement {
    double timestamp_s = 0.0;
    Vec3 field_dir_b = Vec3(0.0, 1.0, 0.0); // Measured magnetic North direction in B
    bool valid = false;
};

struct SensorPacket {
    uint64_t tick_id = 0;
    double sim_time_s = 0.0;
    ImuMeasurement imu;
    GnssMeasurement gnss;
    RadarMeasurement radar;
    MagMeasurement mag;
    bool leg_contact_switch = false; // Microswitch on landing legs
};

// =============================================================================
// ICD PACKET 2: Flight Computer -> Plant Actuators (STRICT BOUNDARY)
// =============================================================================
struct ActuatorCommand {
    uint64_t tick_id = 0;
    double command_time_s = 0.0;
    bool engine_ignition = false;
    double throttle = 0.0;          // Normalized [0, 1] (engine enforces [min_throttle, 1] when lit)
    double gimbal_y_rad = 0.0;      // Gimbal deflection producing pitch torque around Yb
    double gimbal_z_rad = 0.0;      // Gimbal deflection producing yaw torque around Xb (or Z-plane)
    double rcs_roll_cmd = 0.0;      // Normalized roll torque command [-1, +1]
    double rcs_pitch_cmd = 0.0;     // Normalized coast pitch torque around Yb [-1, +1]
    double rcs_yaw_cmd = 0.0;       // Normalized coast yaw torque around Xb [-1, +1]
    bool deploy_legs = false;
};

// =============================================================================
// Telemetry Structs (For Harness Logging, Verification & 3D Visualization)
// =============================================================================
struct FswTelemetry {
    FlightMode mode = FlightMode::PREFLIGHT;
    GuidanceAlgorithm guidance_algo = GuidanceAlgorithm::ZEM_ZEV;

    // Navigation (ESKF Estimate)
    Vec3 pos_est_l = Vec3::Zero();
    Vec3 vel_est_l = Vec3::Zero();
    Quat quat_est_lb = Quat::Identity();
    Vec3 omega_est_b = Vec3::Zero();
    Vec3 ba_est_b = Vec3::Zero();
    Vec3 bg_est_b = Vec3::Zero();
    double mass_est_kg = 0.0;

    // ESKF 1-sigma uncertainties (diagonal sqrt of P)
    Vec3 pos_std_l = Vec3::Zero();
    Vec3 vel_std_l = Vec3::Zero();
    Vec3 att_std_rad = Vec3::Zero();

    // Filter health / diagnostics
    double nis_gnss = 0.0;
    double nis_radar = 0.0;
    bool gnss_healthy = true;
    uint32_t fdir_flags = 0;

    // Guidance & Control telemetry
    double t_go_s = 0.0;
    Vec3 accel_cmd_l = Vec3::Zero();
    Vec3 thrust_cmd_l = Vec3::Zero();
    Quat quat_cmd_lb = Quat::Identity();
    double solver_time_ms = 0.0;
    bool lcvx_feasible = false;

    // Optional downsampled planned trajectory (e.g., 16-25 points for 3D viz)
    std::vector<Vec3> planned_path_l;
};

struct PlantTruthTelemetry {
    Vec3 pos_l = Vec3::Zero();      // CG position in Local Pad ENU [m]
    Vec3 nozzle_pos_l = Vec3::Zero(); // Engine nozzle base position in ENU [m]
    Vec3 vel_l = Vec3::Zero();      // CG velocity in ENU [m/s]
    Quat quat_lb = Quat::Identity();
    Vec3 omega_b = Vec3::Zero();    // Angular velocity in Body [rad/s]
    double mass_kg = 0.0;
    double propellant_kg = 0.0;
    double cg_z_m = 0.0;

    // Actual actuator states (after lag/limits)
    double actual_thrust_n = 0.0;
    double actual_throttle = 0.0;
    double actual_gimbal_y_rad = 0.0;
    double actual_gimbal_z_rad = 0.0;
    double actual_rcs_torque_nm = 0.0;
    double leg_deploy_progress = 0.0; // 0 = stowed, 1 = locked

    // Environment & Forces (in Local Pad frame L for 3D visualization)
    Vec3 wind_l = Vec3::Zero();
    Vec3 force_thrust_l = Vec3::Zero();
    Vec3 force_aero_l = Vec3::Zero();
    Vec3 force_contact_l = Vec3::Zero();
    double dynamic_pressure_pa = 0.0;
    double mach = 0.0;
    double aoa_rad = 0.0;
    double g_load = 0.0;
    int legs_in_contact = 0;
    double altitude_agl_m = 0.0;    // Lowest footpad/nozzle height above ground [m]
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
    double max_q_pa = 0.0;
    double max_g_load = 0.0;
    double eskf_rms_pos_err_m = 0.0;
    double eskf_rms_vel_err_m_s = 0.0;
    double eskf_rms_att_err_deg = 0.0;
    double mean_nees_pos = 0.0;
    bool tipped_over = false;
};

} // namespace rocket::icd
