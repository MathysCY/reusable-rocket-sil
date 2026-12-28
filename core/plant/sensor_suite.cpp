#include "sensor_suite.hpp"
#include <cmath>

namespace rocket::plant {

SensorSuite::SensorSuite(const icd::SensorConfig& cfg, uint64_t seed)
    : cfg_(cfg), rng_(seed), aux_rng_(seed ^ 0xA17DA7A5ULL) {
    if (!cfg_.perfect_sensors) {
        ba_true_ = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.accel_bias_init_std;
        bg_true_ = Vec3(normal_(rng_), normal_(rng_), normal_(rng_)) * cfg_.gyro_bias_init_std;

        // Phase 3A: Deterministic IMU 3x3 scale-factor & axis non-orthogonality calibration errors
        if (cfg_.enable_high_fidelity_sensors) {
            auto build_imu_matrix = [&](double sf_ppm, double misalign_deg) {
                Mat3 M = Mat3::Identity();
                const double sf_sig = std::max(0.0, sf_ppm) * 1e-6;
                const double mis_sig = std::max(0.0, misalign_deg) * kDeg2Rad;
                for (int r = 0; r < 3; ++r) {
                    for (int c = 0; c < 3; ++c) {
                        const double draw = clamp(normal_(aux_rng_), -3.0, 3.0);
                        if (r == c) {
                            M(r, c) = 1.0 + draw * sf_sig;
                        } else {
                            M(r, c) = draw * mis_sig;
                        }
                    }
                }
                return M;
            };
            imu_accel_M_ = build_imu_matrix(cfg_.imu_scale_factor_ppm, cfg_.imu_misalign_deg);
            imu_gyro_M_ = build_imu_matrix(cfg_.imu_scale_factor_ppm, cfg_.imu_misalign_deg);
        }

        // Channel 0 mirrors primary IMU exactly; Channels 1 & 2 get independent biases & calibration matrices
        ba_tmr_[0] = ba_true_;
        bg_tmr_[0] = bg_true_;
        imu_accel_M_tmr_[0] = imu_accel_M_;
        imu_gyro_M_tmr_[0] = imu_gyro_M_;
        for (int ch = 1; ch < 3; ++ch) {
            ba_tmr_[ch] = Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * cfg_.accel_bias_init_std;
            bg_tmr_[ch] = Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * cfg_.gyro_bias_init_std;
            if (cfg_.enable_high_fidelity_sensors) {
                auto build_ch_M = [&](double sf_ppm, double misalign_deg) {
                    Mat3 M = Mat3::Identity();
                    const double sf_sig = std::max(0.0, sf_ppm) * 1e-6;
                    const double mis_sig = std::max(0.0, misalign_deg) * kDeg2Rad;
                    for (int r = 0; r < 3; ++r) {
                        for (int c = 0; c < 3; ++c) {
                            const double draw = clamp(normal_(aux_rng_), -3.0, 3.0);
                            M(r, c) = (r == c) ? (1.0 + draw * sf_sig) : (draw * mis_sig);
                        }
                    }
                    return M;
                };
                imu_accel_M_tmr_[ch] = build_ch_M(cfg_.imu_scale_factor_ppm, cfg_.imu_misalign_deg);
                imu_gyro_M_tmr_[ch] = build_ch_M(cfg_.imu_scale_factor_ppm, cfg_.imu_misalign_deg);
            }
        }
    }
}

void SensorSuite::inject_imu_fault(int channel_idx, int fault_type) {
    if (channel_idx < 0 || channel_idx >= 3) return;
    imu_fault_mode_[channel_idx] = std::clamp(fault_type, 0, 2);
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

icd::SensorPacket SensorSuite::sample(uint64_t tick_id,
                                      double dt_fsw,
                                      const RigidBody6DoF& plant,
                                      const Vec3& target_pad_l) {
    icd::SensorPacket pkt;
    const double t = plant.sim_time_s();
    pkt.tick_id = tick_id;
    pkt.sim_time_s = t;
    pkt.leg_contact_switch = plant.leg_contact_switch();

    // Propulsion FADEC health telemetry, LVDT fin position & hydraulic pressure transducers
    pkt.engine_health_mask = plant.engine_health_mask();
    pkt.chamber_pressure_ratio = plant.thrust_scale();
    pkt.grid_fin_pos_valid = plant.params().has_grid_fins;
    const auto& true_fins = plant.actual_grid_fins_rad();
    for (int i = 0; i < 4; ++i) {
        const double lvdt_noise = cfg_.perfect_sensors ? 0.0 : (normal_(aux_rng_) * (0.12 * kDeg2Rad));
        pkt.grid_fin_pos_meas_rad[i] = true_fins[i] + lvdt_noise;
    }
    pkt.hyd_pressure_meas_bar = cfg_.perfect_sensors
        ? plant.hyd_pressure_bar()
        : std::max(0.0, plant.hyd_pressure_bar() + normal_(aux_rng_) * 1.2);

    const auto& deck = plant.deck_state();
    if (deck.active && plant.sea_config().deck_motion_feedforward) {
        pkt.deck_link_valid = true;
        pkt.deck_heave_m = deck.heave_m;
        pkt.deck_heave_vel_m_s = deck.heave_vel_m_s;
        pkt.deck_pitch_rad = deck.pitch_rad;
        pkt.deck_roll_rad = deck.roll_rad;
    }

    const auto& st = plant.state();
    const auto& vp = plant.params();
    const Mat3 R_lb = st.quat_lb.toRotationMatrix();
    pkt.leg_deploy_progress = plant.leg_deploy_progress();

    // =========================================================================
    // 1. IMU (every FSW tick, 100 Hz)
    //    Specific force at IMU bay = R^T*(a_cg - g) + alpha x r_imu + omega x (omega x r_imu)
    // =========================================================================
    const double z_cg = vp.cg_z_from_nozzle(st.mass_kg, pkt.leg_deploy_progress);
    const Vec3 r_imu_b(0.0, 0.0, vp.imu_z_m - z_cg);
    const Vec3 f_cg_b = R_lb.transpose() * plant.specific_force_l();
    const Vec3 f_lever_b = plant.alpha_b().cross(r_imu_b)
                         + st.omega_b.cross(st.omega_b.cross(r_imu_b));
    const Vec3 true_accel_imu_b = f_cg_b + f_lever_b;
    const Vec3 true_gyro_b = st.omega_b + plant.flex_imu_gyro_coupling_b();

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

        pkt.imu.accel_specific_b = imu_accel_M_ * true_accel_imu_b + ba_true_ + noise_a;
        pkt.imu.gyro_b = imu_gyro_M_ * true_gyro_b + bg_true_ + noise_g;
    }

    // 1b. Populate 3 independent TMR IMU channels (A=0, B=1, C=2) with per-channel fault injection
    pkt.imu_tmr_populated = true;
    const double sqrt_dt_tmr = std::sqrt(std::max(dt_fsw, 1e-6));
    for (int ch = 0; ch < 3; ++ch) {
        icd::ImuMeasurement m;
        m.timestamp_s = t;
        m.valid = true;
        if (ch == 0) {
            m.accel_specific_b = pkt.imu.accel_specific_b;
            m.gyro_b = pkt.imu.gyro_b;
        } else if (cfg_.perfect_sensors) {
            m.accel_specific_b = true_accel_imu_b;
            m.gyro_b = true_gyro_b;
        } else {
            ba_tmr_[ch] += Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * (cfg_.accel_bias_rw * sqrt_dt_tmr);
            bg_tmr_[ch] += Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * (cfg_.gyro_bias_rw * sqrt_dt_tmr);
            const Vec3 na = Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * cfg_.accel_noise_std;
            const Vec3 ng = Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * cfg_.gyro_noise_std;
            m.accel_specific_b = imu_accel_M_tmr_[ch] * true_accel_imu_b + ba_tmr_[ch] + na;
            m.gyro_b = imu_gyro_M_tmr_[ch] * true_gyro_b + bg_tmr_[ch] + ng;
        }

        // Apply injected hardware fault on this IMU channel (works even in deterministic unit tests!)
        if (imu_fault_mode_[ch] == 1) {
            // Violent accelerometer runaway step + gyro saturation bias
            m.accel_specific_b += Vec3(14.0, -11.5, 9.5);
            m.gyro_b += Vec3(0.35, -0.28, 0.22);
        } else if (imu_fault_mode_[ch] == 2 && has_last_imu_tmr_[ch]) {
            // Frozen / stuck IMU bus channel
            m.accel_specific_b = last_imu_tmr_[ch].accel_specific_b;
            m.gyro_b = last_imu_tmr_[ch].gyro_b;
        }

        last_imu_tmr_[ch] = m;
        has_last_imu_tmr_[ch] = true;
        pkt.imu_tmr[ch] = m;
    }
    // Keep pkt.imu mirrored to channel 0 (note: FSW TMR voter reads pkt.imu_tmr when populated!)
    pkt.imu = pkt.imu_tmr[0];

    // =========================================================================
    // 2. GNSS (10 Hz, with realistic latency, dropouts & supersonic RF/plasma blackout)
    // =========================================================================
    const auto& aero_cur = plant.last_aero();
    const bool plasma_now = (!cfg_.perfect_sensors && cfg_.enable_high_fidelity_sensors &&
                             cfg_.enable_plasma_blackout && aero_cur.mach > 3.6 &&
                             (aero_cur.dynamic_pressure_pa > 22000.0 || aero_cur.heat_flux_kw_m2 > 150.0));
    last_plasma_blackout_ = plasma_now;

    if (t + 1e-9 >= next_gnss_time_s_) {
        next_gnss_time_s_ = t + 1.0 / std::max(cfg_.gnss_rate_hz, 0.1);

        const bool scheduled_out = (cfg_.gnss_dropout_start_s >= 0.0)
                                && (t >= cfg_.gnss_dropout_start_s)
                                && (t <= cfg_.gnss_dropout_start_s + cfg_.gnss_dropout_duration_s);
        const bool runtime_out = (runtime_dropout_start_s_ >= 0.0)
                              && (t >= runtime_dropout_start_s_)
                              && (t <= runtime_dropout_end_s_);

        if (!scheduled_out && !runtime_out && !plasma_now) {
            const double latency = cfg_.perfect_sensors ? 0.0 : cfg_.gnss_latency_s;
            const double target_t = std::max(0.0, t - latency);

            Vec3 pos_sample = st.pos_l;
            Vec3 vel_sample = st.vel_l;
            double sample_t = t;
            if (latency > 1e-6 && !gnss_history_.empty()) {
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
    // 3. Radar / Laser Altimeter (50 Hz, slant range along -Zb to local surface/deck)
    // =========================================================================
    if (t + 1e-9 >= next_radar_time_s_) {
        next_radar_time_s_ = t + 1.0 / std::max(cfg_.radar_rate_hz, 0.1);
        const bool radar_out = (runtime_radar_dropout_start_s_ >= 0.0)
                            && (t >= runtime_radar_dropout_start_s_)
                            && (t <= runtime_radar_dropout_end_s_);
        const Vec3 zb_l = R_lb.col(2);
        const Vec3 nozzle_l = st.pos_l - zb_l * z_cg;
        if (!radar_out && zb_l.z() > 0.35) {
            // Intersect -Zb beam with instantaneous deck/surface plane
            const double approx_range = std::max(0.0, nozzle_l.z()) / zb_l.z();
            const Vec3 hit_pt = nozzle_l - zb_l * approx_range;
            double surf_z = 0.0, surf_vz = 0.0;
            bool on_deck = true;
            deck.surface_at(hit_pt.x(), hit_pt.y(), surf_z, surf_vz, on_deck);

            const double dz_surf = nozzle_l.z() - surf_z;
            if (dz_surf >= -0.5) {
                const double slant_range = std::max(0.0, dz_surf) / zb_l.z();
                if (slant_range <= cfg_.radar_max_range_m) {
                    pkt.radar.timestamp_s = t;
                    pkt.radar.valid = true;
                    if (cfg_.perfect_sensors) {
                        pkt.radar.range_m = slant_range;
                        last_radar_plume_noise_m_ = 0.0;
                    } else {
                        double plume_err = 0.0;
                        if (cfg_.enable_high_fidelity_sensors && cfg_.enable_radar_plume_interference &&
                            plant.actual_throttle() > 0.12 && slant_range < 180.0) {
                            // Count active lit engines to scale plume ionized plasma/dust density
                            uint16_t mask = plant.active_engines_mask();
                            int lit_cnt = 0;
                            for (int b = 0; b < 9; ++b) {
                                if (mask & (1u << b)) lit_cnt++;
                            }
                            const double prox = clamp((180.0 - slant_range) / 160.0, 0.0, 1.0);
                            const double plume_fac = prox * clamp(plant.actual_throttle(), 0.0, 1.0) *
                                                     (1.0 + 0.35 * static_cast<double>(std::max(0, lit_cnt - 1)));
                            // Multipath slight positive bias + broadband ionized plume jitter
                            plume_err = 0.05 * plume_fac + normal_(aux_rng_) * (0.14 * plume_fac);
                            // Occasional bounded multipath spike (1.2% chance at high thrust near deck)
                            if (plume_fac > 0.35 && uniform_(aux_rng_) < 0.012) {
                                plume_err += (0.45 + 0.85 * uniform_(aux_rng_)) * plume_fac;
                            }
                        }
                        last_radar_plume_noise_m_ = plume_err;
                        pkt.radar.range_m = std::max(0.0, slant_range + cfg_.radar_bias_m +
                                                          normal_(rng_) * cfg_.radar_noise_std + plume_err);
                    }
                } else {
                    last_radar_plume_noise_m_ = 0.0;
                }
            }
        } else {
            last_radar_plume_noise_m_ = 0.0;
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

    // =========================================================================
    // 5. Optical Terrain-Relative Navigation (TRN Pad-Lock Vision Camera, 10 Hz)
    //    Locks onto ASDS 'X' or LZ-1 pad markings below 1400 m AGL; works during GPS blackout!
    // =========================================================================
    if (cfg_.enable_trn && t + 1e-9 >= next_trn_time_s_) {
        next_trn_time_s_ = t + 1.0 / std::max(cfg_.trn_rate_hz, 0.5);
        const Vec3 zb_l = R_lb.col(2);
        const double z_agl = std::max(0.0, st.pos_l.z() - z_cg);
        const double horiz_dist = std::hypot(st.pos_l.x() - target_pad_l.x(), st.pos_l.y() - target_pad_l.y());
        const bool in_fov = (zb_l.z() > 0.65) && (z_agl >= 16.0) && (z_agl <= cfg_.trn_max_alt_m) &&
                            (horiz_dist <= 0.85 * z_agl + 45.0);
        // Dust/plume occlusion very close to deck under heavy thrust
        const bool clear_view = (z_agl > 45.0) || (plant.actual_throttle() < 0.72);
        if (in_fov && clear_view) {
            const double sigma_xy = cfg_.perfect_sensors
                ? 0.05
                : (cfg_.trn_pos_noise_base_m + 0.00065 * z_agl);
            pkt.trn.timestamp_s = t;
            pkt.trn.sigma_xy_m = sigma_xy;
            pkt.trn.valid = true;
            if (cfg_.perfect_sensors) {
                pkt.trn.pos_xy_l = Vec2(st.pos_l.x(), st.pos_l.y());
            } else {
                pkt.trn.pos_xy_l = Vec2(st.pos_l.x() + normal_(aux_rng_) * sigma_xy,
                                        st.pos_l.y() + normal_(aux_rng_) * sigma_xy);
            }
        }
    }

    // =========================================================================
    // 6. Pitot-Static / Air-Data Sensor (50 Hz, plume-invalidated during supersonic retro-burn)
    // =========================================================================
    if (cfg_.enable_air_data && t + 1e-9 >= next_air_data_time_s_) {
        next_air_data_time_s_ = t + 1.0 / 50.0;
        const auto& atmo = plant.last_atmo();
        const auto& aero = plant.last_aero();
        const bool plume_corrupted = (plant.actual_throttle() > 0.10 && aero.mach > 0.80);
        if (!plume_corrupted && aero.dynamic_pressure_pa > 20.0) {
            pkt.air_data.timestamp_s = t;
            pkt.air_data.valid = true;
            pkt.air_data.p_atm_pa = atmo.pressure_pa;
            pkt.air_data.rho_kg_m3 = atmo.density_kg_m3;
            const Vec3 v_air_true = st.vel_l - plant.last_wind_l();
            if (cfg_.perfect_sensors) {
                pkt.air_data.q_pa = aero.dynamic_pressure_pa;
                pkt.air_data.mach = aero.mach;
                pkt.air_data.v_air_l = v_air_true;
            } else {
                pkt.air_data.q_pa = std::max(0.0, aero.dynamic_pressure_pa + normal_(aux_rng_) * cfg_.air_data_q_noise_pa);
                pkt.air_data.mach = std::max(0.0, aero.mach + normal_(aux_rng_) * 0.008);
                pkt.air_data.v_air_l = v_air_true + Vec3(normal_(aux_rng_), normal_(aux_rng_), normal_(aux_rng_)) * 0.45;
            }
        }
    }

    return pkt;
}

} // namespace rocket::plant
