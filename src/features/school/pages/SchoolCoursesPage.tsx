import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpenCheck, RefreshCw, Search } from 'lucide-react';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../../../lib/workspaceCache';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { CardSkeleton } from '../../../components/ui/Skeleton';
import { CanvasConnectionCard } from '../components/CanvasConnectionCard';
import { CourseCard } from '../components/CourseCard';
import { SchoolSectionNav } from '../components/SchoolSectionNav';
import { getSchoolCourses, syncSchoolData } from '../schoolApi';
import type { SchoolCoursesResponse } from '../schoolTypes';

export function SchoolCoursesPage() {
  const cachedCourses = getWorkspaceCache<SchoolCoursesResponse>('school:courses');
  const [data, setData] = useState<SchoolCoursesResponse | null>(() => cachedCourses ?? null);
  const [loading, setLoading] = useState(() => !cachedCourses);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const loadCourses = useCallback(async () => {
    try {
      setError(null);
      const res = await getSchoolCourses();
      setData(res);
      setWorkspaceCache('school:courses', res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load Canvas courses right now.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCourses();
  }, [loadCourses]);

  const handleQuickRefresh = async () => {
    setSyncing(true);
    setSyncNotice(null);
    setError(null);
    try {
      await syncSchoolData();
      invalidateWorkspaceCache('school:');
      setSyncNotice('Canvas courses and assignments refreshed.');
      await loadCourses();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Canvas refresh failed. Cached courses remain visible.'
      );
      await loadCourses();
    } finally {
      setSyncing(false);
    }
  };

  const filteredCourses = useMemo(() => {
    if (!data) return [];
    const normalized = query.trim().toLowerCase();
    if (!normalized) return data.courses;
    return data.courses.filter(({ course }) => {
      const haystacks = [course.name, course.courseCode, course.termName, course.sectionName]
        .filter(Boolean)
        .map((s) => s!.toLowerCase());
      return haystacks.some((text) => text.includes(normalized));
    });
  }, [data, query]);

  const isConnected =
    data?.connection !== null && data?.connection.connectionStatus !== 'disconnected';
  const showFullConnectionCard =
    Boolean(data) &&
    (!isConnected ||
      data?.connection?.connectionStatus === 'needs_attention' ||
      data?.latestSyncRun?.status === 'partial');

  return (
    <div className="space-y-6">
      <SchoolSectionNav
        title="Courses"
        subtitle="Accessible Canvas classes with each course’s next two upcoming assignments."
        rightSlot={
          isConnected && !showFullConnectionCard ? (
            <Button
              variant="secondary"
              size="sm"
              loading={syncing}
              disabled={syncing}
              onClick={() => void handleQuickRefresh()}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{syncing ? 'Refreshing…' : 'Refresh Canvas data'}</span>
            </Button>
          ) : null
        }
      />

      {syncNotice ? (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-[var(--text-primary)]"
        >
          {syncNotice}
        </p>
      ) : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : error && !data ? (
        <Card>
          <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={() => void loadCourses()}>
              Retry
            </Button>
          </div>
        </Card>
      ) : data ? (
        <>
          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </p>
          ) : null}

          {showFullConnectionCard ? (
            <CanvasConnectionCard
              compact
              connection={data.connection}
              latestSyncRun={data.latestSyncRun}
              capabilities={data.capabilities}
              onUpdated={loadCourses}
            />
          ) : null}

          {data.courses.length > 0 ? (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative max-w-md flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
                    aria-hidden="true"
                  />
                  <label htmlFor="school-courses-search" className="sr-only">
                    Search courses
                  </label>
                  <input
                    id="school-courses-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter by course name, code, term, or section…"
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-9 pr-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>
                <p className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {filteredCourses.length} of {data.courses.length}{' '}
                  {data.courses.length === 1 ? 'course' : 'courses'}
                </p>
              </div>

              {filteredCourses.length > 0 ? (
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                  {filteredCourses.map((item) => (
                    <CourseCard key={item.course.id} item={item} />
                  ))}
                </div>
              ) : (
                <Card className="text-center">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    No courses match “{query.trim()}”.
                  </p>
                  <div className="mt-3">
                    <Button variant="ghost" size="sm" onClick={() => setQuery('')}>
                      Clear search filter
                    </Button>
                  </div>
                </Card>
              )}
            </>
          ) : (
            <Card className="text-center">
              <BookOpenCheck
                className="mx-auto h-6 w-6 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <p className="mt-3 text-base font-semibold text-[var(--text-primary)]">
                {isConnected ? 'No Canvas courses synced yet' : 'No courses to display yet'}
              </p>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {isConnected
                  ? 'Click Refresh Canvas data above to fetch your active Canvas enrollments.'
                  : 'Connect your Canvas account on School home to browse courses and materials.'}
              </p>
              <div className="mt-4">
                <Link
                  to="/school"
                  className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                >
                  Back to School home
                </Link>
              </div>
            </Card>
          )}
        </>
      ) : null}
    </div>
  );
}
