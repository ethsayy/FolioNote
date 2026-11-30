import { Music2, Volume2, VolumeX } from 'lucide-react';

interface QuizAudioControlsProps {
  musicEnabled: boolean;
  sfxEnabled: boolean;
  volume: number;
  onToggleMusic: () => void;
  onToggleSfx: () => void;
  onVolumeChange: (nextVolume: number) => void;
  onToggleMute: () => void;
}

export function QuizAudioControls({
  musicEnabled,
  sfxEnabled,
  volume,
  onToggleMusic,
  onToggleSfx,
  onVolumeChange,
  onToggleMute,
}: QuizAudioControlsProps) {
  const isMuted = volume === 0 || (!musicEnabled && !sfxEnabled);

  return (
    <div
      role="group"
      aria-label="Quiz music and sound controls"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
    >
      <button
        type="button"
        aria-pressed={musicEnabled}
        onClick={onToggleMusic}
        title={musicEnabled ? 'Pause background music' : 'Play background music'}
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          musicEnabled && volume > 0
            ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
            : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Music2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Music {musicEnabled && volume > 0 ? 'On' : 'Off'}</span>
      </button>

      <button
        type="button"
        aria-pressed={sfxEnabled}
        onClick={onToggleSfx}
        title={sfxEnabled ? 'Disable sound effects' : 'Enable sound effects'}
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          sfxEnabled && volume > 0
            ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
            : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
      >
        <span>SFX {sfxEnabled && volume > 0 ? 'On' : 'Off'}</span>
      </button>

      <div className="flex items-center gap-2 pl-0.5">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={isMuted ? 'Unmute quiz audio' : 'Mute quiz audio'}
          title={isMuted ? 'Unmute audio (M)' : 'Mute audio (M)'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          {isMuted ? (
            <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Volume2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
          )}
        </button>

        <div className="relative flex w-20 items-center py-1.5 shrink-0">
          <div
            aria-hidden="true"
            className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
          >
            <div
              className="h-full rounded-full bg-[var(--accent-primary)]"
              style={{ width: `${volume}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={volume}
            aria-label="Quiz audio volume"
            aria-valuetext={`${volume}%`}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-100"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-primary)] shadow-xs"
            style={{ left: `${volume}%` }}
          />
        </div>

        <span className="w-8 font-mono text-[11px] tabular-nums text-[var(--text-secondary)] whitespace-nowrap shrink-0">
          {volume}%
        </span>
      </div>
    </div>
  );
}
