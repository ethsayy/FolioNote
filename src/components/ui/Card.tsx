import type { HTMLAttributes, ReactNode } from 'react';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
  children: ReactNode;
}

export function Card({
  interactive = false,
  className = '',
  children,
  ...props
}: CardProps) {
  return (
    <div
      className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 ${
        interactive
          ? 'transition-transform duration-150 ease-out hover:-translate-y-0.5 hover:border-[var(--accent-primary)]/45 focus-within:border-[var(--accent-primary)]'
          : ''
      } ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <div className={`flex items-start justify-between gap-4 ${className}`}>{children}</div>;
}

export function CardTitle({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <h2 className={`text-base font-semibold tracking-tight text-[var(--text-primary)] ${className}`}>
      {children}
    </h2>
  );
}

export function CardDescription({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <p className={`mt-1 text-sm text-[var(--text-secondary)] ${className}`}>{children}</p>;
}
