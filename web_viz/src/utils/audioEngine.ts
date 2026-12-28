import { TelemetryFrame } from '../types';

/**
 * 60 FPS Spatialized Procedural WebAudio Rocket Acoustics Engine:
 * - Zero-click crossfaded brown/pink turbulent engine roar (multi-engine 1-3-1 scaled)
 * - Sub-bass chamber resonance + distance attenuation from active camera
 * - Aerodynamic wind rush driven by dynamic pressure q_bar during high-speed descent
 * - Cold-gas nitrogen RCS high-frequency hiss (roll + pitch/yaw thrusters)
 * - One-shot TEA-TEB ignition crackle, pneumatic leg latch, and damped touchdown impact
 */
export class RocketAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private roarGain: GainNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private rcsGain: GainNode | null = null;
  private aeroGain: GainNode | null = null;
  private aeroFilter: BiquadFilterNode | null = null;

  private enabled = false;
  private volume = 0.65;
  private engineMix = 1.0;
  private aeroMix = 1.0;
  private rcsMix = 1.0;
  private lastLegsContact = 0;
  private lastTeaTeb = 0;
  private lastLegsDeploy = 0;
  private lastSonicBoom = false;
  private lastSimTime = -1;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setMix(engine01: number, aero01: number, rcs01: number): void {
    this.engineMix = Math.max(0, Math.min(1.5, engine01));
    this.aeroMix = Math.max(0, Math.min(1.5, aero01));
    this.rcsMix = Math.max(0, Math.min(1.5, rcs01));
  }

  public playTestTone(): void {
    this.initIfNeeded();
    if (!this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.14);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18 * Math.max(0.2, this.volume), now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public setVolume(vol01: number): void {
    this.volume = Math.max(0, Math.min(1, vol01));
    if (this.enabled && this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0.45 * this.volume, this.ctx.currentTime, 0.06);
    }
  }

  public setEnabled(next: boolean): boolean {
    if (next) {
      this.initIfNeeded();
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.enabled = true;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.45 * this.volume, this.ctx.currentTime, 0.08);
      }
    } else {
      this.enabled = false;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.06);
      }
    }
    return this.enabled;
  }

  private initIfNeeded(): void {
    if (this.ctx) return;
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Seamless crossfaded 3.5-second turbulent brown/pink noise buffer (ZERO loop click!)
    const sampleRate = ctx.sampleRate;
    const xfade = Math.floor(sampleRate * 0.35);
    const length = Math.floor(sampleRate * 3.5);
    const raw = new Float32Array(length + xfade);
    let lastOut = 0;
    for (let i = 0; i < raw.length; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.045 * white) / 1.045;
      raw[i] = lastOut * 3.1;
    }
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      if (i < xfade) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / xfade);
        data[i] = raw[i] * w + raw[length + i] * (1 - w);
      } else {
        data[i] = raw[i];
      }
    }

    // 1. Engine main roar path
    const roarSrc = ctx.createBufferSource();
    roarSrc.buffer = buffer;
    roarSrc.loop = true;

    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.value = 240;
    roarFilter.Q.value = 1.15;

    const roarGain = ctx.createGain();
    roarGain.gain.value = 0;

    roarSrc.connect(roarFilter);
    roarFilter.connect(roarGain);
    roarGain.connect(master);
    roarSrc.start();

    this.roarFilter = roarFilter;
    this.roarGain = roarGain;

    // 2. Sub-bass resonant engine chamber rumble (38–72 Hz)
    const subOsc = ctx.createOscillator();
    subOsc.type = 'triangle';
    subOsc.frequency.value = 46;
    const subGain = ctx.createGain();
    subGain.gain.value = 0;
    subOsc.connect(subGain);
    subGain.connect(master);
    subOsc.start();
    this.subOsc = subOsc;
    this.subGain = subGain;

    // 3. Aerodynamic wind-rush layer (driven by dynamic pressure q_pa)
    const aeroSrc = ctx.createBufferSource();
    aeroSrc.buffer = buffer;
    aeroSrc.loop = true;

    const aeroFilter = ctx.createBiquadFilter();
    aeroFilter.type = 'bandpass';
    aeroFilter.frequency.value = 420;
    aeroFilter.Q.value = 0.85;

    const aeroGain = ctx.createGain();
    aeroGain.gain.value = 0;

    aeroSrc.connect(aeroFilter);
    aeroFilter.connect(aeroGain);
    aeroGain.connect(master);
    aeroSrc.start();

    this.aeroFilter = aeroFilter;
    this.aeroGain = aeroGain;

    // 4. Cold-gas nitrogen RCS hiss path (bandpass white noise)
    const rcsBuffer = ctx.createBuffer(1, sampleRate * 2, sampleRate);
    const rcsData = rcsBuffer.getChannelData(0);
    for (let i = 0; i < rcsData.length; i++) {
      rcsData[i] = Math.random() * 2 - 1;
    }
    const rcsSrc = ctx.createBufferSource();
    rcsSrc.buffer = rcsBuffer;
    rcsSrc.loop = true;

    const rcsFilter = ctx.createBiquadFilter();
    rcsFilter.type = 'bandpass';
    rcsFilter.frequency.value = 3300;
    rcsFilter.Q.value = 1.3;

    const rcsGain = ctx.createGain();
    rcsGain.gain.value = 0;

    rcsSrc.connect(rcsFilter);
    rcsFilter.connect(rcsGain);
    rcsGain.connect(master);
    rcsSrc.start();
    this.rcsGain = rcsGain;
  }

  public updateFrame(frame: TelemetryFrame | null, cameraDistanceM: number, playing: boolean): void {
    if (
      !this.ctx ||
      !this.enabled ||
      !this.roarGain ||
      !this.roarFilter ||
      !this.subGain ||
      !this.subOsc ||
      !this.rcsGain ||
      !this.aeroGain ||
      !this.aeroFilter
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!playing || !frame) {
      this.roarGain.gain.setTargetAtTime(0, now, 0.08);
      this.subGain.gain.setTargetAtTime(0, now, 0.08);
      this.rcsGain.gain.setTargetAtTime(0, now, 0.06);
      this.aeroGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    // Reset one-shot latches on flight restart or backward replay scrub
    if (this.lastSimTime >= 0 && frame.t < this.lastSimTime - 0.5) {
      this.lastSonicBoom = false;
      this.lastLegsContact = 0;
      this.lastTeaTeb = 0;
      this.lastLegsDeploy = 0;
    }
    this.lastSimTime = frame.t;

    // Distance-based acoustic attenuation (loudest on nozzle/onboard, mellow at 800m+)
    const distAtten = 1.0 / (1.0 + Math.max(0, cameraDistanceM - 35) * 0.0022);
    const agl = frame.truth.agl;
    const mach = frame.truth.mach;
    const throttle = frame.truth.throttle;
    const engMask = frame.truth.eng_mask ?? (throttle > 0.02 ? 1 : 0);
    const outerLit = ((engMask & (1 << 1)) !== 0 ? 1 : 0) + ((engMask & (1 << 5)) !== 0 ? 1 : 0);
    const multiBoost = 1.0 + outerLit * 0.32;

    // Supersonic Retropropulsion (SRP) bow-shock rumble during Entry Burn (Mach > 1 + burn)
    const isSrp = throttle > 0.08 && mach > 1.0;
    const srpBoost = isSrp ? 1.28 : 1.0;

    // Ground impingement acoustic reflection crackle boost near deck (AGL < 90 m)
    const groundBoost = 1.0 + Math.max(0, 1 - agl / 90) * 0.8;
    const activeTh = throttle > 0.02 ? Math.min(1, throttle) : 0;

    this.roarGain.gain.setTargetAtTime(
      Math.min(1.22, activeTh * 0.68 * groundBoost * multiBoost * srpBoost * distAtten * this.engineMix),
      now,
      0.04
    );
    this.roarFilter.frequency.setTargetAtTime(
      (165 + activeTh * 540 * groundBoost + (isSrp ? 340 : 0)) * (0.65 + 0.35 * distAtten),
      now,
      0.05
    );
    this.subGain.gain.setTargetAtTime(
      activeTh * 0.25 * multiBoost * srpBoost * distAtten * this.engineMix,
      now,
      0.05
    );
    this.subOsc.frequency.setTargetAtTime(40 + activeTh * 24 + outerLit * 5 + (isSrp ? 10 : 0), now, 0.06);

    // Aerodynamic wind rush + Transonic Max-Q Buffet driven by dynamic pressure q_pa & Mach
    const qNorm = Math.min(1, Math.max(0, (frame.truth.q_pa - 80) / 14000));
    const transonicBuffet = Math.exp(-Math.pow((mach - 1.0) / 0.16, 2)) * Math.min(1, frame.truth.q_pa / 12000);
    const buffetMod = 1.0 + transonicBuffet * (0.45 + 0.28 * Math.sin(now * 34.0));
    this.aeroGain.gain.setTargetAtTime(
      Math.min(0.46, (qNorm * 0.28 + transonicBuffet * 0.16) * buffetMod * (0.5 + 0.5 * distAtten) * this.aeroMix),
      now,
      0.06
    );
    this.aeroFilter.frequency.setTargetAtTime(240 + qNorm * 980 - transonicBuffet * 160, now, 0.07);

    // Iconic Falcon 9 Double Sonic Boom N-Wave when breaking back through Mach 1.0!
    const sonicBoomNow = Boolean(frame.truth.sonic_boom);
    if (sonicBoomNow && !this.lastSonicBoom && this.aeroMix > 0.02) {
      const boomStrength = Math.min(1.25, Math.max(0.55, (frame.truth.boom_pa ?? 120) / 110));
      this.triggerSonicBoom(boomStrength * (0.45 + 0.55 * distAtten) * this.aeroMix);
    }
    this.lastSonicBoom = sonicBoomNow;

    // Cold-gas nitrogen RCS hiss (roll + coast pitch/yaw thrusters)
    const rcsRoll = Math.abs(frame.truth.rcs_nm);
    const rcsXY = frame.truth.rcs_xy_nm ? Math.hypot(frame.truth.rcs_xy_nm[0], frame.truth.rcs_xy_nm[1]) : 0;
    const rcsTotal = rcsRoll + rcsXY * 0.4;
    const rcsLevel = rcsTotal > 350 ? Math.min(0.18, (rcsTotal / 12000) * 0.18) * distAtten * this.rcsMix : 0;
    this.rcsGain.gain.setTargetAtTime(rcsLevel, now, 0.03);

    // One-shot TEA-TEB ignition pop
    const teaTeb = frame.truth.tea_teb ?? 0;
    if (teaTeb > 0.45 && this.lastTeaTeb <= 0.45 && this.engineMix > 0.02) {
      this.triggerIgnitionPop(distAtten * this.engineMix);
    }
    this.lastTeaTeb = teaTeb;

    // One-shot pneumatic leg lock clunk
    const legs = frame.truth.legs;
    if (legs >= 0.98 && this.lastLegsDeploy < 0.98 && this.lastLegsDeploy > 0.2 && this.rcsMix > 0.02) {
      this.triggerLegLatch(distAtten * this.rcsMix);
    }
    this.lastLegsDeploy = legs;

    // One-shot touchdown mechanical thud scaled by impact energy
    const legsContact = frame.truth.legs_contact;
    if (legsContact > 0 && this.lastLegsContact === 0 && this.rcsMix > 0.02) {
      const impactIntensity = Math.min(1.2, Math.max(0.35, Math.abs(frame.truth.vel[2]) / 2.2));
      this.triggerTouchdownThud(impactIntensity * distAtten * this.rcsMix);
    }
    this.lastLegsContact = legsContact;
  }

  /**
   * Authentic Falcon 9 Double Sonic Boom (bow-shock + aft-shock N-wave, ~155 ms separation)
   */
  private triggerSonicBoom(intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const now = ctx.currentTime;
    const pulses = [0.0, 0.155];
    for (let idx = 0; idx < pulses.length; idx++) {
      const t0 = now + pulses[idx];
      const scale = idx === 0 ? intensity : intensity * 0.82;

      // 1) Deep sub-bass N-wave pressure thump (64 Hz -> 16 Hz)
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(64, t0);
      osc.frequency.exponentialRampToValueAtTime(16, t0 + 0.26);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.85 * scale, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + 0.36);

      // 2) Short filtered shockwave crack burst
      const crackLen = Math.floor(ctx.sampleRate * 0.14);
      const buf = ctx.createBuffer(1, crackLen, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < crackLen; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.032));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(680, t0);
      lp.frequency.exponentialRampToValueAtTime(95, t0 + 0.13);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.62 * scale, t0);
      ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
      src.connect(lp);
      lp.connect(ng);
      ng.connect(master);
      src.start(t0);
    }
  }

  private triggerIgnitionPop(atten: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.18);
    g.gain.setValueAtTime(0.42 * atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  private triggerLegLatch(atten: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.09);
    g.gain.setValueAtTime(0.28 * atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  private triggerTouchdownThud(intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.28);
    g.gain.setValueAtTime(0.6 * intensity, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
