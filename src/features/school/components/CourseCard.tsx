import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { formatSchoolDateTime } from '../../../shared/schoolFormatters';
import { Card } from '../../../components/ui/Card';
import { isSafeHttpUrl } from '../schoolApi';
import type { SchoolCourseOverviewItem } from '../schoolTypes';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function CourseCard({ item }: { item: SchoolCourseOverviewItem }) {
  const { course, upcomingAssignments, incompleteAssignmentsCount, linkedGroupsCount } = item;
  const [imageError, setImageError] = useState(false);

  const safeColor =
    course.courseColor && HEX_COLOR_RE.test(course.courseColor) ? course.courseColor : null;
  const hasSafeImage = isSafeHttpUrl(course.courseImageUrl) && !imageError;
  const hasSafeCanvasUrl = isSafeHttpUrl(course.sourceUrl);

  const metaParts = [course.courseCode, course.termName, course.sectionName].filter(
    (v): v is string => Boolean(v && v.trim())
  );

  return (
    <Card interactive className="flex flex-col justify-between gap-4 p-0 overflow-hidden">
      {hasSafeImage ? (
        <div className="h-24 w-full overflow-hidden border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
          <img
            src={course.courseImageUrl!}
            alt=""
            onError={() => setImageError(true)}
            className="h-full w-full object-cover"
          />
        </div>
      ) : null}

      <div className="flex flex-1 flex-col justify-between gap-4 p-6">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {safeColor ? (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-hairline)]"
                    style={{ backgroundColor: safeColor }}
                  />
                ) : null}
                <h2 className="truncate text-base font-semibold tracking-tight text-[var(--text-primary)]">
                  <Link
                    to={`/school/courses/${course.id}`}
                    className="hover:text-[var(--accent-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                  >
                    {course.name}
                  </Link>
                </h2>
              </div>
              {metaParts.length > 0 ? (
                <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">
                  {metaParts.join(' · ')}
                </p>
              ) : null}
            </div>

            {hasSafeCanvasUrl ? (
              <a
                href={course.sourceUrl!}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${course.name} in Canvas`}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : null}
          </div>

          <div className="mt-4 border-t border-[var(--border-hairline)] pt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
              Next upcoming assignments
            </p>
            {upcomingAssignments.length > 0 ? (
              <ul className="mt-2 divide-y divide-[var(--border-hairline)]">
                {upcomingAssignments.map((assignment) => {
                  const due = formatSchoolDateTime(
                    assignment.dueAt ?? assignment.dueAtRaw,
                    course.timeZone
                  );
                  return (
                    <li key={assignment.id} className="py-2 first:pt-0.5 last:pb-0">
                      <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {assignment.title}
                      </p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-[var(--accent-primary)]">
                        {due ? `Due ${due.formatted}` : 'No due date'}
                      </p>
                      {assignment.descriptionExcerpt ? (
                        <p className="mt-1 line-clamp-2 text-xs text-[var(--text-secondary)]">
                          {assignment.descriptionExcerpt}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-[var(--text-secondary)]">
                No upcoming incomplete assignments due.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
          <span className="font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
            {incompleteAssignmentsCount} open · {linkedGroupsCount} linked{' '}
            {linkedGroupsCount === 1 ? 'group' : 'groups'}
          </span>
          <Link
            to={`/school/courses/${course.id}`}
            className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
          >
            <span>Open course</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </Card>
  );
}
