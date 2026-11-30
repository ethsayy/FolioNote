import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  FileSearch,
  FolderOpen,
  Languages,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { uploadAndParseFile, type ProcessedUploadFile } from '../lib/uploadClient';
import {
  deriveNoteTitleFromFilename,
  formatFileSize,
  formatUtcResetTime,
  MAX_SOURCE_BATCH_BYTES,
  MAX_SOURCE_FILE_BYTES,
  MAX_SOURCE_FILES_PER_JOB,
  SOURCE_ALLOWED_EXTENSIONS,
} from '../shared/fileValidation';
import type { FormattingProfileRecord } from '../shared/schemas';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';
import { SwitchSlider } from '../components/ui/SwitchSlider';
import { UploadPanel, type SelectedUploadFile } from '../components/ui/UploadPanel';

interface HealthConfig {
  dailyNoteQuota: number;
}

interface ProfilesResponse {
  builtinProfile: FormattingProfileRecord;
  customProfiles: FormattingProfileRecord[];
}

interface ExtractionProgress {
  activeFileName: string;
  stageLabel: string;
  completedCount: number;
  totalCount: number;
}

export function HomePage() {
  const { user } = useAuth();
  const [files, setFiles] = useState<SelectedUploadFile[]>([]);
  const [processedByClientId, setProcessedByClientId] = useState<
    Record<string, ProcessedUploadFile>
  >({});
  const [editedTextByClientId, setEditedTextByClientId] = useState<Record<string, string>>({});
  const [extracting, setExtracting] = useState(false);
  const [extractionProgress, setExtractionProgress] = useState<ExtractionProgress | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [noteTitle, setNoteTitle] = useState('');
  const [titleManuallyEdited, setTitleManuallyEdited] = useState(false);
  const [groupChoice, setGroupChoice] = useState<'none' | 'new'>('none');
  const [newGroupName, setNewGroupName] = useState('');
  const [formattingProfileId, setFormattingProfileId] = useState('default-study-notes');
  const [translateToEnglish, setTranslateToEnglish] = useState(false);

  const [profiles, setProfiles] = useState<FormattingProfileRecord[]>([]);
  const [dailyQuota, setDailyQuota] = useState(6);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [generationDialogOpen, setGenerationDialogOpen] = useState(false);
  const [validationNotice, setValidationNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<HealthConfig>('/api/health').catch(() => null),
      apiRequest<ProfilesResponse>('/api/formatting/profiles').catch(() => null),
    ])
      .then(([health, profileData]) => {
        if (!active) return;
        if (health && typeof health.dailyNoteQuota === 'number') {
          setDailyQuota(health.dailyNoteQuota);
        }
        if (profileData) {
          const allProfiles = [profileData.builtinProfile, ...profileData.customProfiles];
          setProfiles(allProfiles);
          setFormattingProfileId(profileData.builtinProfile.id);
        }
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleFilesChange = (nextFiles: SelectedUploadFile[]) => {
    const nextIds = new Set(nextFiles.map((f) => f.id));

    // Clean up deleted staging uploads in background
    for (const prev of files) {
      if (!nextIds.has(prev.id)) {
        const processed = processedByClientId[prev.id];
        if (processed?.uploadId) {
          void apiRequest(`/api/uploads/${processed.uploadId}`, { method: 'DELETE' }).catch(
            () => {}
          );
        }
      }
    }

    setProcessedByClientId((prev) => {
      const next: Record<string, ProcessedUploadFile> = {};
      for (const id of nextIds) {
        if (prev[id]) next[id] = prev[id];
      }
      return next;
    });

    setEditedTextByClientId((prev) => {
      const next: Record<string, string> = {};
      for (const id of nextIds) {
        if (prev[id] !== undefined) next[id] = prev[id];
      }
      return next;
    });

    setFiles(nextFiles);
    setValidationNotice(null);
    if (!titleManuallyEdited) {
      if (nextFiles.length > 0) {
        setNoteTitle(deriveNoteTitleFromFilename(nextFiles[0].name));
      } else {
        setNoteTitle('');
      }
    }
  };

  const runExtractionForPendingFiles = async (): Promise<Record<string, ProcessedUploadFile> | null> => {
    const pendingFiles = files.filter(
      (f) => !processedByClientId[f.id] || processedByClientId[f.id].status === 'error'
    );
    if (pendingFiles.length === 0) {
      return processedByClientId;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setExtracting(true);
    setValidationNotice(null);

    const updatedMap = { ...processedByClientId };
    let hadFailure = false;

    try {
      for (let i = 0; i < pendingFiles.length; i += 1) {
        if (controller.signal.aborted) break;
        const item = pendingFiles[i];

        setExtractionProgress({
          activeFileName: item.name,
          stageLabel: 'Starting private upload...',
          completedCount: i,
          totalCount: pendingFiles.length,
        });

        try {
          const result = await uploadAndParseFile({
            file: item.file,
            purpose: 'source_material',
            runOcr: true,
            signal: controller.signal,
            onStatus: (stageLabel) => {
              setExtractionProgress({
                activeFileName: item.name,
                stageLabel,
                completedCount: i,
                totalCount: pendingFiles.length,
              });
            },
          });

          updatedMap[item.id] = result;
          setProcessedByClientId((prev) => ({ ...prev, [item.id]: result }));
          setEditedTextByClientId((prev) => ({
            ...prev,
            [item.id]: result.combinedText,
          }));
        } catch (err) {
          hadFailure = true;
          const message = err instanceof Error ? err.message : 'Extraction failed.';
          const errorRecord: ProcessedUploadFile = {
            uploadId: '',
            fileName: item.name,
            extension: `.${item.extension.toLowerCase()}`,
            sizeBytes: item.size,
            status: 'error',
            stageLabel: 'Failed',
            extractedText: '',
            ocrText: '',
            combinedText: '',
            warnings: [],
            errorMessage: message,
            stats: {
              chars: 0,
              pagesOrSlides: 0,
              headings: 0,
              tables: 0,
              lists: 0,
              embeddedImageCount: 0,
            },
          };
          updatedMap[item.id] = errorRecord;
          setProcessedByClientId((prev) => ({ ...prev, [item.id]: errorRecord }));
        }
      }
    } finally {
      abortControllerRef.current = null;
      setExtracting(false);
      setExtractionProgress(null);
    }

    if (hadFailure) {
      setValidationNotice(
        'One or more files failed validation or extraction. Review the per-file error messages below.'
      );
      return null;
    }

    return updatedMap;
  };

  const handleGenerateClick = async () => {
    if (files.length === 0) {
      setValidationNotice('Select at least one supported lesson file before generating notes.');
      return;
    }
    if (groupChoice === 'new' && !newGroupName.trim()) {
      setValidationNotice('Enter a name for the new study group, or choose Ungrouped.');
      return;
    }

    const resultMap = await runExtractionForPendingFiles();
    if (!resultMap) return;

    const allHaveText = files.some((f) => (editedTextByClientId[f.id] ?? resultMap[f.id]?.combinedText ?? '').trim().length > 0);
    if (!allHaveText) {
      setValidationNotice('No readable text could be extracted from the uploaded files.');
      return;
    }

    setValidationNotice(null);
    setGenerationDialogOpen(true);
  };

  const handleCancelExtraction = () => {
    abortControllerRef.current?.abort();
  };

  const extractedFiles = files
    .map((f) => ({
      selected: f,
      processed: processedByClientId[f.id],
      text: editedTextByClientId[f.id] ?? processedByClientId[f.id]?.combinedText ?? '',
    }))
    .filter((entry) => entry.processed !== undefined);

  const selectedProfileName =
    profiles.find((p) => p.id === formattingProfileId)?.name ?? 'Default Study Notes';

  const totalExtractedChars = files.reduce((sum, f) => {
    const txt = editedTextByClientId[f.id] ?? processedByClientId[f.id]?.combinedText ?? '';
    return sum + txt.trim().length;
  }, 0);

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Welcome, {user?.username}
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Daily allowance:{' '}
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              0 / {dailyQuota}
            </span>{' '}
            note generations used · Resets in{' '}
            <span className="font-mono tabular-nums">{formatUtcResetTime()}</span>
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            to="/notes"
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
          >
            Open Notes
          </Link>
          <Link
            to="/formatting"
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
          >
            Formatting
          </Link>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Quick Upload Area */}
        <Card className="lg:col-span-7">
          <CardTitle>Quick upload</CardTitle>
          <CardDescription>
            Upload lesson files, extract and verify source text, and configure formatting options.
          </CardDescription>

          <div className="mt-5 space-y-5">
            <UploadPanel
              label="Lesson source files"
              helperText="Supports PPTX, DOCX, PDF, TXT, MD, and PNG/JPG/JPEG scans (10 MB max per file, 30 MB batch)."
              allowedExtensions={SOURCE_ALLOWED_EXTENSIONS}
              maxFiles={MAX_SOURCE_FILES_PER_JOB}
              maxFileBytes={MAX_SOURCE_FILE_BYTES}
              maxTotalBytes={MAX_SOURCE_BATCH_BYTES}
              files={files}
              onFilesChange={handleFilesChange}
            />

            {files.length > 0 && !extracting ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                <span className="text-xs text-[var(--text-secondary)]">
                  {extractedFiles.length === files.length
                    ? `All ${files.length} file${files.length === 1 ? '' : 's'} verified and extracted (${totalExtractedChars.toLocaleString()} chars).`
                    : 'Upload files via signed storage and verify text/OCR before generation.'}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void runExtractionForPendingFiles()}
                  disabled={extracting}
                >
                  <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {extractedFiles.length === files.length
                      ? 'Re-verify extraction'
                      : 'Upload & extract text'}
                  </span>
                </Button>
              </div>
            ) : null}

            {extracting && extractionProgress ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)]/35 px-3.5 py-3 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Loader2
                    className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--text-primary)]">
                      {extractionProgress.activeFileName} ({extractionProgress.completedCount + 1} /{' '}
                      {extractionProgress.totalCount})
                    </p>
                    <p className="truncate text-[var(--text-secondary)]">
                      {extractionProgress.stageLabel}
                    </p>
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={handleCancelExtraction}>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cancel</span>
                </Button>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="home-note-title"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Note title
                </label>
                <input
                  id="home-note-title"
                  type="text"
                  value={noteTitle}
                  onChange={(e) => {
                    setNoteTitle(e.target.value);
                    setTitleManuallyEdited(e.target.value.trim().length > 0);
                  }}
                  placeholder="Suggested automatically from your first file"
                  className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                />
              </div>

              <div>
                <label
                  htmlFor="home-group-select"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Study group
                </label>
                <select
                  id="home-group-select"
                  value={groupChoice}
                  onChange={(e) => setGroupChoice(e.target.value as 'none' | 'new')}
                  className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                >
                  <option value="none">Ungrouped</option>
                  <option value="new">+ Create a new group</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="home-profile-select"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Formatting profile
                </label>
                <select
                  id="home-profile-select"
                  value={formattingProfileId}
                  onChange={(e) => setFormattingProfileId(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                >
                  {profiles.length > 0 ? (
                    profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name} {profile.isBuiltin ? '(Built-in)' : '(Custom)'}
                      </option>
                    ))
                  ) : (
                    <option value="default-study-notes">Default Study Notes (Built-in)</option>
                  )}
                </select>
              </div>

              {groupChoice === 'new' ? (
                <div className="sm:col-span-2">
                  <label
                    htmlFor="home-new-group-name"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    New group name
                  </label>
                  <input
                    id="home-new-group-name"
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="e.g. Biology, Calculus, Philippine History"
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>
              ) : null}

              <div className="sm:col-span-2">
                <SwitchSlider
                  id="home-translate-english-slider"
                  checked={translateToEnglish}
                  onChange={setTranslateToEnglish}
                  label="Translate foreign material to English"
                  description="Generates English study notes while keeping key original terms in parentheses — for example: good (galing)."
                />
                {translateToEnglish ? (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)]/25 px-3 py-2 text-xs text-[var(--text-primary)]">
                    <Languages
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]"
                      aria-hidden="true"
                    />
                    <span>
                      Bilingual mode active: non-English passages will be translated into clear English with important source vocabulary preserved in parentheses, e.g.{' '}
                      <strong className="font-semibold">good (galing)</strong>.
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Extracted Text & OCR Review Section */}
            {extractedFiles.length > 0 ? (
              <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Extracted source preview
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {totalExtractedChars.toLocaleString()} chars ready
                  </span>
                </div>

                <div className="space-y-3">
                  {extractedFiles.map(({ selected, processed, text }) => {
                    if (!processed) return null;
                    const isError = processed.status === 'error';
                    const needsReview = processed.status === 'needs_review';
                    return (
                      <div
                        key={selected.id}
                        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            {isError ? (
                              <AlertTriangle
                                className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                                aria-hidden="true"
                              />
                            ) : needsReview ? (
                              <AlertTriangle
                                className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <CheckCircle2
                                className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                                aria-hidden="true"
                              />
                            )}
                            <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                              {selected.name}
                            </span>
                          </div>
                          <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                            {processed.stageLabel} · {formatFileSize(selected.size)}
                            {typeof processed.ocrConfidence === 'number'
                              ? ` · OCR ${processed.ocrConfidence}%`
                              : ''}
                          </span>
                        </div>

                        {processed.errorMessage ? (
                          <p
                            role="alert"
                            className="mt-2 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300"
                          >
                            {processed.errorMessage}
                          </p>
                        ) : null}

                        {processed.warnings.length > 0 ? (
                          <ul className="mt-2 space-y-1 text-xs text-amber-700 dark:text-amber-300">
                            {processed.warnings.map((w, idx) => (
                              <li key={idx}>• {w}</li>
                            ))}
                          </ul>
                        ) : null}

                        {!isError ? (
                          <div className="mt-2.5">
                            <label
                              htmlFor={`extracted-preview-${selected.id}`}
                              className="sr-only"
                            >
                              Extracted text preview for {selected.name}
                            </label>
                            <textarea
                              id={`extracted-preview-${selected.id}`}
                              rows={4}
                              value={text}
                              onChange={(e) =>
                                setEditedTextByClientId((prev) => ({
                                  ...prev,
                                  [selected.id]: e.target.value,
                                }))
                              }
                              placeholder="No text extracted — edit manually if needed."
                              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 font-mono text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {validationNotice ? (
              <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
                {validationNotice}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
              <p className="text-xs text-[var(--text-secondary)]">
                Source bytes stay in private storage. Extracted text is sent to Gemini only on generation.
              </p>
              <Button
                variant="primary"
                size="lg"
                loading={extracting}
                onClick={() => void handleGenerateClick()}
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>{extracting ? 'Extracting…' : 'Generate Notes'}</span>
              </Button>
            </div>
          </div>
        </Card>

        {/* Dashboard Overview Column */}
        <div className="space-y-6 lg:col-span-5">
          {loadingConfig ? (
            <CardSkeleton />
          ) : (
            <Card>
              <div className="flex items-center justify-between">
                <CardTitle>Library summary</CardTitle>
                <Link
                  to="/notes"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline"
                >
                  <span>View all</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-[var(--border-hairline)] pt-4">
                <div>
                  <dt className="text-xs text-[var(--text-secondary)]">Total saved notes</dt>
                  <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                    0
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--text-secondary)]">Daily limit</dt>
                  <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                    {dailyQuota} / day
                  </dd>
                </div>
              </dl>
            </Card>
          )}

          <Card>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <CardTitle>Recent notes</CardTitle>
            </div>
            <div className="mt-3 rounded-lg bg-[var(--bg-subtle)]/65 p-5 text-center">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                Your three most recent notes will appear here.
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Upload lesson slides, handouts, or scans on the left to extract and prepare material.
              </p>
            </div>
          </Card>

          <Card>
            <div className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <CardTitle>Most-used groups</CardTitle>
            </div>
            <div className="mt-3 rounded-lg bg-[var(--bg-subtle)]/65 p-5 text-center">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                No study groups created yet.
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Create subject groups like Biology or Calculus to keep notes organized.
              </p>
            </div>
          </Card>
        </div>
      </section>

      <Dialog
        open={generationDialogOpen}
        onClose={() => setGenerationDialogOpen(false)}
        title="Source material verified — Ready for Phase 4"
        description="Files passed signed upload, magic-byte validation, and text/OCR extraction."
      >
        <div className="space-y-4 text-sm text-[var(--text-secondary)]">
          <dl className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
            <div>
              <dt className="text-[var(--text-secondary)]">Note title</dt>
              <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {noteTitle.trim() || 'Untitled Study Notes'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-secondary)]">Formatting profile</dt>
              <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {selectedProfileName}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-secondary)]">Extracted text</dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                {totalExtractedChars.toLocaleString()} chars ({files.length} file
                {files.length === 1 ? '' : 's'})
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-secondary)]">Translation mode</dt>
              <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {translateToEnglish ? 'English + (original term)' : 'Original language'}
              </dd>
            </div>
          </dl>
          <p>
            Phase 4 will send your verified text and formatting rules to Gemini on the server,
            enforce the atomic {dailyQuota}/day UTC quota, save structured Tiptap JSON, and export
            the first DOCX revision.
          </p>
          <div className="flex justify-end pt-2">
            <Button variant="primary" onClick={() => setGenerationDialogOpen(false)}>
              Done
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
