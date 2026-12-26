#include "sensor_suite.hpp"
#include <cmath>

namespace rocket::plant {

SensorSuite::SensorSuite(const icd::SensorConfig& cfg, uint64_t seed)
    : cfg_(cfg), rng_(seed) {
    if (!cfg_.perfect_sensors) {
        ba_true_ = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.accel_bias_init_std;
        bg_true_ = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.gyro_bias_init_std;
    }
}

void SensorSuite::inject_gnss_dropout(double start_s, double duration_s) {
    runtime_dropout_start_s_ = start_s;
    runtime_dropout_end_s_ = start_s + duration_s;
}

void SensorSuite::inject_radar_dropout(double start_s, double duration_s) {
    runtime_radar_dropout_start_s_ = start_s;
    runtime_radar_dropout_end_s_ = start_s + duration_s;
}

void SensorSuite::record_truth(double time_s, const Vec3& pos_l, const Vec3& vel_l) {
    gnss_history_.push_back(TruthHistoryItem{time_s, pos_l, vel_l});
    // Keep last 1.0 second of truth history for latency interpolation
    while (gnss_history_.size() > 2 && (time_s - gnss_history_.front().time_s) > 1.0) {
        gnss_history_.pop_front();
    }
}

icd::SensorPacket SensorSuite::sample(uint64_t tick_id, double dt_fsw, const RigidBody6DoF& plant) {
    icd::SensorPacket pkt;
    const double t = plant.sim_time_s();
    pkt.tick_id = tick_id;
    pkt.sim_time_s = t;
    pkt.leg_contact_switch = plant.leg_contact_switch();

    const auto& st = plant.state();
    const auto& vp = plant.params();
    const Mat3 R_lb = st.quat_lb.toRotationMatrix();

    // =========================================================================
    // 1. IMU (every FSW tick, 100 Hz)
    //    Specific force at IMU bay = R^T*(a_cg - g) + alpha x r_imu + omega x (omega x r_imu)
    // =========================================================================
    const double z_cg = vp.cg_z_from_nozzle(st.mass_kg);
    const Vec3 r_imu_b(0.0, 0.0, vp.imu_z_m - z_cg);
    const Vec3 f_cg_b = R_lb.transpose() * (plant.accel_cg_l() - plant.gravity_l());
    const Vec3 f_lever_b = plant.alpha_b().cross(r_imu_b)
                         + st.omega_b.cross(st.omega_b.cross(r_imu_b));
    const Vec3 true_accel_imu_b = f_cg_b + f_lever_b;
    const Vec3 true_gyro_b = st.omega_b;

    pkt.imu.timestamp_s = t;
    pkt.imu.valid = true;
    if (cfg_.perfect_sensors) {
        pkt.imu.accel_specific_b = true_accel_imu_b;
        pkt.imu.gyro_b = true_gyro_b;
    } else {
        // Evolve bias random walks
        const double sqrt_dt = std::sqrt(std::max(dt_fsw, 1e-6));
        ba_true_ += Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * (cfg_.accel_bias_rw * sqrt_dt);
        bg_true_ += Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * (cfg_.gyro_bias_rw * sqrt_dt);

        const Vec3 noise_a = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.accel_noise_std;
        const Vec3 noise_g = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.gyro_noise_std;

        pkt.imu.accel_specific_b = true_accel_imu_b + ba_true_ + noise_a;
        pkt.imu.gyro_b = true_gyro_b + bg_true_ + noise_g;
    }

    // =========================================================================
    // 2. GNSS (10 Hz, with realistic latency and dropout support)
    // =========================================================================
    if (t + 1e-9 >= next_gnss_time_s_) {
        next_gnss_time_s_ = t + 1.0 / std::max(cfg_.gnss_rate_hz, 0.1);

        const bool scheduled_out = (cfg_.gnss_dropout_start_s >= 0.0)
                                && (t >= cfg_.gnss_dropout_start_s)
                                && (t <= cfg_.gnss_dropout_start_s + cfg_.gnss_dropout_duration_s);
        const bool runtime_out = (runtime_dropout_start_s_ >= 0.0)
                              && (t >= runtime_dropout_start_s_)
                              && (t <= runtime_dropout_end_s_);

        if (!scheduled_out && !runtime_out) {
            const double latency = cfg_.perfect_sensors ? 0.0 : cfg_.gnss_latency_s;
            const double target_t = std::max(0.0, t - latency);

            Vec3 pos_sample = st.pos_l;
            Vec3 vel_sample = st.vel_l;
            double sample_t = t;
            if (latency > 1e-6 && !gnss_history_.empty()) {
                // Find closest recorded truth state at target_t
                const TruthHistoryItem* best = &gnss_history_.front();
                for (const auto& item : gnss_history_) {
                    if (item.time_s <= target_t) {
                        best = &item;
                    } else {
                        break;
                    }
                }
                pos_sample = best->pos_l;
                vel_sample = best->vel_l;
                sample_t = best->time_s;
            }

            pkt.gnss.timestamp_s = sample_t;
            pkt.gnss.latency_s = t - sample_t;
            pkt.gnss.valid = true;
            if (cfg_.perfect_sensors) {
                pkt.gnss.pos_l = pos_sample;
                pkt.gnss.vel_l = vel_sample;
            } else {
                pkt.gnss.pos_l = pos_sample + Vec3(normal_(rng_), normal_(rng_), normal_(rng_) * 1.3) * cfg_.gnss_pos_noise_std;
                pkt.gnss.vel_l = vel_sample + Vec3(normal_(rng_), normal_(rng_), normal_(rng_) * 1.2) * cfg_.gnss_vel_noise_std;
            }
        }
    }

    // =========================================================================
    // 3. Radar / Laser Altimeter (50 Hz, slant range along -Zb below max range)
    // =========================================================================
    if (t + 1e-9 >= next_radar_time_s_) {
        next_radar_time_s_ = t + 1.0 / std::max(cfg_.radar_rate_hz, 0.1);
        const bool radar_out = (runtime_radar_dropout_start_s_ >= 0.0)
                            && (t >= runtime_radar_dropout_start_s_)
                            && (t <= runtime_radar_dropout_end_s_);
        const Vec3 zb_l = R_lb.col(2);
        const Vec3 nozzle_l = st.pos_l - zb_l * z_cg;
        if (!radar_out && zb_l.z() > 0.35 && nozzle_l.z() >= -0.5) {
            const double slant_range = std::max(0.0, nozzle_l.z()) / zb_l.z();
            if (slant_range <= cfg_.radar_max_range_m) {
                pkt.radar.timestamp_s = t;
                pkt.radar.valid = true;
                if (cfg_.perfect_sensors) {
                    pkt.radar.range_m = slant_range;
                } else {
                    pkt.radar.range_m = std::max(0.0, slant_range + cfg_.radar_bias_m + normal_(rng_) * cfg_.radar_noise_std);
                }
            }
        }
    }

    // =========================================================================
    // 4. Magnetometer (20 Hz, measures local magnetic North +Yl in Body B)
    // =========================================================================
    if (t + 1e-9 >= next_mag_time_s_) {
        next_mag_time_s_ = t + 1.0 / std::max(cfg_.mag_rate_hz, 0.1);
        const Vec3 mag_north_l(0.0, 1.0, 0.0);
        Vec3 mag_b = R_lb.transpose() * mag_north_l;
        if (!cfg_.perfect_sensors) {
            mag_b += Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.mag_noise_std;
            mag_b.normalize();
        }
        pkt.mag.timestamp_s = t;
        pkt.mag.field_dir_b = mag_b;
        pkt.mag.valid = true;
    }

    return pkt;
}

} // namespace rocket::plant
