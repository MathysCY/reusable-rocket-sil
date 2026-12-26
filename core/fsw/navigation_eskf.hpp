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
    bool gnss_healthy = true;
    double time_since_gnss_s = 0.0;
    double time_s = 0.0;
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
                 const icd::ActuatorCommand& last_cmd);

    /// Fuse delayed GNSS position/velocity measurement (with strapdown latency compensation)
    void update_gnss(const icd::GnssMeasurement& gnss);

    /// Fuse 1D Radar/Laser slant range altimeter
    void update_radar(const icd::RadarMeasurement& radar);

    /// Fuse 3D Magnetometer heading reference
    void update_mag(const icd::MagMeasurement& mag);

    const NavState& state() const { return state_; }
    const Mat15& covariance() const { return P_; }

    /// Compute Normalized Estimation Error Squared (position 3-DoF) for offline verification
    double compute_pos_nees(const Vec3& true_pos_l) const;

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
    double est_throttle_ = 0.0;
    int gnss_updates_count_ = 0;

    std::deque<HistoryEntry> history_;
};

} // namespace rocket::fsw
