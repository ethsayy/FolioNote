import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckSquare,
  Download,
  FolderInput,
  FolderPlus,
  History,
  NotebookText,
  Pencil,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { filterAndSortNotes, type NoteSortOption } from '../lib/noteFilters';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../lib/workspaceCache';
import type { NoteSummaryRecord, StudyGroupRecord } from '../shared/schemas';
import { getSchoolNoteGroups } from '../features/school/schoolApi';
import type { SchoolCourseNoteGroupLink } from '../features/school/schoolTypes';
import { QuizConfigDialog } from '../components/QuizConfigDialog';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';

type SortOption = NoteSortOption;

export function NotesPage() {
  const [searchParams] = useSearchParams();
  const initialGroupParam = searchParams.get('groupId');

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [activeGroup, setActiveGroup] = useState<string>(initialGroupParam || 'all');

  const cachedNotes = getWorkspaceCache<NoteSummaryRecord[]>('notes-library:notes');
  const cachedGroups = getWorkspaceCache<StudyGroupRecord[]>('notes-library:groups');
  const cachedLinks = getWorkspaceCache<SchoolCourseNoteGroupLink[]>('notes-library:school-links');

  const [allNotes, setAllNotes] = useState<NoteSummaryRecord[]>(() => cachedNotes ?? []);
  const [groups, setGroups] = useState<StudyGroupRecord[]>(() => cachedGroups ?? []);
  const [courseLinks, setCourseLinks] = useState<SchoolCourseNoteGroupLink[]>(
    () => cachedLinks ?? []
  );
  const [loading, setLoading] = useState(() => !(cachedNotes && cachedGroups));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Multi-selection & bulk actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkMoveTarget, setBulkMoveTarget] = useState<string>('');
  const [bulkMoving, setBulkMoving] = useState(false);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Single note delete
  const [noteToDelete, setNoteToDelete] = useState<NoteSummaryRecord | null>(null);
  const [deletingSingle, setDeletingSingle] = useState(false);

  // Create group
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupNotice, setGroupNotice] = useState<string | null>(null);

  // Rename / Delete active custom group
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameGroupName, setRenameGroupName] = useState('');
  const [renamingGroup, setRenamingGroup] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteGroupDialogOpen, setDeleteGroupDialogOpen] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [deleteGroupError, setDeleteGroupError] = useState<string | null>(null);

  // Quiz configuration dialog
  const [quizDialogOpen, setQuizDialogOpen] = useState(false);
  const [quizScopeNoteIds, setQuizScopeNoteIds] = useState<string[]>([]);

  const activeCustomGroup = useMemo(
    () => groups.find((g) => g.id === activeGroup) ?? null,
    [groups, activeGroup]
  );

  const courseLinksByGroupId = useMemo(() => {
    const map = new Map<string, SchoolCourseNoteGroupLink[]>();
    for (const link of courseLinks) {
      const existing = map.get(link.groupId) ?? [];
      existing.push(link);
      map.set(link.groupId, existing);
    }
    return map;
  }, [courseLinks]);

  const activeGroupLinkedCourses = useMemo(
    () => (activeCustomGroup ? courseLinksByGroupId.get(activeCustomGroup.id) ?? [] : []),
    [activeCustomGroup, courseLinksByGroupId]
  );

  const notes = useMemo(
    () =>
      filterAndSortNotes(allNotes, {
        groupId: activeGroup,
        search: searchQuery,
        sort: sortBy,
      }),
    [allNotes, activeGroup, searchQuery, sortBy]
  );

  useEffect(() => {
    const visibleSet = new Set(notes.map((n) => n.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [notes]);

  const loadLibrary = useCallback(async () => {
    setLoadError(null);
    try {
      const [libraryRes, schoolLinksRes] = await Promise.all([
        apiRequest<{ notes: NoteSummaryRecord[]; groups: StudyGroupRecord[] }>(
          '/api/notes?include=groups'
        ),
        getSchoolNoteGroups().catch(() => ({ links: [] as SchoolCourseNoteGroupLink[], groups: [] })),
      ]);
      setAllNotes(libraryRes.notes);
      setGroups(libraryRes.groups);
      setCourseLinks(schoolLinksRes.links);
      setWorkspaceCache('notes-library:notes', libraryRes.notes);
      setWorkspaceCache('notes-library:groups', libraryRes.groups);
      setWorkspaceCache('notes-library:school-links', schoolLinksRes.links);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load your notes library.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const toggleNoteSelection = (noteId: string) => {
    setActionNotice(null);
    setSelectedIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  };

  const allVisibleSelected =
    notes.length > 0 && notes.every((note) => selectedIds.includes(note.id));

  const handleToggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(notes.map((n) => n.id));
    }
  };

  const openQuizDialog = (noteIds: string[]) => {
    setQuizScopeNoteIds(noteIds);
    setQuizDialogOpen(true);
  };

  const handleGroupSubmit = async () => {
    const trimmed = newGroupName.trim();
    if (!trimmed) {
      setGroupNotice('Enter a group name such as Science, Math, or History.');
      return;
    }

    setCreatingGroup(true);
    setGroupNotice(null);
    try {
      const res = await apiRequest<{ group: StudyGroupRecord; created: boolean }>('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setNewGroupName('');
      setGroupDialogOpen(false);
      setActiveGroup(res.group.id);
      setActionNotice(
        res.created
          ? `Created group "${res.group.name}".`
          : `Group "${res.group.name}" already exists.`
      );
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setGroupNotice(err instanceof Error ? err.message : 'Could not create study group.');
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleRenameGroupSubmit = async () => {
    if (!activeCustomGroup) return;
    const trimmed = renameGroupName.trim();
    if (!trimmed) {
      setRenameError('Enter a group name.');
      return;
    }

    setRenamingGroup(true);
    setRenameError(null);
    try {
      const res = await apiRequest<{ group: StudyGroupRecord }>(
        `/api/groups/${encodeURIComponent(activeCustomGroup.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name: trimmed }),
        }
      );
      setRenameDialogOpen(false);
      setActionNotice(`Renamed group to "${res.group.name}".`);
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Could not rename group.');
    } finally {
      setRenamingGroup(false);
    }
  };

  const handleDeleteGroupConfirm = async () => {
    if (!activeCustomGroup) return;
    setDeletingGroup(true);
    setDeleteGroupError(null);
    try {
      await apiRequest<{ deleted: boolean }>(
        `/api/groups/${encodeURIComponent(activeCustomGroup.id)}`,
        { method: 'DELETE' }
      );
      const deletedName = activeCustomGroup.name;
      setDeleteGroupDialogOpen(false);
      setActiveGroup('all');
      setActionNotice(
        `Deleted group "${deletedName}". Its notes were kept intact as Ungrouped.`
      );
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setDeleteGroupError(err instanceof Error ? err.message : 'Could not delete group.');
    } finally {
      setDeletingGroup(false);
    }
  };

  const handleBulkMove = async () => {
    if (selectedIds.length === 0) return;
    setBulkMoving(true);
    setActionNotice(null);
    try {
      const targetGroupId = bulkMoveTarget ? bulkMoveTarget : null;
      const res = await apiRequest<{ updatedCount: number }>('/api/notes/bulk-move', {
        method: 'POST',
        body: JSON.stringify({
          noteIds: selectedIds,
          groupId: targetGroupId,
        }),
      });
      const targetName =
        groups.find((g) => g.id === targetGroupId)?.name ?? 'Ungrouped';
      setSelectedIds([]);
      setActionNotice(
        `Moved ${res.updatedCount} note${res.updatedCount === 1 ? '' : 's'} to ${targetName}.`
      );
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Could not move selected notes.');
    } finally {
      setBulkMoving(false);
    }
  };

  const handleBulkDeleteConfirm = async () => {
    if (selectedIds.length === 0) return;
    setBulkDeleting(true);
    try {
      const res = await apiRequest<{ deletedCount: number }>('/api/notes/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ noteIds: selectedIds }),
      });
      setBulkDeleteDialogOpen(false);
      setSelectedIds([]);
      setActionNotice(
        `Deleted ${res.deletedCount} note${res.deletedCount === 1 ? '' : 's'} and their DOCX exports.`
      );
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Could not delete selected notes.');
      setBulkDeleteDialogOpen(false);
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleSingleDeleteConfirm = async () => {
    if (!noteToDelete) return;
    setDeletingSingle(true);
    try {
      await apiRequest<{ deleted: boolean }>(
        `/api/notes/${encodeURIComponent(noteToDelete.id)}`,
        { method: 'DELETE' }
      );
      const removedTitle = noteToDelete.title;
      setNoteToDelete(null);
      setSelectedIds((prev) => prev.filter((id) => id !== noteToDelete.id));
      setActionNotice(`Deleted "${removedTitle}".`);
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      await loadLibrary();
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Could not delete note.');
      setNoteToDelete(null);
    } finally {
      setDeletingSingle(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Notes Library
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Search, organize into study groups, open and edit notes, or download DOCX exports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/quizzes"
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
          >
            <History className="h-4 w-4" aria-hidden="true" />
            <span>Quiz history</span>
          </Link>
          <Button
            variant="secondary"
            onClick={() => {
              setGroupNotice(null);
              setGroupDialogOpen(true);
            }}
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>New group</span>
          </Button>
          <Button
            variant="primary"
            disabled={notes.length === 0}
            onClick={() => openQuizDialog(selectedIds)}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>
              {selectedIds.length > 0
                ? `Generate quiz (${selectedIds.length})`
                : 'Generate quiz'}
            </span>
          </Button>
        </div>
      </section>

      {/* Filter & Search Toolbar */}
      <section className="space-y-3">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="tablist"
            aria-label="Study group filters"
            className="inline-flex max-w-full flex-wrap items-center gap-1 self-start rounded-lg bg-[var(--bg-subtle)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'all'}
              onClick={() => setActiveGroup('all')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                activeGroup === 'all'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              All notes
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'ungrouped'}
              onClick={() => setActiveGroup('ungrouped')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                activeGroup === 'ungrouped'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Ungrouped
            </button>
            {groups.map((grp) => (
              <button
                key={grp.id}
                type="button"
                role="tab"
                aria-selected={activeGroup === grp.id}
                onClick={() => setActiveGroup(grp.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  activeGroup === grp.id
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {grp.name} ({grp.noteCount})
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search notes"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes by title or text…"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-9 pr-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20 sm:w-64"
              />
            </div>

            <select
              aria-label="Sort notes"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="modified">Recently modified</option>
              <option value="alpha">Alphabetical (A–Z)</option>
            </select>
          </div>
        </div>

        {/* Active custom group management + Select all bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {notes.length > 0 ? (
              <button
                type="button"
                onClick={handleToggleSelectAllVisible}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {allVisibleSelected ? (
                  <CheckSquare className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                ) : (
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{allVisibleSelected ? 'Deselect all' : 'Select all visible'}</span>
              </button>
            ) : null}

            {activeCustomGroup ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[var(--text-secondary)]">
                  Group:{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {activeCustomGroup.name}
                  </span>
                </span>
                {activeGroupLinkedCourses.length > 0 ? (
                  <span className="text-[var(--text-secondary)]">
                    · Linked courses:{' '}
                    {activeGroupLinkedCourses.map((c, idx) => (
                      <span key={c.id}>
                        {idx > 0 ? ', ' : ''}
                        <Link
                          to={`/school/courses/${c.courseId}`}
                          className="font-medium text-[var(--accent-primary)] hover:underline"
                        >
                          {c.courseCode || c.courseName}
                        </Link>
                      </span>
                    ))}
                  </span>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRenameGroupName(activeCustomGroup.name);
                    setRenameError(null);
                    setRenameDialogOpen(true);
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rename group</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDeleteGroupError(null);
                    setDeleteGroupDialogOpen(true);
                  }}
                  className="text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete group</span>
                </Button>
              </div>
            ) : null}
          </div>

          <span className="text-xs text-[var(--text-secondary)]">
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {notes.length}
            </span>{' '}
            note{notes.length === 1 ? '' : 's'} shown
          </span>
        </div>

        {/* Contextual Bulk Action Bar */}
        {selectedIds.length > 0 ? (
          <div
            role="region"
            aria-label="Bulk actions for selected notes"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-soft)]/55 px-4 py-3"
          >
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold text-[var(--text-primary)]">
                <span className="font-mono tabular-nums">{selectedIds.length}</span> selected
              </span>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
              >
                Clear
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Destination study group for bulk move"
                  value={bulkMoveTarget}
                  onChange={(e) => setBulkMoveTarget(e.target.value)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="">Ungrouped</option>
                  {groups.map((grp) => (
                    <option key={grp.id} value={grp.id}>
                      {grp.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={bulkMoving}
                  onClick={() => void handleBulkMove()}
                >
                  <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Move</span>
                </Button>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => openQuizDialog(selectedIds)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Combined quiz</span>
              </Button>

              <Button
                variant="danger"
                size="sm"
                onClick={() => setBulkDeleteDialogOpen(true)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Delete selected</span>
              </Button>
            </div>
          </div>
        ) : null}

        {actionNotice ? (
          <p
            role="status"
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
          >
            {actionNotice}
          </p>
        ) : null}
      </section>

      {/* Scrollable Library Region */}
      <section aria-label="Notes collection" className="max-h-[60vh] overflow-y-auto pr-0.5">
        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : loadError ? (
          <Card className="p-8 text-center">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {loadError}
            </p>
          </Card>
        ) : notes.length === 0 ? (
          <Card className="p-10 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
              <NotebookText className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">
              {searchQuery.trim()
                ? `No notes matching "${searchQuery}"`
                : 'No saved notes in this view yet'}
            </h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
              Upload lesson slides, handouts, or scans on Home to generate structured study notes
              and DOCX exports.
            </p>
            <div className="mt-5 flex justify-center">
              <Link
                to="/"
                className="inline-flex items-center justify-center rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap shrink-0"
              >
                Go to Quick Upload
              </Link>
            </div>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {notes.map((note) => {
              const isSelected = selectedIds.includes(note.id);
              return (
                <Card
                  key={note.id}
                  interactive
                  className={`flex flex-col justify-between gap-4 ${
                    isSelected ? 'ring-2 ring-[var(--accent-primary)]/45' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleNoteSelection(note.id)}
                        aria-label={`Select ${note.title}`}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)] cursor-pointer"
                      />
                      <div className="min-w-0 flex-1">
                        <Link
                          to={`/notes/${note.id}`}
                          className="block text-base font-semibold text-[var(--text-primary)] hover:text-[var(--accent-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
                        >
                          {note.title}
                        </Link>

                        <p className="mt-1 text-xs text-[var(--text-secondary)]">
                          {note.groupName ?? 'Ungrouped'} · {note.formattingProfileName} ·{' '}
                          <span className="font-mono tabular-nums">Rev {note.revision}</span> ·{' '}
                          {new Date(note.updatedAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>

                    {note.excerpt ? (
                      <p className="mt-3 line-clamp-3 pl-7 text-sm leading-relaxed text-[var(--text-secondary)]">
                        {note.excerpt}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
                    <span className="truncate text-[var(--text-secondary)]">
                      {note.sourceFileNames.length > 0
                        ? `Sources: ${note.sourceFileNames.join(', ')}`
                        : 'Generated study note'}
                    </span>

                    <div className="flex items-center gap-3 shrink-0">
                      {note.docxExportStatus === 'ready' ? (
                        <a
                          href={`/api/notes/${encodeURIComponent(note.id)}/docx?rev=${note.revision}`}
                          download
                          className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)] whitespace-nowrap"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>DOCX</span>
                        </a>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setNoteToDelete(note)}
                        aria-label={`Delete ${note.title}`}
                        className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-red-600 dark:hover:text-red-400 cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                      <Link
                        to={`/notes/${note.id}`}
                        className="font-semibold text-[var(--accent-primary)] hover:underline whitespace-nowrap"
                      >
                        Edit note
                      </Link>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Create Group Dialog */}
      <Dialog
        open={groupDialogOpen}
        onClose={() => setGroupDialogOpen(false)}
        title="Create study group"
        description="Organize related notes by subject or course."
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="notes-new-group-input"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Group name
            </label>
            <input
              id="notes-new-group-input"
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="e.g. Science, Math, English, History"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
          </div>

          {groupNotice ? (
            <p className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-primary)]">
              {groupNotice}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="ghost" onClick={() => setGroupDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={creatingGroup}
              onClick={() => void handleGroupSubmit()}
            >
              Create group
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Rename Group Dialog */}
      <Dialog
        open={renameDialogOpen}
        onClose={() => {
          if (!renamingGroup) setRenameDialogOpen(false);
        }}
        title="Rename study group"
        description="Update the display name for this study group across your library."
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="notes-rename-group-input"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Group name
            </label>
            <input
              id="notes-rename-group-input"
              type="text"
              value={renameGroupName}
              onChange={(e) => setRenameGroupName(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
          </div>

          {renameError ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              {renameError}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={renamingGroup}
              onClick={() => setRenameDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={renamingGroup}
              onClick={() => void handleRenameGroupSubmit()}
            >
              Save name
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Delete Group Confirmation Dialog */}
      <Dialog
        open={deleteGroupDialogOpen}
        onClose={() => {
          if (!deletingGroup) setDeleteGroupDialogOpen(false);
        }}
        title="Delete study group"
        description="Deleting a group keeps all its notes intact."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            Delete the group{' '}
            <span className="font-semibold">&ldquo;{activeCustomGroup?.name}&rdquo;</span>? Any
            notes assigned to this group will remain saved in your library as{' '}
            <span className="font-semibold">Ungrouped</span>.
          </p>

          {deleteGroupError ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              {deleteGroupError}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={deletingGroup}
              onClick={() => setDeleteGroupDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deletingGroup}
              onClick={() => void handleDeleteGroupConfirm()}
            >
              Delete group
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Single Note Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(noteToDelete)}
        onClose={() => {
          if (!deletingSingle) setNoteToDelete(null);
        }}
        title="Delete study note"
        description="This permanently removes the note and its exported DOCX file."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            Delete{' '}
            <span className="font-semibold">&ldquo;{noteToDelete?.title}&rdquo;</span>? This
            action cannot be undone.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={deletingSingle}
              onClick={() => setNoteToDelete(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deletingSingle}
              onClick={() => void handleSingleDeleteConfirm()}
            >
              Delete note
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Bulk Delete Confirmation Dialog */}
      <Dialog
        open={bulkDeleteDialogOpen}
        onClose={() => {
          if (!bulkDeleting) setBulkDeleteDialogOpen(false);
        }}
        title="Delete selected notes"
        description="This permanently removes all selected notes and their DOCX exports."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            Delete{' '}
            <span className="font-mono font-semibold tabular-nums">
              {selectedIds.length}
            </span>{' '}
            selected note{selectedIds.length === 1 ? '' : 's'}? This action cannot be undone.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={bulkDeleting}
              onClick={() => setBulkDeleteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={bulkDeleting}
              onClick={() => void handleBulkDeleteConfirm()}
            >
              Delete {selectedIds.length} note{selectedIds.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      </Dialog>

      <QuizConfigDialog
        open={quizDialogOpen}
        onClose={() => setQuizDialogOpen(false)}
        availableNotes={notes.map((n) => ({
          id: n.id,
          title: n.title,
          groupName: n.groupName,
        }))}
        initialNoteIds={quizScopeNoteIds}
        allowNoteSelection
      />
    </div>
  );
}
