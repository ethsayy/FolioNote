// Synthesized Web Audio API soundtrack and tactile game SFX engine for FolioNote Quizzes.
// Requires no external audio files and cleanly disposes all timers and audio nodes on unmount.

const MUSIC_STEP_MS = 230; // ~130 BPM eighth-note pulse — upbeat study-arcade groove

// Warm pentatonic chord arpeggio progression (Fmaj7 -> G6 -> Em7 -> Am7)
const MELODY_MIDI_STEPS: Array<number | null> = [
  65, 69, 72, 76, 72, 69, 74, null,
  67, 71, 74, 79, 74, 71, 76, null,
  64, 67, 71, 76, 71, 67, 74, null,
  69, 72, 76, 79, 76, 72, 74, 72,
];

const BASS_MIDI_STEPS: Array<number | null> = [
  41, null, null, null, 41, null, 48, null,
  43, null, null, null, 43, null, 50, null,
  40, null, null, null, 40, null, 47, null,
  45, null, null, null, 45, null, 52, null,
];

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class QuizAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;

  private volume = 55; // 0..100
  private musicEnabled = true;
  private sfxEnabled = true;
  private stepIndex = 0;
  private loopTimer: number | null = null;
  private disposed = false;

  private ensureContext(): AudioContext | null {
    if (this.disposed || typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      try {
        const ctx = new AudioCtx();
        const master = ctx.createGain();
        const music = ctx.createGain();
        const sfx = ctx.createGain();
        const filter = ctx.createBiquadFilter();

        filter.type = 'lowpass';
        filter.frequency.value = 1450;
        filter.Q.value = 0.7;

        music.connect(filter);
        filter.connect(master);
        sfx.connect(master);
        master.connect(ctx.destination);

        this.ctx = ctx;
        this.masterGain = master;
        this.musicGain = music;
        this.sfxGain = sfx;
        this.musicFilter = filter;
        this.syncGains();
      } catch {
        return null;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  private syncGains(): void {
    if (!this.ctx || !this.masterGain || !this.musicGain || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const normalized = Math.max(0, Math.min(1, this.volume / 100));
    this.masterGain.gain.setTargetAtTime(normalized, now, 0.02);
    this.musicGain.gain.setTargetAtTime(this.musicEnabled ? 0.28 : 0, now, 0.04);
    this.sfxGain.gain.setTargetAtTime(this.sfxEnabled ? 0.85 : 0, now, 0.02);
  }

  setVolume(nextVolume: number): void {
    this.volume = Math.max(0, Math.min(100, Math.round(nextVolume)));
    this.syncGains();
    if (this.volume === 0) {
      this.stopMusicLoop();
    } else if (this.musicEnabled && this.ctx && this.ctx.state === 'running') {
      this.startMusicLoop();
    }
  }

  getVolume(): number {
    return this.volume;
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.syncGains();
    if (!enabled) {
      this.stopMusicLoop();
    } else if (this.volume > 0) {
      const ctx = this.ensureContext();
      if (ctx) {
        this.startMusicLoop();
      }
    }
  }

  setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    this.syncGains();
  }

  unlockAndMaybeStartMusic(): void {
    if (this.disposed || this.volume <= 0) return;
    const ctx = this.ensureContext();
    if (ctx && this.musicEnabled && this.loopTimer === null) {
      this.startMusicLoop();
    }
  }

  private scheduleMusicStep(): void {
    if (this.disposed || !this.musicEnabled || this.volume <= 0) return;
    const ctx = this.ctx;
    const musicOut = this.musicGain;
    if (!ctx || !musicOut || ctx.state !== 'running') return;

    const now = ctx.currentTime + 0.02;
    const idx = this.stepIndex % MELODY_MIDI_STEPS.length;
    this.stepIndex = (this.stepIndex + 1) % MELODY_MIDI_STEPS.length;

    const melodyMidi = MELODY_MIDI_STEPS[idx];
    if (melodyMidi !== null) {
      try {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(midiToFreq(melodyMidi), now);

        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.14, now + 0.015);
        env.gain.exponentialRampToValueAtTime(0.0008, now + 0.21);

        osc.connect(env);
        env.connect(musicOut);
        osc.start(now);
        osc.stop(now + 0.22);
      } catch {
        // Ignore audio scheduling errors
      }
    }

    const bassMidi = BASS_MIDI_STEPS[idx];
    if (bassMidi !== null) {
      try {
        const bassOsc = ctx.createOscillator();
        const bassEnv = ctx.createGain();
        bassOsc.type = 'sine';
        bassOsc.frequency.setValueAtTime(midiToFreq(bassMidi), now);

        bassEnv.gain.setValueAtTime(0.0001, now);
        bassEnv.gain.linearRampToValueAtTime(0.18, now + 0.02);
        bassEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.34);

        bassOsc.connect(bassEnv);
        bassEnv.connect(musicOut);
        bassOsc.start(now);
        bassOsc.stop(now + 0.36);
      } catch {
        // Ignore audio scheduling errors
      }
    }
  }

  private startMusicLoop(): void {
    if (this.disposed || this.loopTimer !== null || typeof window === 'undefined') return;
    this.scheduleMusicStep();
    this.loopTimer = window.setInterval(() => {
      this.scheduleMusicStep();
    }, MUSIC_STEP_MS);
  }

  stopMusicLoop(): void {
    if (this.loopTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  playSelect(comboStep = 0): void {
    if (!this.sfxEnabled || this.volume <= 0) return;
    const ctx = this.ensureContext();
    const out = this.sfxGain;
    if (!ctx || !out) return;

    try {
      const now = ctx.currentTime;
      // Ascending pentatonic chime pitch climbs gently with streak
      const pentatonicSemitones = [0, 2, 4, 7, 9, 12, 14, 16];
      const semitone = pentatonicSemitones[Math.min(Math.max(0, comboStep), pentatonicSemitones.length - 1)];
      const rootFreq = 440 * Math.pow(2, semitone / 12);

      const osc = ctx.createOscillator();
      const harmonic = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(rootFreq, now);
      osc.frequency.exponentialRampToValueAtTime(rootFreq * 1.18, now + 0.07);

      harmonic.type = 'triangle';
      harmonic.frequency.setValueAtTime(rootFreq * 1.5, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.24, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);

      osc.connect(gain);
      harmonic.connect(gain);
      gain.connect(out);

      osc.start(now);
      harmonic.start(now);
      osc.stop(now + 0.15);
      harmonic.stop(now + 0.15);
    } catch {
      // Ignore Web Audio errors
    }
  }

  playStep(direction: 'next' | 'prev' = 'next'): void {
    if (!this.sfxEnabled || this.volume <= 0) return;
    const ctx = this.ensureContext();
    const out = this.sfxGain;
    if (!ctx || !out) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      const startFreq = direction === 'next' ? 320 : 280;
      const endFreq = direction === 'next' ? 460 : 210;
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.065);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.14, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.075);

      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 0.08);
    } catch {
      // Ignore Web Audio errors
    }
  }

  playSubmitLaunch(): void {
    if (!this.sfxEnabled || this.volume <= 0) return;
    const ctx = this.ensureContext();
    const out = this.sfxGain;
    if (!ctx || !out) return;

    try {
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
      notes.forEach((freq, i) => {
        const t = now + i * 0.055;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.18, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
        osc.connect(gain);
        gain.connect(out);
        osc.start(t);
        osc.stop(t + 0.19);
      });
    } catch {
      // Ignore Web Audio errors
    }
  }

  playResultFanfare(scorePercent: number): void {
    if (!this.sfxEnabled || this.volume <= 0) return;
    const ctx = this.ensureContext();
    const out = this.sfxGain;
    if (!ctx || !out) return;

    try {
      const now = ctx.currentTime;
      const melody =
        scorePercent >= 70
          ? [523.25, 659.25, 783.99, 1046.5] // Bright major victory arpeggio
          : [392.0, 440.0, 523.25]; // Warm encouraging cadence

      melody.forEach((freq, i) => {
        const t = now + i * 0.095;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = i === melody.length - 1 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(i === melody.length - 1 ? 0.24 : 0.18, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + (i === melody.length - 1 ? 0.48 : 0.24));
        osc.connect(gain);
        gain.connect(out);
        osc.start(t);
        osc.stop(t + 0.5);
      });
    } catch {
      // Ignore Web Audio errors
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopMusicLoop();
    if (this.musicFilter) {
      this.musicFilter.disconnect();
      this.musicFilter = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.musicGain = null;
      this.sfxGain = null;
    }
  }
}
