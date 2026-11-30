const MIN_CLICK_INTERVAL_MS = 28;

export class TypewriterSoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private volume = 50; // 0..100
  private lastClickMs = 0;

  setVolume(nextVolume: number): void {
    this.volume = Math.max(0, Math.min(100, Math.round(nextVolume)));
  }

  getVolume(): number {
    return this.volume;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.noiseBuffer && this.ctx) {
      const length = Math.max(1, Math.floor(this.ctx.sampleRate * 0.035));
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
      }
      this.noiseBuffer = buffer;
    }

    return this.ctx;
  }

  unlock(): void {
    if (this.volume <= 0) return;
    this.ensureContext();
  }

  playKeyClick(char?: string, blockType?: string | null): void {
    if (this.volume <= 0) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastClickMs < MIN_CLICK_INTERVAL_MS) {
      return;
    }
    this.lastClickMs = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    try {
      const now = ctx.currentTime;
      const gainLevel = (this.volume / 100) * 0.24;
      const isSpaceOrBreak = char === ' ' || char === '\n';
      const isCode = blockType === 'codeBlock';
      const jitter = 0.92 + Math.random() * 0.16;

      // 1. Crisp keycap click transient (filtered noise burst)
      const noiseSource = ctx.createBufferSource();
      noiseSource.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(
        (isSpaceOrBreak ? 1350 : isCode ? 2600 : 2200) * jitter,
        now
      );
      filter.Q.setValueAtTime(isSpaceOrBreak ? 1.4 : 2.1, now);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(gainLevel * (isSpaceOrBreak ? 0.7 : 0.95), now);
      noiseGain.gain.exponentialRampToValueAtTime(0.0008, now + (isSpaceOrBreak ? 0.028 : 0.02));

      noiseSource.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      noiseSource.start(now);
      noiseSource.stop(now + 0.032);

      // 2. Subtle switch bottom-out thump
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const startFreq = (isSpaceOrBreak ? 145 : isCode ? 210 : 185) * jitter;
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(65, now + 0.02);

      const thumpGain = ctx.createGain();
      thumpGain.gain.setValueAtTime(gainLevel * (isSpaceOrBreak ? 0.65 : 0.42), now);
      thumpGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.022);

      osc.connect(thumpGain);
      thumpGain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.024);
    } catch {
      // Ignore Web Audio errors in headless/restricted environments
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.noiseBuffer = null;
    }
  }
}
