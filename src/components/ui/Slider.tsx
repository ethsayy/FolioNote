import { useId } from 'react';

interface SliderProps {
  id?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unitLabel?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

export function Slider({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  unitLabel = '',
  disabled = false,
  onChange,
}: SliderProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;

  return (
    <div className={`space-y-2.5 ${disabled ? 'opacity-60' : ''}`}>
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={inputId} className="text-sm font-medium text-[var(--text-primary)]">
          {label}
        </label>
        <span className="font-mono text-sm font-semibold tabular-nums text-[var(--accent-primary)]">
          {value}
          {unitLabel ? ` ${unitLabel}` : ''}
        </span>
      </div>

      <div className="relative flex items-center py-1">
        <div
          aria-hidden="true"
          className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
        >
          <div
            className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-150 ease-out motion-reduce:transition-none"
            style={{ width: `${percent}%` }}
          />
        </div>
        <input
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed focus-visible:opacity-100"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-primary)] shadow-sm transition-[left] duration-150 ease-out motion-reduce:transition-none"
          style={{ left: `${percent}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[var(--text-secondary)]">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}
