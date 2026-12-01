import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../lib/workspaceCache';
import type {
  NoteRecord,
  QuizSummaryRecord,
  StudyGroupRecord,
  TiptapDoc,
} from '../shared/schemas';
import { QuizConfigDialog } from '../components/QuizConfigDialog';
import { TiptapJsonViewer } from '../components/TiptapJsonViewer';
import { TiptapNoteEditor } from '../components/TiptapNoteEditor';
import { TypewriterPlaybackBar } from '../components/TypewriterPlaybackBar';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';
import { TypewriterSoundEngine } from '../utils/keyboardSound';
import {
  BASE_CHARS_PER_SECOND,
  STEP_SECONDS,
  countDocCharacters,
  getCharacterAtOffset,
  sliceTiptapDoc,
  stepCharactersBySeconds,
} from '../utils/typewriterPlayback';

type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error' | 'conflict';

interface NoteDraft {
  title: string;
  groupId: string | null;
  editorJson: TiptapDoc;
}

export function NoteDetailPage() {
  const { noteId } = useParams<{ noteId: string }>();
  const navigate = useNavigate();

  const [note, setNote] = useState<NoteRecord | null>(null);
  const [groups, setGroups] = useState<StudyGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [editorJson, setEditorJson] = useState<TiptapDoc | null>(null);
  const [editorSyncVersion, setEditorSyncVersion] = useState(0);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictNote, setConflictNote] = useState<NoteRecord | null>(null);

  const [retryingExport, setRetryingExport] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [quizDialogOpen, setQuizDialogOpen] = useState(false);
  const [noteQuizzes, setNoteQuizzes] = useState<QuizSummaryRecord[]>([]);

  // Typewriter / Live Playback state
  const [playbackMode, setPlaybackMode] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [visibleChars, setVisibleChars] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [soundVolume, setSoundVolume] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('folionote_typewriter_volume');
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
          return parsed;
        }
      }
    } catch {
      // Ignore storage errors
    }
    return 50;
  });

  const draftRef = useRef<NoteDraft | null>(null);
  const revisionRef = useRef<number>(1);
  const isSavingRef = useRef(false);
  const queuedSaveRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const playbackModeRef = useRef(false);
  const visibleCharsFloatRef = useRef(0);
  const speedRef = useRef(1);
  const lastNonZeroVolumeRef = useRef(50);
  const soundEngineRef = useRef<TypewriterSoundEngine | null>(null);
  const cursorRef = useRef<HTMLSpanElement | null>(null);
  const lastAutoScrollMsRef = useRef(0);
  const autoFollowRef = useRef(true);
  const lastScrollYRef = useRef(0);
  const programmaticScrollUntilRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);

  const clearAutosaveTimer = () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!noteId) return;
    let active = true;
    clearAutosaveTimer();
    setPlaybackMode(false);
    setIsPlaying(false);
    setVisibleChars(0);
    visibleCharsFloatRef.current = 0;
    const cachedNote = getWorkspaceCache<NoteRecord>(`note:${noteId}`);
    const cachedGroups = getWorkspaceCache<StudyGroupRecord[]>('notes-library:groups');
    const cachedQuizzes = getWorkspaceCache<QuizSummaryRecord[]>(`note:${noteId}:quizzes`);

    if (cachedNote) {
      setNote(cachedNote);
      setTitle(cachedNote.title);
      setGroupId(cachedNote.groupId);
      setEditorJson(cachedNote.editorJson);
      draftRef.current = {
        title: cachedNote.title,
        groupId: cachedNote.groupId,
        editorJson: cachedNote.editorJson,
      };
      revisionRef.current = cachedNote.revision;
      setEditorSyncVersion((v) => v + 1);
      if (cachedGroups) setGroups(cachedGroups);
      if (cachedQuizzes) setNoteQuizzes(cachedQuizzes);
      setLoading(false);
    } else {
      setLoading(true);
    }

    setLoadError(null);
    setConflictNote(null);
    setSaveError(null);
    setSaveStatus('saved');

    Promise.all([
      apiRequest<{ note: NoteRecord }>(`/api/notes/${encodeURIComponent(noteId)}`),
      apiRequest<{ groups: StudyGroupRecord[] }>('/api/groups'),
      apiRequest<{ quizzes: QuizSummaryRecord[] }>(
        `/api/quizzes?noteId=${encodeURIComponent(noteId)}`
      ).catch(() => ({ quizzes: [] })),
    ])
      .then(([noteRes, groupsRes, quizzesRes]) => {
        if (!active) return;
        const loaded = noteRes.note;
        setWorkspaceCache(`note:${noteId}`, loaded);
        setWorkspaceCache('notes-library:groups', groupsRes.groups);
        setWorkspaceCache(`note:${noteId}:quizzes`, quizzesRes.quizzes);

        setGroups(groupsRes.groups);
        setNoteQuizzes(quizzesRes.quizzes);

        const isDirty = autosaveTimerRef.current !== null || isSavingRef.current;
        if (!isDirty && (!cachedNote || loaded.revision !== cachedNote.revision)) {
          setNote(loaded);
          setTitle(loaded.title);
          setGroupId(loaded.groupId);
          setEditorJson(loaded.editorJson);
          draftRef.current = {
            title: loaded.title,
            groupId: loaded.groupId,
            editorJson: loaded.editorJson,
          };
          revisionRef.current = loaded.revision;
          setEditorSyncVersion((v) => v + 1);
        } else if (!cachedNote) {
          setNote(loaded);
        }
      })
      .catch((err) => {
        if (active && !cachedNote) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load note.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      clearAutosaveTimer();
    };
  }, [noteId]);

  const performSave = useCallback(
    async (overrideExpectedRevision?: number) => {
      if (!noteId || !draftRef.current) return;

      if (isSavingRef.current && overrideExpectedRevision === undefined) {
        queuedSaveRef.current = true;
        return;
      }

      clearAutosaveTimer();

      const snapshot: NoteDraft = {
        title: draftRef.current.title,
        groupId: draftRef.current.groupId,
        editorJson: draftRef.current.editorJson,
      };
      const cleanTitle = snapshot.title.trim();
      if (!cleanTitle) {
        setSaveStatus('error');
        setSaveError('Note title cannot be empty.');
        return;
      }

      const expectedRevision = overrideExpectedRevision ?? revisionRef.current;

      isSavingRef.current = true;
      queuedSaveRef.current = false;
      setSaveStatus('saving');
      setSaveError(null);
      setConflictNote(null);

      try {
        const res = await apiRequest<{ note: NoteRecord }>(
          `/api/notes/${encodeURIComponent(noteId)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              title: cleanTitle,
              groupId: snapshot.groupId,
              editorJson: snapshot.editorJson,
              expectedRevision,
            }),
          }
        );

        revisionRef.current = res.note.revision;
        setNote(res.note);
        setWorkspaceCache(`note:${noteId}`, res.note);
        invalidateWorkspaceCache('notes-library:');
        invalidateWorkspaceCache('home:dashboard');

        const current = draftRef.current;
        const modifiedDuringSave =
          queuedSaveRef.current ||
          !current ||
          current.title !== snapshot.title ||
          current.groupId !== snapshot.groupId ||
          current.editorJson !== snapshot.editorJson;

        isSavingRef.current = false;

        if (modifiedDuringSave) {
          queuedSaveRef.current = false;
          setSaveStatus('unsaved');
          void performSave();
        } else {
          setSaveStatus('saved');
        }
      } catch (err) {
        isSavingRef.current = false;
        queuedSaveRef.current = false;

        if (err instanceof ApiError && err.status === 409) {
          const payload = err.data as { currentNote?: NoteRecord } | undefined;
          if (payload?.currentNote) {
            setConflictNote(payload.currentNote);
          }
          setSaveStatus('conflict');
          setSaveError(err.message);
          return;
        }

        setSaveStatus('error');
        setSaveError(err instanceof Error ? err.message : 'Could not save your changes.');
      }
    },
    [noteId]
  );

  const scheduleAutosave = useCallback(
    (nextDraft: NoteDraft) => {
      if (playbackModeRef.current) {
        return;
      }
      draftRef.current = nextDraft;
      setSaveStatus((prev) => (prev === 'saving' ? prev : 'unsaved'));
      setSaveError(null);
      clearAutosaveTimer();

      if (saveStatus === 'conflict' || conflictNote) {
        return;
      }

      autosaveTimerRef.current = window.setTimeout(() => {
        void performSave();
      }, 900);
    },
    [performSave, saveStatus, conflictNote]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!playbackModeRef.current) {
          void performSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [performSave]);

  const handleTitleChange = (nextTitle: string) => {
    if (playbackModeRef.current) return;
    setTitle(nextTitle);
    if (!draftRef.current) return;
    scheduleAutosave({
      ...draftRef.current,
      title: nextTitle,
    });
  };

  const handleGroupChange = (nextGroupValue: string) => {
    if (playbackModeRef.current) return;
    const nextGroupId = nextGroupValue ? nextGroupValue : null;
    setGroupId(nextGroupId);
    if (!draftRef.current) return;
    scheduleAutosave({
      ...draftRef.current,
      groupId: nextGroupId,
    });
  };

  const handleEditorChange = useCallback(
    (nextDoc: TiptapDoc) => {
      if (playbackModeRef.current) return;
      setEditorJson(nextDoc);
      if (!draftRef.current) return;
      scheduleAutosave({
        ...draftRef.current,
        editorJson: nextDoc,
      });
    },
    [scheduleAutosave]
  );

  // Sync typewriter refs and Web Audio sound engine
  useEffect(() => {
    playbackModeRef.current = playbackMode;
  }, [playbackMode]);

  useEffect(() => {
    speedRef.current = playbackSpeed;
  }, [playbackSpeed]);

  useEffect(() => {
    if (soundVolume > 0) {
      lastNonZeroVolumeRef.current = soundVolume;
    }
    soundEngineRef.current?.setVolume(soundVolume);
    try {
      localStorage.setItem('folionote_typewriter_volume', String(soundVolume));
    } catch {
      // Ignore storage errors
    }
  }, [soundVolume]);

  useEffect(() => {
    const engine = new TypewriterSoundEngine();
    engine.setVolume(soundVolume);
    soundEngineRef.current = engine;
    return () => {
      engine.dispose();
      soundEngineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalPlaybackChars = useMemo(() => countDocCharacters(editorJson), [editorJson]);

  const slicedPlayback = useMemo(() => {
    if (!playbackMode || !editorJson) return null;
    return sliceTiptapDoc(editorJson, visibleChars);
  }, [playbackMode, editorJson, visibleChars]);

  const enterPlaybackMode = useCallback(() => {
    if (!editorJson) return;
    if (autosaveTimerRef.current !== null && !conflictNote) {
      void performSave();
    }
    playbackModeRef.current = true;
    autoFollowRef.current = true;
    lastScrollYRef.current = window.scrollY;
    setPlaybackMode(true);
    setIsPlaying(false);
    visibleCharsFloatRef.current = 0;
    setVisibleChars(0);
  }, [editorJson, conflictNote, performSave]);

  const exitPlaybackMode = useCallback(() => {
    playbackModeRef.current = false;
    setIsPlaying(false);
    setPlaybackMode(false);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (totalPlaybackChars === 0) return;
    soundEngineRef.current?.unlock();
    setIsPlaying((prev) => {
      if (prev) return false;
      if (visibleCharsFloatRef.current >= totalPlaybackChars) {
        visibleCharsFloatRef.current = 0;
        setVisibleChars(0);
        autoFollowRef.current = true;
      } else if (visibleCharsFloatRef.current === 0) {
        autoFollowRef.current = true;
      }
      return true;
    });
  }, [totalPlaybackChars]);

  const handleResetPlayback = useCallback(() => {
    setIsPlaying(false);
    autoFollowRef.current = true;
    visibleCharsFloatRef.current = 0;
    setVisibleChars(0);
  }, []);

  const handleRewind3s = useCallback(() => {
    autoFollowRef.current = true;
    const next = stepCharactersBySeconds(
      visibleCharsFloatRef.current,
      totalPlaybackChars,
      -STEP_SECONDS,
      speedRef.current
    );
    visibleCharsFloatRef.current = next;
    setVisibleChars(next);
  }, [totalPlaybackChars]);

  const handleForward3s = useCallback(() => {
    autoFollowRef.current = true;
    const next = stepCharactersBySeconds(
      visibleCharsFloatRef.current,
      totalPlaybackChars,
      STEP_SECONDS,
      speedRef.current
    );
    visibleCharsFloatRef.current = next;
    setVisibleChars(next);
    if (next >= totalPlaybackChars) {
      setIsPlaying(false);
    }
  }, [totalPlaybackChars]);

  const handleSeekPlayback = useCallback(
    (nextChars: number) => {
      autoFollowRef.current = true;
      const clamped = Math.max(0, Math.min(totalPlaybackChars, Math.floor(nextChars)));
      visibleCharsFloatRef.current = clamped;
      setVisibleChars(clamped);
      if (clamped >= totalPlaybackChars) {
        setIsPlaying(false);
      }
    },
    [totalPlaybackChars]
  );

  const handleToggleMute = useCallback(() => {
    setSoundVolume((prev) => (prev === 0 ? lastNonZeroVolumeRef.current || 50 : 0));
  }, []);

  // Typewriter animation loop
  useEffect(() => {
    if (!playbackMode || !isPlaying || !editorJson || totalPlaybackChars === 0) {
      return;
    }

    let rafId = 0;
    let lastTimestamp: number | null = null;

    const tick = (timestamp: number) => {
      if (lastTimestamp === null) {
        lastTimestamp = timestamp;
      }
      const deltaSeconds = Math.min(0.1, Math.max(0, (timestamp - lastTimestamp) / 1000));
      lastTimestamp = timestamp;

      const prevWhole = Math.floor(visibleCharsFloatRef.current);
      const advance = deltaSeconds * BASE_CHARS_PER_SECOND * speedRef.current;
      const nextFloat = Math.min(totalPlaybackChars, visibleCharsFloatRef.current + advance);
      visibleCharsFloatRef.current = nextFloat;
      const nextWhole = Math.floor(nextFloat);

      if (nextWhole > prevWhole) {
        setVisibleChars(nextWhole);
        const charInfo = getCharacterAtOffset(editorJson, nextWhole - 1);
        soundEngineRef.current?.playKeyClick(charInfo?.char, charInfo?.blockType);
      }

      if (nextWhole >= totalPlaybackChars) {
        setIsPlaying(false);
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [playbackMode, isPlaying, editorJson, totalPlaybackChars]);

  // Pause auto-scroll whenever the user scrolls up (mobile swipe or wheel),
  // and resume automatically if they scroll back down to the active typing cursor.
  useEffect(() => {
    if (!playbackMode) return;
    lastScrollYRef.current = window.scrollY;

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        autoFollowRef.current = false;
      } else if (e.deltaY > 0 && !autoFollowRef.current) {
        const el = cursorRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.top >= 40 && rect.bottom <= window.innerHeight - 40) {
            autoFollowRef.current = true;
          }
        }
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (touchStartYRef.current === null || !e.touches[0]) return;
      const dy = e.touches[0].clientY - touchStartYRef.current;
      // Finger dragging downward scrolls the page upward
      if (dy > 8) {
        autoFollowRef.current = false;
      }
    };

    const handleScroll = () => {
      const now = performance.now();
      const currentY = window.scrollY;
      if (now <= programmaticScrollUntilRef.current) {
        lastScrollYRef.current = currentY;
        return;
      }
      const deltaY = currentY - lastScrollYRef.current;
      lastScrollYRef.current = currentY;

      if (deltaY < -3) {
        autoFollowRef.current = false;
        return;
      }

      if (!autoFollowRef.current && deltaY > 3) {
        const el = cursorRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.top >= 40 && rect.bottom <= window.innerHeight - 40) {
            autoFollowRef.current = true;
          }
        }
      }
    };

    window.addEventListener('wheel', handleWheel, { passive: true });
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('scroll', handleScroll);
    };
  }, [playbackMode]);

  // Keep active typing cursor visible while playing long notes unless user scrolled up
  useEffect(() => {
    if (!playbackMode || !isPlaying || !autoFollowRef.current) return;
    const now = performance.now();
    if (now - lastAutoScrollMsRef.current < 260) return;
    const el = cursorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 90) {
      lastAutoScrollMsRef.current = now;
      programmaticScrollUntilRef.current = now + 180;
      el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      lastScrollYRef.current = window.scrollY;
    }
  }, [playbackMode, isPlaying, visibleChars]);

  // Keyboard shortcuts for Typewriter Playback mode
  useEffect(() => {
    if (!playbackMode || deleteDialogOpen || quizDialogOpen) return;

    const onPlaybackKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
        if (tag === 'INPUT') {
          const inputType = (target as HTMLInputElement).type;
          if (inputType !== 'range') return;
        }
      }

      if (e.code === 'Space' || e.key === ' ') {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) {
          return;
        }
        e.preventDefault();
        handleTogglePlay();
        return;
      }

      if (target?.tagName === 'INPUT') {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleRewind3s();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleForward3s();
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleResetPlayback();
      }
    };

    window.addEventListener('keydown', onPlaybackKeyDown);
    return () => window.removeEventListener('keydown', onPlaybackKeyDown);
  }, [
    playbackMode,
    deleteDialogOpen,
    quizDialogOpen,
    handleTogglePlay,
    handleRewind3s,
    handleForward3s,
    handleResetPlayback,
  ]);

  const handleLoadServerRevision = () => {
    if (!conflictNote) return;
    clearAutosaveTimer();
    setNote(conflictNote);
    setTitle(conflictNote.title);
    setGroupId(conflictNote.groupId);
    setEditorJson(conflictNote.editorJson);
    draftRef.current = {
      title: conflictNote.title,
      groupId: conflictNote.groupId,
      editorJson: conflictNote.editorJson,
    };
    revisionRef.current = conflictNote.revision;
    setEditorSyncVersion((v) => v + 1);
    setConflictNote(null);
    setSaveError(null);
    setSaveStatus('saved');
  };

  const handleOverwriteWithLocal = () => {
    if (!conflictNote) return;
    void performSave(conflictNote.revision);
  };

  const handleRetryDocx = async () => {
    if (!note) return;
    setRetryingExport(true);
    setExportNotice(null);
    try {
      const res = await apiRequest<{ note: NoteRecord }>(
        `/api/notes/${encodeURIComponent(note.id)}/export-docx`,
        { method: 'POST' }
      );
      setNote(res.note);
      revisionRef.current = res.note.revision;
      setWorkspaceCache(`note:${res.note.id}`, res.note);
      invalidateWorkspaceCache('notes-library:');
      setExportNotice('DOCX export is ready to download.');
    } catch (err) {
      setExportNotice(
        err instanceof Error ? err.message : 'Could not regenerate DOCX export.'
      );
    } finally {
      setRetryingExport(false);
    }
  };

  const handleConfirmDeleteNote = async () => {
    if (!note) return;
    setDeletingNote(true);
    setDeleteError(null);
    try {
      await apiRequest<{ deleted: boolean }>(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: 'DELETE',
      });
      invalidateWorkspaceCache(`note:${note.id}`);
      invalidateWorkspaceCache('notes-library:');
      invalidateWorkspaceCache('home:dashboard');
      navigate('/notes', { replace: true });
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete note.');
      setDeletingNote(false);
    }
  };

  const quizAvailableNotes = useMemo(
    () =>
      note ? [{ id: note.id, title: note.title, groupName: note.groupName }] : [],
    [note]
  );

  const quizInitialNoteIds = useMemo(
    () => (note ? [note.id] : []),
    [note]
  );

  if (loading) {
    return (
      <div className="space-y-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (loadError || !note || !editorJson) {
    return (
      <Card className="p-8 text-center">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Study note not available
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {loadError ?? 'This note could not be found or belongs to another account.'}
        </p>
        <div className="mt-5 flex justify-center">
          <Link
            to="/notes"
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Notes Library</span>
          </Link>
        </div>
      </Card>
    );
  }

  const formattedDate = new Date(note.updatedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const canDownloadLatestDocx =
    note.docxExportStatus === 'ready' && saveStatus !== 'saving';

  const isDefaultFormatting =
    !note.formattingProfileName ||
    note.formattingProfileId === 'default-study-notes' ||
    note.formattingProfileName === 'Default Study Notes';

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="space-y-4 border-b border-[var(--border-hairline)] pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/notes"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Notes</span>
          </Link>

          <div
            aria-live="polite"
            className="inline-flex items-center gap-1.5 text-xs font-medium"
          >
            {saveStatus === 'saving' ? (
              <>
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span className="text-[var(--text-secondary)]">Saving…</span>
              </>
            ) : saveStatus === 'saved' ? (
              <>
                <CheckCircle2
                  className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <span className="text-[var(--text-secondary)]">Saved</span>
              </>
            ) : saveStatus === 'unsaved' ? (
              <>
                <Clock className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                <span className="text-[var(--text-secondary)]">Unsaved changes</span>
              </>
            ) : saveStatus === 'conflict' ? (
              <>
                <AlertTriangle
                  className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <span className="text-amber-700 dark:text-amber-300">Revision conflict</span>
              </>
            ) : (
              <>
                <AlertTriangle
                  className="h-3.5 w-3.5 text-red-600 dark:text-red-400"
                  aria-hidden="true"
                />
                <span className="text-red-600 dark:text-red-400">Save failed</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <label htmlFor="note-editor-title" className="sr-only">
                Note title
              </label>
              <textarea
                id="note-editor-title"
                rows={1}
                value={title}
                maxLength={160}
                ref={(el) => {
                  if (el) {
                    el.style.height = 'auto';
                    el.style.height = `${el.scrollHeight}px`;
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
                onChange={(e) => {
                  e.currentTarget.style.height = 'auto';
                  e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                  handleTitleChange(e.target.value.replace(/\r?\n/g, ' '));
                }}
                readOnly={playbackMode}
                disabled={playbackMode}
                placeholder="Study note title"
                className="w-full resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-1 py-0.5 font-[var(--font-display)] text-xl font-bold leading-snug tracking-tight text-[var(--text-primary)] hover:border-[var(--border-hairline)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:px-2.5 focus:outline-none disabled:hover:border-transparent sm:text-3xl"
              />
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-[var(--text-secondary)]">
              <label className="inline-flex items-center gap-1.5">
                <span>Group:</span>
                <select
                  aria-label="Note study group"
                  value={groupId ?? ''}
                  disabled={playbackMode}
                  onChange={(e) => handleGroupChange(e.target.value)}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none disabled:opacity-70"
                >
                  <option value="">Ungrouped</option>
                  {groups.map((grp) => (
                    <option key={grp.id} value={grp.id}>
                      {grp.name}
                    </option>
                  ))}
                </select>
              </label>
              <span aria-hidden="true">·</span>
              <span>Style: {note.formattingProfileName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Rev {note.revision}</span>
              <span aria-hidden="true">·</span>
              <span>Updated {formattedDate}</span>
              {note.translatedToEnglish ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>English with source terms</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button
              variant="secondary"
              loading={saveStatus === 'saving'}
              disabled={playbackMode}
              title={playbackMode ? 'Switch back to Edit note to save changes' : 'Save note (Ctrl/Cmd+S)'}
              onClick={() => void performSave()}
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>Save</span>
            </Button>

            {canDownloadLatestDocx ? (
              <a
                href={`/api/notes/${encodeURIComponent(note.id)}/docx?rev=${note.revision}`}
                download
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white transition-transform duration-150 ease-out hover:-translate-y-0.5 hover:bg-[var(--accent-primary-hover)] active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] whitespace-nowrap shrink-0"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download DOCX</span>
              </a>
            ) : (
              <Button
                variant="primary"
                loading={retryingExport || saveStatus === 'saving'}
                onClick={() => void handleRetryDocx()}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>
                  {saveStatus === 'saving' ? 'Syncing DOCX…' : 'Retry DOCX export'}
                </span>
              </Button>
            )}

            <Button
              variant="ghost"
              aria-label="Delete note"
              onClick={() => {
                setDeleteError(null);
                setDeleteDialogOpen(true);
              }}
              className="text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Delete</span>
            </Button>
          </div>
        </div>
      </section>

      {/* Optimistic Concurrency Conflict Banner */}
      {conflictNote ? (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-amber-500/45 bg-amber-500/10 p-4 text-xs text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                This note was updated elsewhere (server revision {conflictNote.revision}).
              </p>
              <p>
                Your unsaved local edits are preserved below. Choose whether to save your edits
                as revision {conflictNote.revision + 1} or discard local changes and load the
                server version.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5 pl-6">
            <Button variant="primary" size="sm" onClick={handleOverwriteWithLocal}>
              Keep my edits &amp; save as latest
            </Button>
            <Button variant="secondary" size="sm" onClick={handleLoadServerRevision}>
              Discard local &amp; load server version
            </Button>
          </div>
        </div>
      ) : null}

      {/* General Save Error Banner */}
      {saveStatus === 'error' && saveError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300"
        >
          <span>{saveError}</span>
          <Button variant="secondary" size="sm" onClick={() => void performSave()}>
            Retry save
          </Button>
        </div>
      ) : null}

      {/* DOCX Failure Banner */}
      {note.docxExportStatus === 'failed' ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Your edits are saved safely, but the DOCX export failed:{' '}
              {note.docxExportError ?? 'Storage upload error.'}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={retryingExport}
            onClick={() => void handleRetryDocx()}
          >
            Retry DOCX export
          </Button>
        </div>
      ) : null}

      {exportNotice ? (
        <p className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
          {exportNotice}
        </p>
      ) : null}

      {/* Note Mode Switcher + Playback Bar */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Study note view mode"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={!playbackMode}
              onClick={exitPlaybackMode}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] ${
                !playbackMode
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Edit note</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={playbackMode}
              onClick={enterPlaybackMode}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] ${
                playbackMode
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-2xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Typewriter playback</span>
            </button>
          </div>

          {playbackMode ? (
            <p className="text-xs text-[var(--text-secondary)]">
              Read-only playback · Autosave paused
            </p>
          ) : null}
        </div>

        {playbackMode && slicedPlayback ? (
          <TypewriterPlaybackBar
            isPlaying={isPlaying}
            visibleChars={slicedPlayback.visibleChars}
            totalChars={slicedPlayback.totalChars}
            progressPercent={slicedPlayback.progressPercent}
            speedMultiplier={playbackSpeed}
            soundVolume={soundVolume}
            onTogglePlay={handleTogglePlay}
            onReset={handleResetPlayback}
            onRewind3s={handleRewind3s}
            onForward3s={handleForward3s}
            onSeek={handleSeekPlayback}
            onSpeedChange={setPlaybackSpeed}
            onVolumeChange={setSoundVolume}
            onToggleMute={handleToggleMute}
          />
        ) : null}
      </section>

      {/* Main Editor or Typewriter Reading View + Sidebar */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          {playbackMode && slicedPlayback ? (
            <div
              aria-label="Typewriter reading view"
              data-testid="typewriter-reading-view"
              className="min-h-[26rem] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-6 sm:px-8"
            >
              <TiptapJsonViewer
                doc={slicedPlayback.doc}
                cursorRef={cursorRef}
                useDefaultFormatting={isDefaultFormatting}
                cursorMode={
                  slicedPlayback.totalChars > 0 &&
                  slicedPlayback.visibleChars >= slicedPlayback.totalChars
                    ? 'complete'
                    : isPlaying
                      ? 'active'
                      : slicedPlayback.visibleChars === 0
                        ? 'idle'
                        : 'paused'
                }
              />
            </div>
          ) : (
            <TiptapNoteEditor
              initialDoc={editorJson}
              syncVersion={editorSyncVersion}
              onChange={handleEditorChange}
              useDefaultFormatting={isDefaultFormatting}
            />
          )}
        </div>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <CardTitle>Source references</CardTitle>
            </div>
            <CardDescription>
              Files and slide or page locations linked to this note.
            </CardDescription>

            {note.sourceRefs.length > 0 ? (
              <ul className="mt-4 divide-y divide-[var(--border-hairline)] text-xs">
                {note.sourceRefs.map((ref, idx) => {
                  const location =
                    ref.slide !== undefined
                      ? `Slide ${ref.slide}`
                      : ref.page !== undefined
                        ? `Page ${ref.page}`
                        : null;
                  return (
                    <li key={idx} className="py-2.5 first:pt-0 last:pb-0">
                      <p className="font-medium text-[var(--text-primary)]">
                        {ref.fileName}
                        {location ? ` · ${location}` : ''}
                      </p>
                      {ref.sectionHeading ? (
                        <p className="mt-0.5 text-[var(--text-secondary)]">
                          {ref.sectionHeading}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-secondary)]">
                No page or slide references were recorded for this note.
              </p>
            )}
          </Card>

          <Card>
            <CardTitle>Export &amp; sync</CardTitle>
            <div className="mt-3 flex items-center gap-2 text-xs">
              {note.docxExportStatus === 'ready' ? (
                <>
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <span className="text-[var(--text-primary)]">
                    DOCX synced to revision{' '}
                    <span className="font-mono font-semibold tabular-nums">
                      {note.revision}
                    </span>
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                    aria-hidden="true"
                  />
                  <span className="text-[var(--text-primary)]">
                    DOCX export {note.docxExportStatus}
                  </span>
                </>
              )}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
              Changes autosave shortly after you stop typing and automatically regenerate the
              downloadable DOCX file for this note.
            </p>
          </Card>

          <Card>
            <CardTitle>Practice quiz</CardTitle>
            <CardDescription>
              Generate quiz questions directly from this note&apos;s saved content.
            </CardDescription>
            <div className="mt-4 space-y-3">
              <Button
                variant="primary"
                className="w-full"
                onClick={() => setQuizDialogOpen(true)}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                <span>Generate quiz from note</span>
              </Button>

              {noteQuizzes.length > 0 ? (
                <div className="border-t border-[var(--border-hairline)] pt-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--text-secondary)]">
                      Quizzes using this note
                    </span>
                    <Link
                      to="/quizzes"
                      className="font-medium text-[var(--accent-primary)] hover:underline"
                    >
                      All quizzes
                    </Link>
                  </div>
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {noteQuizzes.slice(0, 4).map((qz) => (
                      <li
                        key={qz.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2"
                      >
                        <Link
                          to={`/quizzes/${qz.id}`}
                          className="min-w-0 truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)]"
                        >
                          {qz.title}
                        </Link>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                          {qz.bestScore !== null ? `${qz.bestScore}%` : `${qz.questionCount}q`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </Card>
        </aside>
      </section>

      {/* Delete Note Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={() => {
          if (!deletingNote) setDeleteDialogOpen(false);
        }}
        title="Delete study note"
        description="This permanently removes the note and its exported DOCX file from your library."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            Are you sure you want to delete{' '}
            <span className="font-semibold">&ldquo;{note.title}&rdquo;</span>?
          </p>

          {deleteError ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              {deleteError}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={deletingNote}
              onClick={() => setDeleteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deletingNote}
              onClick={() => void handleConfirmDeleteNote()}
            >
              Delete note
            </Button>
          </div>
        </div>
      </Dialog>

      <QuizConfigDialog
        open={quizDialogOpen}
        onClose={() => setQuizDialogOpen(false)}
        availableNotes={quizAvailableNotes}
        initialNoteIds={quizInitialNoteIds}
      />
    </div>
  );
}
