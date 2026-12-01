import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Layers,
  Link2,
  Loader2,
  Megaphone,
} from 'lucide-react';
import { formatFileSize } from '../../../shared/fileValidation';
import {
  formatFileAccessStateLabel,
  formatModuleItemTypeLabel,
  formatSchoolDateTime,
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
import { CourseNoteGroupLinker } from '../components/CourseNoteGroupLinker';
import { SanitizedHtmlViewer } from '../components/SanitizedHtmlViewer';
import { SchoolSectionNav } from '../components/SchoolSectionNav';
import {
  downloadSchoolFile,
  generateAssignmentAiEstimate,
  getSchoolCourseMaterials,
  isSafeHttpUrl,
  recordSchoolCourseVisit,
  updateSchoolAiPreferences,
} from '../schoolApi';
import type {
  PublicLmsConnection,
  SchoolAssignmentWithDetails,
  SchoolCourseMaterialsResponse,
  SchoolCourseNoteGroupLink,
  SchoolResourceCategory,
} from '../schoolTypes';

type CourseDetailTab =
  | 'syllabus'
  | 'assignments'
  | 'modules'
  | 'pages'
  | 'files'
  | 'announcements'
  | 'links'
  | 'notes';

const RESOURCE_TAB_CATEGORY: Partial<Record<CourseDetailTab, SchoolResourceCategory>> = {
  syllabus: 'syllabus',
  assignments: 'assignments',
  modules: 'modules',
  pages: 'pages',
  files: 'files',
  announcements: 'announcements',
  links: 'externalLinks',
};

export function SchoolCourseDetailPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const cachedCourse = courseId
    ? getWorkspaceCache<SchoolCourseMaterialsResponse>(`school:course:${courseId}`)
    : undefined;

  const [data, setData] = useState<SchoolCourseMaterialsResponse | null>(
    () => cachedCourse ?? null
  );
  const [loading, setLoading] = useState(() => !cachedCourse);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<CourseDetailTab>('syllabus');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(
    () => cachedCourse?.pages[0]?.id ?? null
  );
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [fileDownloadError, setFileDownloadError] = useState<string | null>(null);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [pendingEstimateAssignmentId, setPendingEstimateAssignmentId] = useState<string | null>(
    null
  );
  const [updatingAiPrefs, setUpdatingAiPrefs] = useState(false);
  const [disclosureError, setDisclosureError] = useState<string | null>(null);

  const loadMaterials = useCallback(async () => {
    if (!courseId) return;
    const cached = getWorkspaceCache<SchoolCourseMaterialsResponse>(`school:course:${courseId}`);
    if (cached) {
      setData(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await getSchoolCourseMaterials(courseId);
      setData(res);
      setWorkspaceCache(`school:course:${courseId}`, res);
      setSelectedPageId((current) =>
        current && res.pages.some((p) => p.id === current)
          ? current
          : res.pages[0]?.id ?? null
      );
      if (!res.course.syllabusHtmlSanitized && res.assignments.length > 0) {
        setActiveTab((prev) => (prev === 'syllabus' ? 'assignments' : prev));
      }
    } catch (err) {
      if (!cached) {
        setError(err instanceof Error ? err.message : 'Unable to load course materials.');
      }
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    if (!courseId) return;
    void recordSchoolCourseVisit(courseId).catch(() => {});
    void loadMaterials();
  }, [courseId, loadMaterials]);

  const sortedAssignments = useMemo(() => {
    if (!data) return [];
    return [...data.assignments].sort((a, b) => {
      if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1;
      const msA = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
      const msB = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
      return msA - msB;
    });
  }, [data]);

  const sortedAnnouncements = useMemo(() => {
    if (!data) return [];
    return [...data.announcements].sort((a, b) => {
      const msA = a.postedAt ? Date.parse(a.postedAt) : 0;
      const msB = b.postedAt ? Date.parse(b.postedAt) : 0;
      return msB - msA;
    });
  }, [data]);

  const selectedPage = useMemo(() => {
    if (!data || data.pages.length === 0) return null;
    return data.pages.find((p) => p.id === selectedPageId) ?? data.pages[0];
  }, [data, selectedPageId]);

  const handleFileDownload = async (fileId: string, filename: string) => {
    if (!courseId) return;
    setFileDownloadError(null);
    setDownloadingFileId(fileId);
    try {
      await downloadSchoolFile(courseId, fileId, filename);
    } catch (err) {
      setFileDownloadError(
        err instanceof Error ? err.message : 'Unable to download this file right now.'
      );
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleAssignmentUpdated = useCallback(
    (updated: SchoolAssignmentWithDetails, updatedConnection?: PublicLmsConnection | null) => {
      setData((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          connection: updatedConnection ?? prev.connection,
          assignments: prev.assignments.map((a) => (a.id === updated.id ? updated : a)),
        };
        if (courseId) setWorkspaceCache(`school:course:${courseId}`, next);
        return next;
      });
      invalidateWorkspaceCache('school:assignments');
      invalidateWorkspaceCache('school:dashboard');
    },
    [courseId]
  );

  const handleLinksChanged = useCallback(
    (updatedLinks: SchoolCourseNoteGroupLink[]) => {
      setData((prev) => {
        if (!prev) return prev;
        const next = { ...prev, linkedGroups: updatedLinks };
        if (courseId) setWorkspaceCache(`school:course:${courseId}`, next);
        return next;
      });
      invalidateWorkspaceCache('notes-library:school-links');
    },
    [courseId]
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
      const prefRes = await updateSchoolAiPreferences({ aiEstimatesEnabled: false });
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

  const renderPermissionNotice = (tab: CourseDetailTab) => {
    const category = RESOURCE_TAB_CATEGORY[tab];
    if (!category || !data?.latestSyncRun) return null;
    const outcome = data.latestSyncRun.resourceResults[category];
    if (!outcome || outcome.status === 'succeeded') return null;

    return (
      <div
        role="status"
        className="mb-4 flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-[var(--text-primary)]"
      >
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <div>
          <p className="font-semibold">Limited Canvas access for this section</p>
          <p className="mt-0.5 text-[var(--text-secondary)]">
            {outcome.message ||
              'Canvas restricted or skipped this resource during the latest refresh. Other course sections remain unaffected.'}
          </p>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <SchoolSectionNav title="Course details" />
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-6">
        <SchoolSectionNav title="Course details" />
        <Card>
          <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
            {error || 'Course not found.'}
          </p>
          <div className="mt-4 flex items-center gap-3">
            <Link
              to="/school/courses"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Courses</span>
            </Link>
            <Button variant="secondary" size="sm" onClick={() => void loadMaterials()}>
              Retry
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const { course, modules, pages, files, externalLinks, linkedGroups } = data;
  const courseMeta = [
    course.courseCode,
    course.termName,
    course.sectionName,
    course.timeZone,
  ].filter((v): v is string => Boolean(v && v.trim()));

  const tabs: Array<{ id: CourseDetailTab; label: string; count?: number }> = [
    { id: 'syllabus', label: 'Syllabus' },
    { id: 'assignments', label: 'Assignments', count: sortedAssignments.length },
    { id: 'modules', label: 'Modules', count: modules.length },
    { id: 'pages', label: 'Pages', count: pages.length },
    { id: 'files', label: 'Files', count: files.length },
    { id: 'announcements', label: 'Announcements', count: sortedAnnouncements.length },
    { id: 'links', label: 'External links', count: externalLinks.length },
    { id: 'notes', label: 'Linked notes', count: linkedGroups.length },
  ];

  return (
    <div className="space-y-6">
      <section className="space-y-4 border-b border-[var(--border-hairline)] pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/school/courses"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Courses</span>
          </Link>

          {isSafeHttpUrl(course.sourceUrl) ? (
            <a
              href={course.sourceUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
            >
              <span>Open in Canvas</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>

        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            {course.name}
          </h1>
          {courseMeta.length > 0 ? (
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{courseMeta.join(' · ')}</p>
          ) : null}
        </div>

        <nav
          aria-label="Course material sections"
          className="flex flex-wrap items-center gap-2 pt-1"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                {typeof tab.count === 'number' ? (
                  <span className="font-mono tabular-nums opacity-80">({tab.count})</span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </section>

      {activeTab === 'syllabus' ? (
        <Card>
          <CardTitle>Course syllabus</CardTitle>
          <CardDescription>
            Teacher-provided syllabus HTML sanitized on the server before display.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('syllabus')}
            <SanitizedHtmlViewer
              html={course.syllabusHtmlSanitized}
              emptyMessage="No syllabus was published for this Canvas course."
            />
          </div>
        </Card>
      ) : null}

      {activeTab === 'assignments' ? (
        <Card>
          <CardTitle>Course assignments ({sortedAssignments.length})</CardTitle>
          <CardDescription>
            Incomplete coursework appears first, followed by completed or submitted items.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('assignments')}
            {sortedAssignments.length > 0 ? (
              <div className="divide-y divide-[var(--border-hairline)]">
                {sortedAssignments.map((assignment) => {
                  const dueMs = assignment.dueAt ? Date.parse(assignment.dueAt) : null;
                  const variant =
                    !assignment.isCompleted && dueMs !== null && dueMs < Date.now()
                      ? 'overdue'
                      : dueMs === null
                        ? 'no_due_date'
                        : 'upcoming';
                  return (
                    <AssignmentCard
                      key={assignment.id}
                      assignment={assignment}
                      variant={variant}
                      showCourseLink={false}
                      interactiveEstimates
                      connection={data.connection}
                      onAssignmentUpdated={handleAssignmentUpdated}
                      onRequireAiConsent={handleRequireAiConsent}
                    />
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No assignments were synced for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'modules' ? (
        <Card>
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Modules ({modules.length})</CardTitle>
          </div>
          <CardDescription>
            Preserves the module sequence and item ordering published in Canvas.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('modules')}
            {modules.length > 0 ? (
              <div className="space-y-6">
                {modules.map((mod) => (
                  <div
                    key={mod.id}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        {mod.name}
                      </h3>
                      <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                        {mod.items.length} {mod.items.length === 1 ? 'item' : 'items'}
                      </span>
                    </div>

                    {mod.items.length > 0 ? (
                      <ol className="mt-3 divide-y divide-[var(--border-hairline)]">
                        {mod.items.map((item) => {
                          const linkedPage = item.pageUrlSlug
                            ? pages.find((p) => p.urlSlug === item.pageUrlSlug)
                            : undefined;
                          const safeLink = isSafeHttpUrl(item.externalUrl)
                            ? item.externalUrl
                            : isSafeHttpUrl(item.sourceUrl)
                              ? item.sourceUrl
                              : null;

                          return (
                            <li
                              key={item.id}
                              className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0 text-sm"
                            >
                              <div className="min-w-0 flex-1">
                                {item.itemType === 'SubHeader' ? (
                                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                                    {item.title}
                                  </p>
                                ) : (
                                  <>
                                    <p className="truncate font-medium text-[var(--text-primary)]">
                                      {item.title}
                                    </p>
                                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                      {formatModuleItemTypeLabel(item.itemType)}
                                    </p>
                                  </>
                                )}
                              </div>

                              <div className="flex items-center gap-3 shrink-0">
                                {linkedPage ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedPageId(linkedPage.id);
                                      setActiveTab('pages');
                                    }}
                                    className="text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                                  >
                                    Read page
                                  </button>
                                ) : null}
                                {safeLink ? (
                                  <a
                                    href={safeLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  >
                                    <span>Open</span>
                                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                ) : null}
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    ) : (
                      <p className="mt-2 text-xs text-[var(--text-secondary)]">
                        No items listed inside this module.
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No modules were synced for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'pages' ? (
        <Card>
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Course pages ({pages.length})</CardTitle>
          </div>
          <CardDescription>
            Select a page to read its sanitized content in FolioNote.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('pages')}
            {pages.length > 0 ? (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <ul className="divide-y divide-[var(--border-hairline)] lg:col-span-4">
                  {pages.map((page) => {
                    const isSelected = selectedPage?.id === page.id;
                    const updated = formatSchoolDateTime(page.updatedAtLms, course.timeZone);
                    return (
                      <li key={page.id} className="py-1.5 first:pt-0 last:pb-0">
                        <button
                          type="button"
                          onClick={() => setSelectedPageId(page.id)}
                          className={`w-full rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-soft-text)]'
                              : 'hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                          }`}
                        >
                          <p className="truncate text-sm font-semibold">{page.title}</p>
                          {updated ? (
                            <p className="mt-0.5 font-mono text-xs tabular-nums opacity-80">
                              Updated {updated.formatted}
                            </p>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 lg:col-span-8">
                  {selectedPage ? (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3">
                        <h3 className="text-lg font-semibold text-[var(--text-primary)]">
                          {selectedPage.title}
                        </h3>
                        {isSafeHttpUrl(selectedPage.sourceUrl) ? (
                          <a
                            href={selectedPage.sourceUrl!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
                          >
                            <span>Open in Canvas</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>
                      <div className="mt-4">
                        <SanitizedHtmlViewer
                          html={selectedPage.bodyHtmlSanitized}
                          emptyMessage="This Canvas page has no text body."
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No pages were synced for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'files' ? (
        <Card>
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Course files ({files.length})</CardTitle>
          </div>
          <CardDescription>
            Metadata only is cached. Available files stream on demand through FolioNote without
            storing Canvas tokens or raw file URLs in your browser.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('files')}
            {fileDownloadError ? (
              <p
                role="alert"
                className="mb-4 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
              >
                {fileDownloadError}
              </p>
            ) : null}
            {files.length > 0 ? (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {files.map((file) => {
                  const isAvailable = file.accessState === 'available';
                  const isDownloading = downloadingFileId === file.id;
                  const meta = [
                    file.folderPath,
                    file.sizeBytes !== null ? formatFileSize(file.sizeBytes) : null,
                    file.contentType,
                    formatFileAccessStateLabel(file.accessState),
                  ].filter((v): v is string => Boolean(v && v.trim()));

                  return (
                    <li
                      key={file.id}
                      className="flex flex-col gap-3 py-3.5 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {file.displayName}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                          {meta.join(' · ')}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {isAvailable ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={isDownloading}
                            disabled={Boolean(downloadingFileId)}
                            onClick={() => void handleFileDownload(file.id, file.displayName)}
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{isDownloading ? 'Downloading…' : 'Download'}</span>
                          </Button>
                        ) : (
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            {formatFileAccessStateLabel(file.accessState)} in Canvas
                          </span>
                        )}

                        {isSafeHttpUrl(file.sourceUrl) ? (
                          <a
                            href={file.sourceUrl!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                          >
                            <span>Canvas</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No files were synced for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'announcements' ? (
        <Card>
          <div className="flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Announcements ({sortedAnnouncements.length})</CardTitle>
          </div>
          <CardDescription>Most recent teacher announcements first.</CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('announcements')}
            {sortedAnnouncements.length > 0 ? (
              <div className="divide-y divide-[var(--border-hairline)]">
                {sortedAnnouncements.map((item) => {
                  const posted = formatSchoolDateTime(item.postedAt, course.timeZone);
                  return (
                    <article key={item.id} className="py-4 first:pt-1 last:pb-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          {item.title}
                        </h3>
                        <div className="flex items-center gap-3">
                          {posted ? (
                            <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                              {posted.formatted}
                            </span>
                          ) : null}
                          {isSafeHttpUrl(item.sourceUrl) ? (
                            <a
                              href={item.sourceUrl!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline"
                            >
                              <span>Canvas</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                      </div>
                      <div className="mt-2">
                        <SanitizedHtmlViewer
                          html={item.bodyHtmlSanitized}
                          emptyMessage={item.bodyExcerpt || 'No announcement message body.'}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No announcements were synced for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'links' ? (
        <Card>
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>External links ({externalLinks.length})</CardTitle>
          </div>
          <CardDescription>
            Validated HTTP/HTTPS links extracted from modules, syllabus, pages, and announcements.
          </CardDescription>
          <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
            {renderPermissionNotice('links')}
            {externalLinks.length > 0 ? (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {externalLinks.map((link) => {
                  const safeDest = isSafeHttpUrl(link.destinationUrl);
                  return (
                    <li
                      key={link.id}
                      className="flex flex-col gap-2 py-3 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {link.title}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-xs text-[var(--text-secondary)]">
                          {link.originKind} · {link.destinationUrl}
                        </p>
                      </div>
                      {safeDest ? (
                        <a
                          href={link.destinationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
                        >
                          <span>Open link</span>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="text-xs text-[var(--text-secondary)]">
                          Unsafe link blocked
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No external links were extracted for this course.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {activeTab === 'notes' ? (
        <CourseNoteGroupLinker
          courseId={course.id}
          courseName={course.name}
          initialLinkedGroups={linkedGroups}
          onLinksChanged={handleLinksChanged}
        />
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
