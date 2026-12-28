#pragma once

#include "icd_packets.hpp"
#include <Eigen/Dense>
#include <deque>

namespace rocket::fsw {

struct NavState {
    Vec3 pos_l = Vec3::Zero();
    Vec3 vel_l = Vec3::Zero();
    Quat quat_lb = Quat::Identity();
    Vec3 omega_b = Vec3::Zero();
    Vec3 ba_b = Vec3::Zero();
    Vec3 bg_b = Vec3::Zero();
    Vec3 a_dist_est_l = Vec3::Zero(); // Online IMU-based aero/wind disturbance accel estimate [m/s^2]
    double mass_kg = 0.0;

    Vec3 pos_std_l = Vec3::Zero();
    Vec3 vel_std_l = Vec3::Zero();
    Vec3 att_std_rad = Vec3::Zero();

    double nis_gnss = 0.0;
    double nis_radar = 0.0;
    double nis_trn = 0.0;
    bool gnss_healthy = true;
    bool radar_healthy = true;
    bool trn_locked = false;
    bool air_data_valid = false;
    Vec3 wind_est_l = Vec3::Zero();
    double q_air_est_pa = 0.0;
    double mach_air_est = 0.0;
    uint32_t gnss_reject_count = 0;
    uint32_t radar_reject_count = 0;
    double time_since_gnss_s = 0.0;
    double time_since_radar_s = 0.0;
    double time_since_trn_s = 100.0;
    double time_s = 0.0;
    double leg_deploy_progress = 0.0;

    // Phase 3B Online Adaptive GNC Estimators
    double thrust_eff_est = 1.0;        // Estimated actual/nominal thrust ratio eta_T [0.60..1.12]
    double cg_offset_est_m = 0.0;       // Estimated axial CG / TVC lever offset [m]
    double wind_shear_est_per_km = 0.0; // Estimated vertical wind shear [m/s/km]
};

/// 15-State Error-State Extended Kalman Filter (ESKF / MEKF)
/// Error state: dx = [dp(3), dv(3), dtheta(3), dba(3), dbg(3)]^T
class NavigationESKF {
public:
    using Mat15 = Eigen::Matrix<double, 15, 15>;
    using Vec15 = Eigen::Matrix<double, 15, 1>;

    NavigationESKF(const icd::VehicleParams& nominal_vehicle,
                   const icd::SensorConfig& sensor_cfg);

    void initialize(const Vec3& pos_l,
                    const Vec3& vel_l,
                    const Quat& quat_lb,
                    double initial_mass_kg,
                    bool tight_init = false);

    /// Propagate nominal state & covariance with IMU measurement + last actuator command
    void predict(double dt,
                 const icd::ImuMeasurement& imu,
                 const icd::ActuatorCommand& last_cmd,
                 uint16_t engine_health_mask = 0x1FFu,
                 double leg_deploy_progress = 0.0);

    /// Fuse delayed GNSS position/velocity measurement (with strapdown latency compensation)
    void update_gnss(const icd::GnssMeasurement& gnss);

    /// Fuse 1D Radar/Laser slant range altimeter (with moving ASDS deck footprint & edge uncertainty)
    void update_radar(const icd::RadarMeasurement& radar,
                      double expected_surface_z_m = 0.0,
                      double surface_sigma_m = 0.0);

    /// Fuse 3D Magnetometer heading reference
    void update_mag(const icd::MagMeasurement& mag);

    /// Fuse 2D Optical Terrain-Relative Navigation (TRN pad-lock vision)
    void update_trn(const icd::TrnMeasurement& trn);

    /// Update Pitot-Static air-data & online 3D wind velocity estimator
    void update_air_data(const icd::AirDataMeasurement& air, double dt);

    const NavState& state() const { return state_; }
    const Mat15& covariance() const { return P_; }

    /// Compute Normalized Estimation Error Squared (3-DoF pos/vel/att) for offline verification
    double compute_pos_nees(const Vec3& true_pos_l) const;
    double compute_vel_nees(const Vec3& true_vel_l) const;
    double compute_att_nees(const Quat& true_quat_lb) const;

private:
    struct HistoryEntry {
        double time_s = 0.0;
        Vec3 pos_l = Vec3::Zero();
        Vec3 vel_l = Vec3::Zero();
    };

    void inject_error_and_reset(const Vec15& dx);
    void update_std_telemetry();

    icd::VehicleParams vp_;
    icd::SensorConfig sc_;
    NavState state_;
    Mat15 P_ = Mat15::Identity();

    // Filtered angular acceleration for IMU lever-arm compensation
    Vec3 prev_omega_b_ = Vec3::Zero();
    Vec3 alpha_est_b_ = Vec3::Zero();
    bool has_prev_imu_ = false;
    double last_gnss_time_s_ = 0.0;
    double last_radar_time_s_ = 0.0;
    double last_trn_time_s_ = -100.0;
    double last_air_data_time_s_ = -100.0;
    double est_throttle_ = 0.0;
    double est_outer_throttle_ = 0.0;
    int gnss_updates_count_ = 0;
    int consecutive_gnss_rejects_ = 0;
    uint16_t prev_engine_health_mask_ = 0xFFFFu;
    double engine_mask_stable_s_ = 10.0;
    double prev_air_alt_m_ = -1.0;
    double prev_air_wind_mag_ = 0.0;

    std::deque<HistoryEntry> history_;
};

} // namespace rocket::fsw
