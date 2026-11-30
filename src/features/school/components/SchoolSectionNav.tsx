import { NavLink } from 'react-router-dom';
import { BookOpenCheck, ClipboardList, LayoutDashboard } from 'lucide-react';

export function SchoolSectionNav({
  title,
  subtitle,
  rightSlot,
}: {
  title: string;
  subtitle?: string;
  rightSlot?: React.ReactNode;
}) {
  const navItems = [
    { to: '/school', label: 'School home', end: true, icon: LayoutDashboard },
    { to: '/school/courses', label: 'Courses', end: false, icon: BookOpenCheck },
    { to: '/school/assignments', label: 'Assignments', end: false, icon: ClipboardList },
  ];

  return (
    <section className="space-y-4 border-b border-[var(--border-hairline)] pb-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{subtitle}</p>
          ) : null}
        </div>
        {rightSlot ? <div className="flex flex-wrap items-center gap-2.5">{rightSlot}</div> : null}
      </div>

      <nav aria-label="School sections" className="flex flex-wrap items-center gap-2">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] ${
                  isActive
                    ? 'border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`
              }
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </section>
  );
}
