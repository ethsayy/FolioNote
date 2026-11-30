import { useId } from 'react';

interface LiquidProgressBarProps {
  answeredCount: number;
  totalCount: number;
  percent: number;
  streak?: number;
  label?: string;
  headerTitle?: string;
  countSuffix?: string;
  statusText?: string;
}

export function LiquidProgressBar({
  answeredCount,
  totalCount,
  percent,
  streak = 0,
  label = 'Quiz progress water meter',
  headerTitle = 'Flow Progress',
  countSuffix = 'answered',
  statusText,
}: LiquidProgressBarProps) {
  const gradId = useId().replace(/:/g, '');
  const backGradId = `${gradId}-back`;
  const clampedPercent = Math.max(0, Math.min(100, percent));
  const isComplete = totalCount > 0 && answeredCount >= totalCount;

  const resolvedStatus =
    statusText ??
    (isComplete
      ? 'Tank full — ready to score'
      : answeredCount === 0
        ? 'Answer questions to fill the tank'
        : `${totalCount - answeredCount} question${totalCount - answeredCount === 1 ? '' : 's'} remaining`);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-[var(--text-primary)]">{headerTitle}</span>
          <span aria-hidden="true" className="text-[var(--text-secondary)]">
            ·
          </span>
          <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
            {answeredCount}/{totalCount}
          </span>
          <span className="text-[var(--text-secondary)]">{countSuffix}</span>
        </div>

        <div className="flex items-center gap-2.5 font-mono tabular-nums">
          {streak >= 2 ? (
            <span className="font-semibold text-[var(--accent-primary)]">
              {streak}× combo
            </span>
          ) : null}
          <span className="text-sm font-bold text-sky-600 dark:text-sky-400">
            {clampedPercent}%
          </span>
        </div>
      </div>

      {/* Liquid Basin */}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.max(1, totalCount)}
        aria-valuenow={answeredCount}
        aria-valuetext={`${clampedPercent}% (${answeredCount} of ${totalCount} ${countSuffix})`}
        className="relative h-10 w-full overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] shadow-inner"
      >
        {/* Subtle depth ticks at 25%, 50%, 75% */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 flex justify-between px-[25%]"
        >
          <span className="h-full w-px bg-[var(--border-hairline)]/55" />
          <span className="h-full w-px bg-[var(--border-hairline)]/55" />
          <span className="h-full w-px bg-[var(--border-hairline)]/55" />
        </div>

        {/* Rising Water Column */}
        <div
          className="liquid-water-column relative h-full overflow-hidden transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          style={{ width: `${clampedPercent}%` }}
        >
          {/* Back deeper water body + multi-crest wave */}
          <svg
            aria-hidden="true"
            viewBox="0 0 480 40"
            preserveAspectRatio="none"
            className="liquid-wave-back pointer-events-none absolute inset-0 h-full w-[200%]"
          >
            <defs>
              <linearGradient id={backGradId} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#0369a1" />
                <stop offset="50%" stopColor="#0284c7" />
                <stop offset="100%" stopColor="#0369a1" />
              </linearGradient>
            </defs>
            <path
              fill={`url(#${backGradId})`}
              d="M0,7 C20,14 40,0 60,7 C80,14 100,0 120,7 C140,14 160,0 180,7 C200,14 220,0 240,7 C260,14 280,0 300,7 C320,14 340,0 360,7 C380,14 400,0 420,7 C440,14 460,0 480,7 L480,40 L0,40 Z"
            />
          </svg>

          {/* Front bright translucent water wave + meniscus highlight */}
          <svg
            aria-hidden="true"
            viewBox="0 0 480 40"
            preserveAspectRatio="none"
            className="liquid-wave-front pointer-events-none absolute inset-0 h-full w-[200%] opacity-95"
          >
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor={isComplete ? '#0891b2' : '#0284c7'} />
                <stop offset="50%" stopColor={isComplete ? '#10b981' : '#0ea5e9'} />
                <stop offset="100%" stopColor={isComplete ? '#0284c7' : '#0369a1'} />
              </linearGradient>
            </defs>
            <path
              fill={`url(#${gradId})`}
              d="M0,10 C20,2 40,18 60,10 C80,2 100,18 120,10 C140,2 160,18 180,10 C200,2 220,18 240,10 C260,2 280,18 300,10 C320,2 340,18 360,10 C380,2 400,18 420,10 C440,2 460,18 480,10 L480,40 L0,40 Z"
            />
            <path
              fill="none"
              stroke="rgba(224, 242, 254, 0.72)"
              strokeWidth="1.5"
              d="M0,10 C20,2 40,18 60,10 C80,2 100,18 120,10 C140,2 160,18 180,10 C200,2 220,18 240,10 C260,2 280,18 300,10 C320,2 340,18 360,10 C380,2 400,18 420,10 C440,2 460,18 480,10"
            />
          </svg>

          {/* Specular water surface shimmer */}
          <div
            aria-hidden="true"
            className="liquid-shimmer pointer-events-none absolute inset-y-0 left-0 w-1/2 opacity-40"
          />

          {/* Tiny floating water bubbles */}
          {clampedPercent > 8 ? (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
              <span className="liquid-bubble liquid-bubble--1" />
              <span className="liquid-bubble liquid-bubble--2" />
              <span className="liquid-bubble liquid-bubble--3" />
            </div>
          ) : null}
        </div>

        {/* Dual-clipped text layers: crisp dark-on-canvas outside water, crisp white-on-water inside */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-between px-3.5 text-xs font-semibold text-[var(--text-primary)]"
          style={{ clipPath: `inset(0 0 0 ${clampedPercent}%)` }}
        >
          <span>{resolvedStatus}</span>
          <span className="font-mono tabular-nums">{clampedPercent}%</span>
        </div>

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-between px-3.5 text-xs font-semibold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)]"
          style={{ clipPath: `inset(0 ${100 - clampedPercent}% 0 0)` }}
        >
          <span>{resolvedStatus}</span>
          <span className="font-mono tabular-nums">{clampedPercent}%</span>
        </div>
      </div>
    </div>
  );
}
