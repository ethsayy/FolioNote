import { useId } from 'react';

interface SwitchSliderProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

export function SwitchSlider({
  id,
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: SwitchSliderProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  return (
    <div
      className={`flex items-start justify-between gap-4 rounded-xl border p-3.5 transition-colors duration-150 ${
        checked
          ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)]/30'
          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
      } ${disabled ? 'opacity-60' : ''}`}
    >
      <label
        htmlFor={controlId}
        className={`flex-1 select-none ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span className="block text-sm font-medium text-[var(--text-primary)]">{label}</span>
        {description ? (
          <span className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">
            {description}
          </span>
        ) : null}
      </label>

      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] motion-reduce:transition-none ${
          checked
            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]'
            : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]'
        } ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-150 ease-out motion-reduce:transition-none ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}
