/**
 * Real-time procedural WebAudio rocket acoustics synthesizer:
 * - Low-frequency sub-bass rocket rumble + shaped turbulent roar modulated by throttle & AGL
 * - Cold-gas nitrogen RCS high-frequency hiss bursts
 * - One-shot damped mechanical touchdown thud
 */
export class RocketAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private roarGain: GainNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private rcsGain: GainNode | null = null;
  private enabled = false;
  private lastLegsContact = 0;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean): boolean {
    if (next) {
      this.initIfNeeded();
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.enabled = true;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.32, this.ctx.currentTime, 0.08);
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
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Generate 3-second seamless brown/pink turbulent noise buffer
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 3;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.04 * white) / 1.04;
      data[i] = lastOut * 3.2;
    }

    // Engine main roar path
    const roarSrc = ctx.createBufferSource();
    roarSrc.buffer = buffer;
    roarSrc.loop = true;

    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.value = 240;
    roarFilter.Q.value = 1.2;

    const roarGain = ctx.createGain();
    roarGain.gain.value = 0;

    roarSrc.connect(roarFilter);
    roarFilter.connect(roarGain);
    roarGain.connect(master);
    roarSrc.start();

    this.roarFilter = roarFilter;
    this.roarGain = roarGain;

    // Sub-bass resonant engine chamber rumble (42–68 Hz)
    const subOsc = ctx.createOscillator();
    subOsc.type = 'triangle';
    subOsc.frequency.value = 48;
    const subGain = ctx.createGain();
    subGain.gain.value = 0;
    subOsc.connect(subGain);
    subGain.connect(master);
    subOsc.start();
    this.subOsc = subOsc;
    this.subGain = subGain;

    // Cold-gas nitrogen RCS hiss path (highpass white noise)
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
    rcsFilter.frequency.value = 3400;
    rcsFilter.Q.value = 1.4;

    const rcsGain = ctx.createGain();
    rcsGain.gain.value = 0;

    rcsSrc.connect(rcsFilter);
    rcsFilter.connect(rcsGain);
    rcsGain.connect(master);
    rcsSrc.start();
    this.rcsGain = rcsGain;
  }

  public update(throttle: number, agl: number, rcsNm: number, legsContact: number, playing: boolean): void {
    if (!this.ctx || !this.enabled || !this.roarGain || !this.roarFilter || !this.subGain || !this.subOsc || !this.rcsGain) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!playing) {
      this.roarGain.gain.setTargetAtTime(0, now, 0.08);
      this.subGain.gain.setTargetAtTime(0, now, 0.08);
      this.rcsGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    // Ground reflection crackle boost near deck (AGL < 80 m)
    const groundBoost = 1.0 + Math.max(0, 1 - agl / 80) * 0.75;
    const activeTh = throttle > 0.02 ? Math.min(1, throttle) : 0;

    this.roarGain.gain.setTargetAtTime(activeTh * 0.72 * groundBoost, now, 0.06);
    this.roarFilter.frequency.setTargetAtTime(160 + activeTh * 480 * groundBoost, now, 0.08);
    this.subGain.gain.setTargetAtTime(activeTh * 0.24, now, 0.06);
    this.subOsc.frequency.setTargetAtTime(42 + activeTh * 26, now, 0.08);

    const rcsLevel = Math.abs(rcsNm) > 450 ? Math.min(0.16, (Math.abs(rcsNm) / 4500) * 0.16) : 0;
    this.rcsGain.gain.setTargetAtTime(rcsLevel, now, 0.04);

    // One-shot touchdown mechanical thump on initial leg contact
    if (legsContact > 0 && this.lastLegsContact === 0) {
      this.triggerTouchdownThud();
    }
    this.lastLegsContact = legsContact;
  }

  private triggerTouchdownThud(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(105, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.26);
    g.gain.setValueAtTime(0.55, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
