#pragma once

#include "icd_packets.hpp"
#include "rigid_body_6dof.hpp"
#include <deque>
#include <random>

namespace rocket::plant {

class SensorSuite {
public:
    SensorSuite(const icd::SensorConfig& cfg, uint64_t seed = 54321);

    /// Record truth history at plant rate (for delayed GNSS sampling)
    void record_truth(double time_s, const Vec3& pos_l, const Vec3& vel_l);

    /// Sample asynchronous sensors at the FSW tick rate and emit strict ICD SensorPacket
    icd::SensorPacket sample(uint64_t tick_id,
                             double dt_fsw,
                             const RigidBody6DoF& plant,
                             const Vec3& target_pad_l = Vec3::Zero());

    /// Runtime GNSS, Radar & TMR IMU channel fault injection (live SIL)
    void inject_gnss_dropout(double start_s, double duration_s);
    void inject_radar_dropout(double start_s, double duration_s);
    /// fault_type: 0=clear, 1=bias step/runaway, 2=frozen output
    void inject_imu_fault(int channel_idx, int fault_type = 1);

    const Vec3& true_accel_bias() const { return ba_true_; }
    const Vec3& true_gyro_bias() const { return bg_true_; }
    bool last_plasma_blackout() const { return last_plasma_blackout_; }
    double last_radar_plume_noise_m() const { return last_radar_plume_noise_m_; }
    const Mat3& imu_accel_matrix() const { return imu_accel_M_; }
    const Mat3& imu_gyro_matrix() const { return imu_gyro_M_; }

private:
    struct TruthHistoryItem {
        double time_s = 0.0;
        Vec3 pos_l = Vec3::Zero();
        Vec3 vel_l = Vec3::Zero();
    };

    icd::SensorConfig cfg_;
    std::mt19937_64 rng_;
    std::mt19937_64 aux_rng_;
    std::normal_distribution<double> normal_{0.0, 1.0};
    std::uniform_real_distribution<double> uniform_{0.0, 1.0};

    Vec3 ba_true_ = Vec3::Zero();
    Vec3 bg_true_ = Vec3::Zero();
    Mat3 imu_accel_M_ = Mat3::Identity();
    Mat3 imu_gyro_M_ = Mat3::Identity();

    // Phase 3B: Independent TMR channels B (idx 1) and C (idx 2) + fault states
    std::array<Vec3, 3> ba_tmr_ = {Vec3::Zero(), Vec3::Zero(), Vec3::Zero()};
    std::array<Vec3, 3> bg_tmr_ = {Vec3::Zero(), Vec3::Zero(), Vec3::Zero()};
    std::array<Mat3, 3> imu_accel_M_tmr_ = {Mat3::Identity(), Mat3::Identity(), Mat3::Identity()};
    std::array<Mat3, 3> imu_gyro_M_tmr_ = {Mat3::Identity(), Mat3::Identity(), Mat3::Identity()};
    std::array<int, 3> imu_fault_mode_ = {0, 0, 0}; // 0=ok, 1=step/drift, 2=frozen
    std::array<icd::ImuMeasurement, 3> last_imu_tmr_;
    std::array<bool, 3> has_last_imu_tmr_ = {false, false, false};

    bool last_plasma_blackout_ = false;
    double last_radar_plume_noise_m_ = 0.0;

    double next_gnss_time_s_ = 0.0;
    double next_radar_time_s_ = 0.0;
    double next_mag_time_s_ = 0.0;
    double next_trn_time_s_ = 0.0;
    double next_air_data_time_s_ = 0.0;

    double runtime_dropout_start_s_ = -1.0;
    double runtime_dropout_end_s_ = -1.0;
    double runtime_radar_dropout_start_s_ = -1.0;
    double runtime_radar_dropout_end_s_ = -1.0;

    std::deque<TruthHistoryItem> gnss_history_;
};

} // namespace rocket::plant
