import { Check } from 'lucide-react';
import { useId } from 'react';

interface CheckboxProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

export function Checkbox({
  id,
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: CheckboxProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <label
      htmlFor={inputId}
      className={`group flex items-start gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-3 ${
        disabled
          ? 'cursor-not-allowed opacity-50'
          : 'cursor-pointer hover:border-[var(--accent-primary)]/45'
      }`}
    >
      <span className="relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
        <input
          id={inputId}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none flex h-5 w-5 items-center justify-center rounded-md border transition-transform duration-150 ease-out peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent-primary)] ${
            checked
              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white scale-100'
              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-transparent group-hover:border-[var(--accent-primary)]/60'
          }`}
        >
          <Check className="h-3.5 w-3.5 stroke-[2.75]" />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-[var(--text-primary)]">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}
