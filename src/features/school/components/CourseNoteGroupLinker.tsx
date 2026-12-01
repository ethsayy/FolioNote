import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Link2, NotebookText, Unlink } from 'lucide-react';
import { invalidateWorkspaceCache } from '../../../lib/workspaceCache';
import { Button } from '../../../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../../../components/ui/Card';
import {
  getCourseNoteGroups,
  linkCourseNoteGroup,
  unlinkCourseNoteGroup,
} from '../schoolApi';
import type {
  SchoolCourseNoteGroupLink,
  SchoolStudyGroupOption,
} from '../schoolTypes';

interface CourseNoteGroupLinkerProps {
  courseId: string;
  courseName: string;
  initialLinkedGroups: SchoolCourseNoteGroupLink[];
  onLinksChanged?: (linkedGroups: SchoolCourseNoteGroupLink[]) => void;
}

export function CourseNoteGroupLinker({
  courseId,
  courseName,
  initialLinkedGroups,
  onLinksChanged,
}: CourseNoteGroupLinkerProps) {
  const [linkedGroups, setLinkedGroups] =
    useState<SchoolCourseNoteGroupLink[]>(initialLinkedGroups);
  const [allGroups, setAllGroups] = useState<SchoolStudyGroupOption[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [unlinkingGroupId, setUnlinkingGroupId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadNoteGroups = useCallback(async () => {
    setLoadingGroups(true);
    setError(null);
    try {
      const res = await getCourseNoteGroups(courseId);
      setLinkedGroups(res.linkedGroups);
      setAllGroups(res.allGroups);
      onLinksChanged?.(res.linkedGroups);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load your Notes groups right now.'
      );
    } finally {
      setLoadingGroups(false);
    }
  }, [courseId, onLinksChanged]);

  useEffect(() => {
    setLinkedGroups(initialLinkedGroups);
  }, [initialLinkedGroups]);

  useEffect(() => {
    void loadNoteGroups();
  }, [loadNoteGroups]);

  const unlinkedGroups = useMemo(() => {
    const linkedIds = new Set(linkedGroups.map((l) => l.groupId));
    return allGroups.filter((g) => !linkedIds.has(g.id));
  }, [allGroups, linkedGroups]);

  useEffect(() => {
    if (unlinkedGroups.length === 0) {
      setSelectedGroupId('');
      return;
    }
    if (!unlinkedGroups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(unlinkedGroups[0].id);
    }
  }, [unlinkedGroups, selectedGroupId]);

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroupId) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const res = await linkCourseNoteGroup(courseId, selectedGroupId);
      setLinkedGroups(res.linkedGroups);
      onLinksChanged?.(res.linkedGroups);
      invalidateWorkspaceCache('notes-library:school-links');
      invalidateWorkspaceCache('school:courses');
      const linkedName =
        res.link?.groupName ??
        allGroups.find((g) => g.id === selectedGroupId)?.name ??
        'Study group';
      setNotice(`Linked "${linkedName}" to ${courseName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not link that Notes group.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlink = async (link: SchoolCourseNoteGroupLink) => {
    setUnlinkingGroupId(link.groupId);
    setError(null);
    setNotice(null);
    try {
      const res = await unlinkCourseNoteGroup(courseId, link.groupId);
      setLinkedGroups(res.linkedGroups);
      onLinksChanged?.(res.linkedGroups);
      invalidateWorkspaceCache('notes-library:school-links');
      invalidateWorkspaceCache('school:courses');
      setNotice(
        `Unlinked "${link.groupName}" from ${courseName}. Your study group and notes remain untouched in Notes.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unlink that Notes group.');
    } finally {
      setUnlinkingGroupId(null);
    }
  };

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <NotebookText className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Linked Notes groups ({linkedGroups.length})</CardTitle>
          </div>
          <CardDescription>
            Link FolioNote study groups to {courseName}. One group can link to multiple courses,
            and unlinking never moves or deletes your notes.
          </CardDescription>
        </div>

        <Link
          to="/notes"
          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
        >
          <span>Open Notes</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="mt-4 space-y-5 border-t border-[var(--border-hairline)] pt-4">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}

        {notice ? (
          <p
            role="status"
            className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200"
          >
            {notice}
          </p>
        ) : null}

        {/* Link form */}
        <form
          onSubmit={(e) => void handleLink(e)}
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            Link a Notes group
          </p>
          {loadingGroups ? (
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              Loading your Notes groups…
            </p>
          ) : allGroups.length === 0 ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[var(--text-secondary)]">
                You haven&apos;t created any custom Notes groups yet. Create a study group in Notes
                first, then link it here.
              </p>
              <Link
                to="/notes"
                className="text-xs font-semibold text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
              >
                Create group in Notes
              </Link>
            </div>
          ) : unlinkedGroups.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              All of your existing Notes groups are already linked to this course.
            </p>
          ) : (
            <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <select
                aria-label="Select a Notes group to link"
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              >
                {unlinkedGroups.map((grp) => (
                  <option key={grp.id} value={grp.id}>
                    {grp.name} ({grp.noteCount} {grp.noteCount === 1 ? 'note' : 'notes'})
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="sm" loading={submitting}>
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Link Notes group</span>
              </Button>
            </div>
          )}
        </form>

        {/* Linked groups list */}
        {linkedGroups.length > 0 ? (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {linkedGroups.map((link) => (
              <li
                key={link.id}
                className="flex flex-col gap-2 py-3 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {link.groupName}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <Link
                    to={`/notes?groupId=${encodeURIComponent(link.groupId)}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>Open in Notes</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={unlinkingGroupId === link.groupId}
                    disabled={Boolean(unlinkingGroupId)}
                    onClick={() => void handleUnlink(link)}
                  >
                    <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Unlink</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">
            No study note groups are linked to this course yet.
          </p>
        )}
      </div>
    </Card>
  );
}
