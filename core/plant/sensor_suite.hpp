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
    icd::SensorPacket sample(uint64_t tick_id, double dt_fsw, const RigidBody6DoF& plant);

    /// Runtime GNSS & Radar dropout injection (live SIL)
    void inject_gnss_dropout(double start_s, double duration_s);
    void inject_radar_dropout(double start_s, double duration_s);

    const Vec3& true_accel_bias() const { return ba_true_; }
    const Vec3& true_gyro_bias() const { return bg_true_; }

private:
    struct TruthHistoryItem {
        double time_s = 0.0;
        Vec3 pos_l = Vec3::Zero();
        Vec3 vel_l = Vec3::Zero();
    };

    icd::SensorConfig cfg_;
    std::mt19937_64 rng_;
    std::normal_distribution<double> normal_{0.0, 1.0};

    Vec3 ba_true_ = Vec3::Zero();
    Vec3 bg_true_ = Vec3::Zero();

    double next_gnss_time_s_ = 0.0;
    double next_radar_time_s_ = 0.0;
    double next_mag_time_s_ = 0.0;

    double runtime_dropout_start_s_ = -1.0;
    double runtime_dropout_end_s_ = -1.0;
    double runtime_radar_dropout_start_s_ = -1.0;
    double runtime_radar_dropout_end_s_ = -1.0;

    std::deque<TruthHistoryItem> gnss_history_;
};

} // namespace rocket::plant
