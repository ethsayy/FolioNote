import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpenCheck, Clock3, FolderOpen } from 'lucide-react';
import { getWorkspaceCache, setWorkspaceCache } from '../../../lib/workspaceCache';
import { formatSchoolDateTime } from '../../../shared/schoolFormatters';
import { Button } from '../../../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../../../components/ui/Card';
import { CardSkeleton } from '../../../components/ui/Skeleton';
import { AssignmentCard } from '../components/AssignmentCard';
import { CanvasConnectionCard } from '../components/CanvasConnectionCard';
import { SchoolSectionNav } from '../components/SchoolSectionNav';
import { getSchoolDashboard } from '../schoolApi';
import type { SchoolDashboardResponse } from '../schoolTypes';

export function SchoolHomePage() {
  const cachedDashboard = getWorkspaceCache<SchoolDashboardResponse>('school:dashboard');
  const [data, setData] = useState<SchoolDashboardResponse | null>(() => cachedDashboard ?? null);
  const [loading, setLoading] = useState(() => !cachedDashboard);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      setError(null);
      const res = await getSchoolDashboard();
      setData(res);
      setWorkspaceCache('school:dashboard', res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load your School workspace right now.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const homeAssignments = data?.homeAssignments;
  const shownCount =
    (homeAssignments?.overdue.length ?? 0) +
    (homeAssignments?.upcoming.length ?? 0) +
    (homeAssignments?.noDueDate.length ?? 0);

  return (
    <div className="space-y-6">
      <SchoolSectionNav
        title="School"
        subtitle="Read-only Canvas overview of your upcoming coursework and recently visited courses."
        rightSlot={
          data && data.totalCourses > 0 ? (
            <Link
              to="/school/courses"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
            >
              <span>Browse courses ({data.totalCourses})</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          ) : null
        }
      />

      {loading ? (
        <div className="space-y-6">
          <CardSkeleton />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <CardSkeleton />
            </div>
            <div className="lg:col-span-5">
              <CardSkeleton />
            </div>
          </div>
        </div>
      ) : error ? (
        <Card>
          <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={() => void loadDashboard()}>
              Retry
            </Button>
          </div>
        </Card>
      ) : data ? (
        <>
          <CanvasConnectionCard
            connection={data.connection}
            latestSyncRun={data.latestSyncRun}
            capabilities={data.capabilities}
            onUpdated={loadDashboard}
          />

          <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Up to 4 incomplete assignments separated into Overdue and Upcoming */}
            <Card className="lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock3 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <CardTitle>Incomplete assignments</CardTitle>
                </div>
                <div className="flex items-center gap-3">
                  {homeAssignments && homeAssignments.totalIncomplete > 0 ? (
                    <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                      Showing {shownCount} of {homeAssignments.totalIncomplete}
                    </span>
                  ) : null}
                  <Link
                    to="/school/assignments"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>View all assignments</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </div>
              <CardDescription>
                Up to four nearest incomplete items, split between overdue and upcoming work.
              </CardDescription>

              {shownCount === 0 ? (
                <div className="mt-4 rounded-lg bg-[var(--bg-subtle)]/65 p-5 text-center">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    {data.connection && data.connection.connectionStatus !== 'disconnected'
                      ? 'No incomplete assignments waiting right now.'
                      : 'Connect Canvas above to see your upcoming coursework.'}
                  </p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {data.connection && data.connection.connectionStatus !== 'disconnected'
                      ? 'Use Refresh Canvas data anytime to pull newly posted assignments.'
                      : 'Once synced, your nearest overdue and upcoming assignments appear here.'}
                  </p>
                </div>
              ) : (
                <div className="mt-4 space-y-5">
                  {homeAssignments && homeAssignments.overdue.length > 0 ? (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-400">
                        Overdue ({homeAssignments.overdue.length})
                      </h3>
                      <div className="mt-2 divide-y divide-[var(--border-hairline)]">
                        {homeAssignments.overdue.map((item) => (
                          <AssignmentCard key={item.id} assignment={item} variant="overdue" />
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {homeAssignments && homeAssignments.upcoming.length > 0 ? (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                        Upcoming ({homeAssignments.upcoming.length})
                      </h3>
                      <div className="mt-2 divide-y divide-[var(--border-hairline)]">
                        {homeAssignments.upcoming.map((item) => (
                          <AssignmentCard key={item.id} assignment={item} variant="upcoming" />
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {homeAssignments && homeAssignments.noDueDate.length > 0 ? (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                        No due date ({homeAssignments.noDueDate.length})
                      </h3>
                      <div className="mt-2 divide-y divide-[var(--border-hairline)]">
                        {homeAssignments.noDueDate.map((item) => (
                          <AssignmentCard
                            key={item.id}
                            assignment={item}
                            variant="no_due_date"
                          />
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </Card>

            {/* Up to 3 recently visited courses */}
            <Card className="lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpenCheck
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <CardTitle>Recently visited courses</CardTitle>
                </div>
                <Link
                  to="/school/courses"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
                >
                  <span>All courses</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
              <CardDescription>
                Your three most recently opened courses in FolioNote.
              </CardDescription>

              {data.recentCourses.length > 0 ? (
                <ul className="mt-4 divide-y divide-[var(--border-hairline)]">
                  {data.recentCourses.map(({ course, lastVisitedAt }) => {
                    const visited = formatSchoolDateTime(lastVisitedAt, course.timeZone);
                    const subline = [course.courseCode, course.termName]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <li key={course.id} className="py-3 first:pt-1 last:pb-0">
                        <Link
                          to={`/school/courses/${course.id}`}
                          className="group block rounded-lg focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
                        >
                          <p className="truncate text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent-primary)]">
                            {course.name}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                            {subline ? `${subline} · ` : ''}
                            Visited{' '}
                            <span className="font-mono tabular-nums">
                              {visited?.formatted ?? 'recently'}
                            </span>
                          </p>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="mt-4 rounded-lg bg-[var(--bg-subtle)]/65 p-5 text-center">
                  <FolderOpen
                    className="mx-auto h-5 w-5 text-[var(--text-secondary)]"
                    aria-hidden="true"
                  />
                  <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                    No course visits recorded yet.
                  </p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {data.totalCourses > 0
                      ? 'Open any course in Courses to pin your recent classes here.'
                      : 'Sync your Canvas courses first, then open any course to view syllabus, modules, pages, and files.'}
                  </p>
                  {data.totalCourses > 0 ? (
                    <div className="mt-3">
                      <Link
                        to="/school/courses"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                      >
                        <span>Go to Courses</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </div>
                  ) : null}
                </div>
              )}
            </Card>
          </section>
        </>
      ) : null}
    </div>
  );
}
