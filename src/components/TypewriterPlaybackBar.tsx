import {
  FastForward,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  BASE_CHARS_PER_SECOND,
  PLAYBACK_SPEED_PRESETS,
  formatPlaybackTimeRemaining,
} from '../utils/typewriterPlayback';
import { Button } from './ui/Button';

interface TypewriterPlaybackBarProps {
  isPlaying: boolean;
  visibleChars: number;
  totalChars: number;
  progressPercent: number;
  speedMultiplier: number;
  soundVolume: number;
  onTogglePlay: () => void;
  onReset: () => void;
  onRewind3s: () => void;
  onForward3s: () => void;
  onSeek: (nextChars: number) => void;
  onSpeedChange: (nextSpeed: number) => void;
  onVolumeChange: (nextVolume: number) => void;
  onToggleMute: () => void;
}

export function TypewriterPlaybackBar({
  isPlaying,
  visibleChars,
  totalChars,
  progressPercent,
  speedMultiplier,
  soundVolume,
  onTogglePlay,
  onReset,
  onRewind3s,
  onForward3s,
  onSeek,
  onSpeedChange,
  onVolumeChange,
  onToggleMute,
}: TypewriterPlaybackBarProps) {
  const isAtStart = visibleChars <= 0;
  const isAtEnd = totalChars > 0 && visibleChars >= totalChars;
  const isEmpty = totalChars === 0;

  const speedIdxRaw = PLAYBACK_SPEED_PRESETS.indexOf(
    speedMultiplier as (typeof PLAYBACK_SPEED_PRESETS)[number]
  );
  const speedIdx = speedIdxRaw >= 0 ? speedIdxRaw : 1;
  const speedPercent = (speedIdx / (PLAYBACK_SPEED_PRESETS.length - 1)) * 100;
  const charsPerSecond = Math.round(BASE_CHARS_PER_SECOND * speedMultiplier);
  const remainingChars = Math.max(0, totalChars - visibleChars);
  const timeRemaining = formatPlaybackTimeRemaining(remainingChars, speedMultiplier);

  const playLabel = isPlaying ? 'Pause' : isAtEnd ? 'Replay' : 'Play';

  return (
    <div
      role="region"
      aria-label="Typewriter playback controls"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 shadow-2xs sm:p-4"
    >
      <div className="space-y-3.5">
        {/* Row 1: Transport Controls + Progress Scrubber + Readout */}
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          {/* Transport Buttons */}
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              disabled={isEmpty || isAtStart}
              onClick={onReset}
              aria-label="Return to beginning"
              title="Return to beginning (Home)"
              className="px-2.5"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Start</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              disabled={isEmpty || isAtStart}
              onClick={onRewind3s}
              aria-label="Rewind 3 seconds"
              title="Rewind 3 seconds (ArrowLeft)"
              className="px-2.5"
            >
              <Rewind className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="font-mono text-[11px] tabular-nums">-3s</span>
            </Button>

            <Button
              variant="primary"
              size="sm"
              disabled={isEmpty}
              onClick={onTogglePlay}
              aria-label={
                isPlaying
                  ? 'Pause typewriter playback'
                  : isAtEnd
                    ? 'Replay typewriter playback'
                    : 'Play typewriter playback'
              }
              title={`${playLabel} (Space)`}
              className="min-w-[5.25rem]"
            >
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{playLabel}</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              disabled={isEmpty || isAtEnd}
              onClick={onForward3s}
              aria-label="Forward 3 seconds"
              title="Forward 3 seconds (ArrowRight)"
              className="px-2.5"
            >
              <span className="font-mono text-[11px] tabular-nums">+3s</span>
              <FastForward className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>

          {/* Interactive Timeline Scrubber */}
          <div className="flex flex-1 items-center gap-3 min-w-0">
            <div className="relative flex flex-1 items-center py-2">
              <div
                aria-hidden="true"
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-75 ease-out motion-reduce:transition-none"
                  style={{ width: `${isEmpty ? 0 : progressPercent}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, totalChars)}
                step={1}
                value={isEmpty ? 0 : visibleChars}
                disabled={isEmpty}
                aria-label="Playback progress scrubber"
                aria-valuetext={`${progressPercent}% (${visibleChars} of ${totalChars} characters)`}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed focus-visible:opacity-100"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-primary)] shadow-sm transition-[left] duration-75 ease-out motion-reduce:transition-none"
                style={{ left: `${isEmpty ? 0 : progressPercent}%` }}
              />
            </div>

            <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-[var(--text-secondary)] whitespace-nowrap shrink-0">
              <span className="font-semibold text-[var(--text-primary)]">
                {isEmpty ? 0 : progressPercent}%
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {visibleChars}/{totalChars}
              </span>
              <span className="hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="hidden sm:inline">
                {isAtEnd ? 'Done' : `${timeRemaining} left`}
              </span>
            </div>
          </div>
        </div>

        {/* Row 2: Speed Slider + Keyboard Sound Volume Slider + Shortcuts */}
        <div className="flex flex-col gap-3 border-t border-[var(--border-hairline)] pt-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2.5">
            {/* Speed Slider */}
            <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap sm:gap-3">
              <label
                htmlFor="typewriter-speed-slider"
                className="text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap"
              >
                Speed
              </label>

              <div className="relative flex min-w-[5.5rem] flex-1 items-center py-1.5 sm:w-28 sm:flex-none shrink-0">
                <div
                  aria-hidden="true"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)]"
                    style={{ width: `${speedPercent}%` }}
                  />
                </div>
                <input
                  id="typewriter-speed-slider"
                  type="range"
                  min={0}
                  max={PLAYBACK_SPEED_PRESETS.length - 1}
                  step={1}
                  value={speedIdx}
                  aria-label="Typing playback speed"
                  aria-valuetext={`${speedMultiplier}x (${charsPerSecond} characters per second)`}
                  onChange={(e) => {
                    const preset = PLAYBACK_SPEED_PRESETS[Number(e.target.value)] ?? 1;
                    onSpeedChange(preset);
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-100"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-primary)] shadow-xs"
                  style={{ left: `${speedPercent}%` }}
                />
              </div>

              <div className="flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 shrink-0">
                {PLAYBACK_SPEED_PRESETS.map((preset) => {
                  const active = preset === speedMultiplier;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => onSpeedChange(preset)}
                      aria-pressed={active}
                      title={`Set speed to ${preset}×`}
                      className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[var(--accent-primary)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {preset}×
                    </button>
                  );
                })}
              </div>

              <span className="hidden sm:inline font-mono text-[11px] tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                {charsPerSecond} ch/s
              </span>
            </div>

            {/* Keyboard Sound Volume Slider */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={soundVolume === 0 ? 'Unmute keyboard sounds' : 'Mute keyboard sounds'}
                title={soundVolume === 0 ? 'Unmute keyboard sounds' : 'Mute keyboard sounds'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer shrink-0"
              >
                {soundVolume === 0 ? (
                  <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                )}
              </button>

              <label
                htmlFor="typewriter-volume-slider"
                className="text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap"
              >
                Key sound
              </label>

              <div className="relative flex min-w-[5.5rem] flex-1 items-center py-1.5 sm:w-24 sm:flex-none shrink-0">
                <div
                  aria-hidden="true"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)]"
                    style={{ width: `${soundVolume}%` }}
                  />
                </div>
                <input
                  id="typewriter-volume-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={soundVolume}
                  aria-label="Keyboard typing sound volume"
                  aria-valuetext={`${soundVolume}%`}
                  onChange={(e) => onVolumeChange(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-100"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-primary)] shadow-xs"
                  style={{ left: `${soundVolume}%` }}
                />
              </div>

              <span className="w-9 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                {soundVolume}%
              </span>
            </div>
          </div>

          <p className="hidden xl:block text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
            Space play/pause · ←/→ ±3s · Home start
          </p>
        </div>
      </div>
    </div>
  );
}
