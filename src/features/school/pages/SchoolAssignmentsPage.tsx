import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownUp,
  ArrowRight,
  Layers,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  filterAndSortSchoolAssignments,
  formatAssignmentTypeLabel,
  groupAssignmentsByCourse,
  type SchoolAssignmentSortBy,
  type SchoolAssignmentSortDir,
  type SchoolAssignmentStatusFilter,
} from '../../../shared/schoolFormatters';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../../../lib/workspaceCache';
import { Button } from '../../../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../../../components/ui/Card';
import { CardSkeleton } from '../../../components/ui/Skeleton';
import { AiDisclosureModal } from '../components/AiDisclosureModal';
import { AssignmentCard } from '../components/AssignmentCard';
import { SchoolSectionNav } from '../components/SchoolSectionNav';
import {
  generateAssignmentAiEstimate,
  getSchoolAssignments,
  updateSchoolAiPreferences,
} from '../schoolApi';
import type {
  PublicLmsConnection,
  SchoolAssignmentsResponse,
  SchoolAssignmentWithDetails,
} from '../schoolTypes';

const ASSIGNMENT_TYPE_FILTER_OPTIONS = [
  'essay',
  'quiz',
  'discussion',
  'file_upload',
  'online_text',
  'external_tool',
  'on_paper',
  'ungraded',
  'online_submission',
  'other',
] as const;

export function SchoolAssignmentsPage() {
  const cachedAssignments = getWorkspaceCache<SchoolAssignmentsResponse>('school:assignments');
  const [data, setData] = useState<SchoolAssignmentsResponse | null>(
    () => cachedAssignments ?? null
  );
  const [loading, setLoading] = useState(() => !cachedAssignments);
  const [error, setError] = useState<string | null>(null);

  // Filters & sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [courseFilter, setCourseFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<SchoolAssignmentStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [groupByCourse, setGroupByCourse] = useState(false);
  const [sortBy, setSortBy] = useState<SchoolAssignmentSortBy>('due_date');
  const [sortDir, setSortDir] = useState<SchoolAssignmentSortDir>('asc');

  // AI disclosure & opt-in/opt-out state
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [pendingEstimateAssignmentId, setPendingEstimateAssignmentId] = useState<string | null>(
    null
  );
  const [updatingAiPrefs, setUpdatingAiPrefs] = useState(false);
  const [disclosureError, setDisclosureError] = useState<string | null>(null);

  const loadAssignments = useCallback(async () => {
    setError(null);
    try {
      const res = await getSchoolAssignments();
      setData(res);
      setWorkspaceCache('school:assignments', res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load synced Canvas assignments right now.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAssignments();
  }, [loadAssignments]);

  const handleAssignmentUpdated = useCallback(
    (updated: SchoolAssignmentWithDetails, updatedConnection?: PublicLmsConnection | null) => {
      setData((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          connection: updatedConnection ?? prev.connection,
          assignments: prev.assignments.map((a) => (a.id === updated.id ? updated : a)),
        };
        setWorkspaceCache('school:assignments', next);
        return next;
      });
      invalidateWorkspaceCache('school:course:');
      invalidateWorkspaceCache('school:dashboard');
    },
    []
  );

  const handleRequireAiConsent = useCallback((assignmentId: string) => {
    setDisclosureError(null);
    setPendingEstimateAssignmentId(assignmentId);
    setDisclosureOpen(true);
  }, []);

  const handleAcceptDisclosure = async () => {
    setUpdatingAiPrefs(true);
    setDisclosureError(null);
    try {
      const prefRes = await updateSchoolAiPreferences({
        aiEstimatesEnabled: true,
        acknowledgeDisclosure: true,
      });
      setData((prev) => (prev ? { ...prev, connection: prefRes.connection } : prev));
      setDisclosureOpen(false);

      if (pendingEstimateAssignmentId) {
        const targetId = pendingEstimateAssignmentId;
        setPendingEstimateAssignmentId(null);
        const estRes = await generateAssignmentAiEstimate(targetId, true);
        if (estRes.assignment) {
          handleAssignmentUpdated(estRes.assignment, estRes.connection);
        }
      }
    } catch (err) {
      setDisclosureError(
        err instanceof Error ? err.message : 'Unable to save AI estimate preferences.'
      );
    } finally {
      setUpdatingAiPrefs(false);
    }
  };

  const handleDeclineDisclosure = async () => {
    setUpdatingAiPrefs(true);
    setDisclosureError(null);
    try {
      const prefRes = await updateSchoolAiPreferences({
        aiEstimatesEnabled: false,
      });
      setData((prev) => (prev ? { ...prev, connection: prefRes.connection } : prev));
      setPendingEstimateAssignmentId(null);
      setDisclosureOpen(false);
    } catch (err) {
      setDisclosureError(
        err instanceof Error ? err.message : 'Unable to update AI preferences.'
      );
    } finally {
      setUpdatingAiPrefs(false);
    }
  };

  const handleToggleAiEstimates = async () => {
    const conn = data?.connection;
    if (!conn) return;
    if (!conn.aiEstimatesEnabled) {
      setDisclosureError(null);
      setPendingEstimateAssignmentId(null);
      setDisclosureOpen(true);
      return;
    }

    setUpdatingAiPrefs(true);
    setError(null);
    try {
      const res = await updateSchoolAiPreferences({ aiEstimatesEnabled: false });
      setData((prev) => (prev ? { ...prev, connection: res.connection } : prev));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update AI estimate settings.'
      );
    } finally {
      setUpdatingAiPrefs(false);
    }
  };

  const availableTypeOptions = useMemo(() => {
    if (!data) return [];
    const present = new Set(data.assignments.map((a) => (a.assignmentType || 'other').toLowerCase()));
    return ASSIGNMENT_TYPE_FILTER_OPTIONS.filter((t) => present.has(t));
  }, [data]);

  const filteredAssignments = useMemo(() => {
    if (!data) return [];
    return filterAndSortSchoolAssignments(data.assignments, {
      search: searchQuery,
      courseId: courseFilter,
      status: statusFilter,
      assignmentType: typeFilter,
      sortBy,
      sortDir,
    });
  }, [data, searchQuery, courseFilter, statusFilter, typeFilter, sortBy, sortDir]);

  const groupedCourses = useMemo(
    () => (groupByCourse ? groupAssignmentsByCourse(filteredAssignments) : []),
    [groupByCourse, filteredAssignments]
  );

  const sortDirLabel = useMemo(() => {
    if (sortBy === 'due_date') return sortDir === 'asc' ? 'Earliest first' : 'Latest first';
    if (sortBy === 'difficulty') return sortDir === 'asc' ? 'Easiest first' : 'Hardest first';
    return sortDir === 'asc' ? 'Shortest first' : 'Longest first';
  }, [sortBy, sortDir]);

  const getVariant = (assignment: SchoolAssignmentWithDetails) => {
    const dueMs = assignment.dueAt ? Date.parse(assignment.dueAt) : null;
    if (!assignment.isCompleted && dueMs !== null && dueMs < Date.now()) {
      return 'overdue' as const;
    }
    if (dueMs === null) {
      return 'no_due_date' as const;
    }
    return 'upcoming' as const;
  };

  const conn = data?.connection ?? null;
  const aiEnabled = Boolean(conn?.aiDisclosureAcknowledgedAt && conn?.aiEstimatesEnabled);

  return (
    <div className="space-y-6">
      <SchoolSectionNav
        title="Assignments"
        subtitle="Filter, sort, and estimate coursework effort across all synced Canvas courses."
        rightSlot={
          conn ? (
            <button
              type="button"
              disabled={updatingAiPrefs}
              onClick={() => void handleToggleAiEstimates()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              {aiEnabled ? (
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
              )}
              <span>AI estimates: {aiEnabled ? 'On' : 'Off'}</span>
            </button>
          ) : null
        }
      />

      {loading ? (
        <div className="space-y-4">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : error ? (
        <Card>
          <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={() => void loadAssignments()}>
              Retry
            </Button>
          </div>
        </Card>
      ) : data && data.courses.length === 0 ? (
        <Card>
          <CardTitle>No synced assignments yet</CardTitle>
          <CardDescription>
            Connect and refresh your Canvas account on School home to pull assignments across your
            courses.
          </CardDescription>
          <div className="mt-4">
            <Link
              to="/school"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent-primary)] hover:underline"
            >
              <span>Go to School home</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </Card>
      ) : data ? (
        <>
          {/* Filter, Group & Sort Controls */}
          <Card>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="relative md:col-span-4">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search assignments by title"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search assignments…"
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                />
              </div>

              <div className="md:col-span-3">
                <select
                  aria-label="Filter by course"
                  value={courseFilter}
                  onChange={(e) => setCourseFilter(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="all">All courses ({data.courses.length})</option>
                  {data.courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.courseCode ? `${c.courseCode} — ${c.name}` : c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <select
                  aria-label="Filter by assignment status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as SchoolAssignmentStatusFilter)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="all">All statuses</option>
                  <option value="upcoming">Upcoming</option>
                  <option value="overdue">Overdue</option>
                  <option value="submitted">Submitted</option>
                  <option value="graded">Graded</option>
                  <option value="no_due_date">No due date</option>
                </select>
              </div>

              <div className="md:col-span-3">
                <select
                  aria-label="Filter by assignment type"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="all">All assignment types</option>
                  {availableTypeOptions.map((t) => (
                    <option key={t} value={t}>
                      {formatAssignmentTypeLabel(t)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="school-sort-by"
                    className="text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Sort by
                  </label>
                  <select
                    id="school-sort-by"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SchoolAssignmentSortBy)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    <option value="due_date">Due date</option>
                    <option value="difficulty">Estimated difficulty</option>
                    <option value="duration">Estimated time</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowDownUp className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                  <span>{sortDirLabel}</span>
                </button>

                <button
                  type="button"
                  aria-pressed={groupByCourse}
                  onClick={() => setGroupByCourse((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                    groupByCourse
                      ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Group by course</span>
                </button>
              </div>

              <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                Showing {filteredAssignments.length} of {data.assignments.length} assignments
              </span>
            </div>
          </Card>

          {/* Results */}
          {filteredAssignments.length === 0 ? (
            <Card>
              <p className="text-sm font-medium text-[var(--text-primary)]">
                No assignments match your current filters.
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Try clearing your search or selecting &ldquo;All statuses&rdquo;.
              </p>
              <div className="mt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSearchQuery('');
                    setCourseFilter('all');
                    setStatusFilter('all');
                    setTypeFilter('all');
                  }}
                >
                  Reset filters
                </Button>
              </div>
            </Card>
          ) : groupByCourse ? (
            <div className="space-y-5">
              {groupedCourses.map((group) => (
                <Card key={group.courseId}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
                    <div>
                      <Link
                        to={`/school/courses/${group.courseId}`}
                        className="text-base font-bold text-[var(--text-primary)] hover:text-[var(--accent-primary)]"
                      >
                        {group.courseName}
                      </Link>
                      {group.courseCode ? (
                        <span className="ml-2 font-mono text-xs text-[var(--text-secondary)]">
                          {group.courseCode}
                        </span>
                      ) : null}
                    </div>
                    <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                      {group.assignments.length}{' '}
                      {group.assignments.length === 1 ? 'assignment' : 'assignments'}
                    </span>
                  </div>

                  <div className="mt-3 divide-y divide-[var(--border-hairline)]">
                    {group.assignments.map((assignment) => (
                      <AssignmentCard
                        key={assignment.id}
                        assignment={assignment}
                        variant={getVariant(assignment)}
                        showCourseLink={false}
                        interactiveEstimates
                        connection={conn}
                        onAssignmentUpdated={handleAssignmentUpdated}
                        onRequireAiConsent={handleRequireAiConsent}
                      />
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            <Card>
              <div className="divide-y divide-[var(--border-hairline)]">
                {filteredAssignments.map((assignment) => (
                  <AssignmentCard
                    key={assignment.id}
                    assignment={assignment}
                    variant={getVariant(assignment)}
                    showCourseLink
                    interactiveEstimates
                    connection={conn}
                    onAssignmentUpdated={handleAssignmentUpdated}
                    onRequireAiConsent={handleRequireAiConsent}
                  />
                ))}
              </div>
            </Card>
          )}
        </>
      ) : null}

      <AiDisclosureModal
        open={disclosureOpen}
        loading={updatingAiPrefs}
        error={disclosureError}
        onAccept={() => void handleAcceptDisclosure()}
        onDecline={() => void handleDeclineDisclosure()}
        onClose={() => {
          setPendingEstimateAssignmentId(null);
          setDisclosureOpen(false);
        }}
      />
    </div>
  );
}
