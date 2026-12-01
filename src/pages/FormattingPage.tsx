import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Info,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { uploadAndParseFile } from '../lib/uploadClient';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../lib/workspaceCache';
import {
  FORMATTING_ALLOWED_EXTENSIONS,
  formatFileSize,
  MAX_FORMATTING_FILES_PER_PROFILE,
  MAX_SOURCE_FILE_BYTES,
} from '../shared/fileValidation';
import type {
  BuiltinReferenceStatus,
  FormattingProfileJson,
  FormattingProfileRecord,
} from '../shared/schemas';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';
import { UploadPanel, type SelectedUploadFile } from '../components/ui/UploadPanel';

interface ProfilesResponse {
  builtinProfile: FormattingProfileRecord;
  customProfiles: FormattingProfileRecord[];
}

interface BuiltinImportResponse {
  builtinProfile: FormattingProfileRecord;
  summary: {
    importedCount: number;
    inaccessibleCount: number;
    failedParseCount: number;
    geminiAnalyzed: boolean;
    analysisMessage: string;
  };
}

interface AnalyzeResponse {
  draftProfileJson: FormattingProfileJson;
  analyzedFiles: string[];
  warnings: string[];
}

function createManualTemplate(
  name: string,
  includeExamples: boolean,
  includeSummary: boolean
): FormattingProfileJson {
  return {
    name: name.trim() || 'Custom Study Template',
    headingHierarchy: ['Title', 'Main Topic', 'Subtopic'],
    organization: 'topic-based outline',
    definitions: 'Term followed by concise explanation',
    lists: ['bulleted', 'numbered'],
    examples: includeExamples,
    tables: 'Use compact comparison tables for contrasting terms',
    summarySection: includeSummary,
    tone: 'clear, student-friendly, academically accurate',
    formattingRules: ['Preserve key terminology', 'Keep sections focused and scannable'],
  };
}

export function FormattingPage() {
  const cachedProfiles = getWorkspaceCache<ProfilesResponse>('formatting:profiles');
  const [builtinProfile, setBuiltinProfile] = useState<FormattingProfileRecord | null>(
    () => cachedProfiles?.builtinProfile ?? null
  );
  const [customProfiles, setCustomProfiles] = useState<FormattingProfileRecord[]>(
    () => cachedProfiles?.customProfiles ?? []
  );
  const [loading, setLoading] = useState(() => !cachedProfiles);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [importingBuiltin, setImportingBuiltin] = useState(false);
  const [builtinBanner, setBuiltinBanner] = useState<string | null>(null);
  const [showAllRefs, setShowAllRefs] = useState(false);

  // Create / Edit Dialog State
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<FormattingProfileRecord | null>(null);
  const [profileName, setProfileName] = useState('');
  const [referenceFiles, setReferenceFiles] = useState<SelectedUploadFile[]>([]);
  const [uploadedIds, setUploadedIds] = useState<string[]>([]);
  const [includeExamples, setIncludeExamples] = useState(true);
  const [includeSummary, setIncludeSummary] = useState(true);

  const [draftJson, setDraftJson] = useState<FormattingProfileJson | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileStatus, setProfileStatus] = useState<string | null>(null);

  // Delete confirmation dialog state
  const [deleteTarget, setDeleteTarget] = useState<FormattingProfileRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadProfiles = async () => {
    setLoadError(null);
    try {
      const data = await apiRequest<ProfilesResponse>('/api/formatting/profiles');
      setBuiltinProfile(data.builtinProfile);
      setCustomProfiles(data.customProfiles);
      setWorkspaceCache('formatting:profiles', data);
      setWorkspaceCache('home:profiles', [data.builtinProfile, ...data.customProfiles]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load formatting profiles.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfiles();
  }, []);

  const handleRunBuiltinImport = async () => {
    setImportingBuiltin(true);
    setBuiltinBanner(null);
    try {
      const result = await apiRequest<BuiltinImportResponse>('/api/formatting/builtin/import', {
        method: 'POST',
      });
      setBuiltinProfile(result.builtinProfile);
      setWorkspaceCache('formatting:profiles', {
        builtinProfile: result.builtinProfile,
        customProfiles,
      });
      invalidateWorkspaceCache('home:profiles');
      setBuiltinBanner(result.summary.analysisMessage);
      setShowAllRefs(true);
    } catch (err) {
      setBuiltinBanner(
        err instanceof Error ? err.message : 'Failed to run built-in reference import.'
      );
    } finally {
      setImportingBuiltin(false);
    }
  };

  const openCreateDialog = () => {
    setEditingProfile(null);
    setProfileName('');
    setReferenceFiles([]);
    setUploadedIds([]);
    setIncludeExamples(true);
    setIncludeSummary(true);
    setDraftJson(null);
    setProfileError(null);
    setProfileStatus(null);
    setDialogOpen(true);
  };

  const openEditDialog = (profile: FormattingProfileRecord) => {
    setEditingProfile(profile);
    setProfileName(profile.name);
    setReferenceFiles([]);
    setUploadedIds([]);
    setIncludeExamples(profile.profileJson.examples);
    setIncludeSummary(profile.profileJson.summarySection);
    setDraftJson({ ...profile.profileJson });
    setProfileError(null);
    setProfileStatus(
      `Editing "${profile.name}". Currently linked to ${profile.files.length} reference file${profile.files.length === 1 ? '' : 's'}. You can edit the structure directly or upload new files to replace them.`
    );
    setDialogOpen(true);
  };

  const uploadSelectedReferences = async (): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 0; i < referenceFiles.length; i += 1) {
      const item = referenceFiles[i];
      setProfileStatus(
        `Uploading & verifying reference ${i + 1} of ${referenceFiles.length}: ${item.name}...`
      );
      const uploaded = await uploadAndParseFile({
        file: item.file,
        purpose: 'formatting_reference',
        runOcr: false,
      });
      ids.push(uploaded.uploadId);
    }
    setUploadedIds(ids);
    return ids;
  };

  const handleAnalyzeWithGemini = async () => {
    if (!profileName.trim()) {
      setProfileError('Enter a name for this custom formatting profile.');
      return;
    }
    if (referenceFiles.length === 0) {
      setProfileError('Select between 1 and 10 reference files first.');
      return;
    }

    setAnalyzing(true);
    setProfileError(null);
    setProfileStatus(null);

    try {
      const ids = uploadedIds.length === referenceFiles.length ? uploadedIds : await uploadSelectedReferences();

      setProfileStatus('Sending extracted structure samples to Gemini...');
      const analyzed = await apiRequest<AnalyzeResponse>('/api/formatting/profiles/analyze', {
        method: 'POST',
        body: JSON.stringify({
          name: profileName.trim(),
          uploadIds: ids,
          includeExamples,
          includeSummary,
        }),
      });

      setDraftJson(analyzed.draftProfileJson);
      setProfileStatus(
        `Analyzed ${analyzed.analyzedFiles.length} reference file${analyzed.analyzedFiles.length === 1 ? '' : 's'} with Gemini. Review or refine the rules below before saving.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Formatting analysis failed.';
      setProfileError(msg);
      setProfileStatus(null);
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePrepareManualDraft = async () => {
    if (!profileName.trim()) {
      setProfileError('Enter a name for this custom formatting profile.');
      return;
    }
    if (!editingProfile && referenceFiles.length === 0) {
      setProfileError('Select at least one formatting reference file to attach.');
      return;
    }
    setAnalyzing(true);
    setProfileError(null);
    try {
      if (referenceFiles.length > 0 && uploadedIds.length !== referenceFiles.length) {
        await uploadSelectedReferences();
      }
      setDraftJson(createManualTemplate(profileName, includeExamples, includeSummary));
      setProfileStatus(
        'Manual template ready for editing. Customize the style rules below and save when ready.'
      );
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Reference upload failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSaveProfile = async () => {
    const cleanName = profileName.trim();
    if (!cleanName) {
      setProfileError('Profile name is required.');
      return;
    }
    if (!draftJson) {
      setProfileError('Analyze reference files with Gemini or initialize an editable template before saving.');
      return;
    }

    setSaving(true);
    setProfileError(null);

    try {
      const nextJson: FormattingProfileJson = {
        ...draftJson,
        name: cleanName,
        examples: includeExamples,
        summarySection: includeSummary,
      };

      if (editingProfile) {
        let replacementUploadIds: string[] | undefined;
        if (referenceFiles.length > 0) {
          replacementUploadIds =
            uploadedIds.length === referenceFiles.length
              ? uploadedIds
              : await uploadSelectedReferences();
        }

        const updated = await apiRequest<{ profile: FormattingProfileRecord }>(
          `/api/formatting/profiles/${editingProfile.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              name: cleanName,
              profileJson: nextJson,
              uploadIds: replacementUploadIds,
            }),
          }
        );

        setCustomProfiles((prev) => {
          const next = prev.map((p) => (p.id === updated.profile.id ? updated.profile : p));
          if (builtinProfile) {
            setWorkspaceCache('formatting:profiles', { builtinProfile, customProfiles: next });
          }
          invalidateWorkspaceCache('home:profiles');
          return next;
        });
      } else {
        const ids =
          uploadedIds.length === referenceFiles.length && uploadedIds.length > 0
            ? uploadedIds
            : await uploadSelectedReferences();

        if (ids.length === 0) {
          setProfileError('Upload at least one reference file before saving.');
          setSaving(false);
          return;
        }

        const created = await apiRequest<{ profile: FormattingProfileRecord }>(
          '/api/formatting/profiles',
          {
            method: 'POST',
            body: JSON.stringify({
              name: cleanName,
              profileJson: nextJson,
              uploadIds: ids,
            }),
          }
        );

        setCustomProfiles((prev) => {
          const next = [created.profile, ...prev];
          if (builtinProfile) {
            setWorkspaceCache('formatting:profiles', { builtinProfile, customProfiles: next });
          }
          invalidateWorkspaceCache('home:profiles');
          return next;
        });
      }

      setDialogOpen(false);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Could not save formatting profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/formatting/profiles/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setCustomProfiles((prev) => {
        const next = prev.filter((p) => p.id !== deleteTarget.id);
        if (builtinProfile) {
          setWorkspaceCache('formatting:profiles', { builtinProfile, customProfiles: next });
        }
        invalidateWorkspaceCache('home:profiles');
        return next;
      });
      setDeleteTarget(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to delete profile.');
    } finally {
      setDeleting(false);
    }
  };

  const referenceStatuses: BuiltinReferenceStatus[] = builtinProfile?.referenceStatuses ?? [];
  const importedCount = referenceStatuses.filter((r) => r.status === 'imported').length;
  const inaccessibleCount = referenceStatuses.filter((r) => r.status === 'inaccessible').length;
  const failedCount = referenceStatuses.filter((r) => r.status === 'failed to parse').length;

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Formatting Profiles
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Manage study-note structural templates separately from lesson materials.
          </p>
        </div>

        <Button variant="primary" onClick={openCreateDialog}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New custom profile</span>
        </Button>
      </section>

      {/* Role Separation Notice */}
      <div className="flex items-start gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-secondary)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
        <p>
          <strong className="font-semibold text-[var(--text-primary)]">
            Style examples only:
          </strong>{' '}
          Formatting references teach heading levels, list structure, and tone. Reference content
          is never mixed into factual lesson claims during note generation.
        </p>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300"
        >
          {loadError}
        </div>
      ) : null}

      {/* Built-in Profile */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">Built-in profile</h2>
          <Button
            variant="secondary"
            size="sm"
            loading={importingBuiltin}
            onClick={() => void handleRunBuiltinImport()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {referenceStatuses.length > 0
                ? 'Refresh 10-doc reference import'
                : 'Import & inspect 10 references'}
            </span>
          </Button>
        </div>

        {loading || !builtinProfile ? (
          <CardSkeleton />
        ) : (
          <Card>
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--accent-primary)]">Built-in</span>
                  <span aria-hidden="true">·</span>
                  <span>10 reference Google Docs</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {referenceStatuses.length === 0
                      ? 'Not yet imported'
                      : `${importedCount} imported · ${inaccessibleCount} inaccessible · ${failedCount} failed`}
                  </span>
                </div>
                <CardTitle className="mt-2 text-lg">{builtinProfile.name}</CardTitle>
                <CardDescription>
                  {builtinBanner && builtinProfile.profileJson.organization === builtinBanner
                    ? 'Built-in style profile grounded strictly in verified Google Docs references.'
                    : builtinProfile.profileJson.organization}
                </CardDescription>
              </div>
            </div>

            {builtinBanner ? (
              <div
                role="status"
                className="mt-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-primary)]"
              >
                {builtinBanner}
              </div>
            ) : null}

            <dl className="mt-5 grid grid-cols-1 gap-4 border-t border-[var(--border-hairline)] pt-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-[var(--text-secondary)]">Typography</dt>
                <dd className="mt-1 font-medium text-[var(--text-primary)]">
                  Century Gothic · 14pt headers · 12pt terms · 11pt descriptions
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--text-secondary)]">Heading hierarchy</dt>
                <dd className="mt-1 font-medium text-[var(--text-primary)]">
                  {builtinProfile.profileJson.headingHierarchy.join(' → ')}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--text-secondary)]">Definitions &amp; tables</dt>
                <dd className="mt-1 font-medium text-[var(--text-primary)]">
                  {builtinProfile.profileJson.definitions}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--text-secondary)]">Tone</dt>
                <dd className="mt-1 font-medium text-[var(--text-primary)]">
                  {builtinProfile.profileJson.tone}
                </dd>
              </div>
            </dl>

            {referenceStatuses.length > 0 ? (
              <div className="mt-5 border-t border-[var(--border-hairline)] pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Reference import status ({importedCount} / {referenceStatuses.length})
                  </h3>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllRefs((prev) => !prev)}
                  >
                    {showAllRefs ? 'Hide list' : 'Show all 10 references'}
                  </Button>
                </div>

                {showAllRefs ? (
                  <ul className="mt-3 divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                    {referenceStatuses.map((ref) => (
                      <li
                        key={ref.docId}
                        className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {ref.status === 'imported' ? (
                            <CheckCircle2
                              className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <AlertCircle
                              className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="font-medium text-[var(--text-primary)]">
                              {ref.label}{' '}
                              <span className="font-mono uppercase text-[var(--accent-primary)]">
                                [{ref.status}]
                              </span>
                            </p>
                            {ref.detail ? (
                              <p className="truncate text-[var(--text-secondary)]">{ref.detail}</p>
                            ) : null}
                          </div>
                        </div>

                        <a
                          href={ref.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline shrink-0"
                        >
                          <span>Open Doc</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </Card>
        )}
      </section>

      {/* Custom Profiles */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">
            Your custom profiles
          </h2>
          <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
            Up to {MAX_FORMATTING_FILES_PER_PROFILE} reference files per profile
          </span>
        </div>

        {loading ? (
          <CardSkeleton />
        ) : customProfiles.length === 0 ? (
          <Card className="p-8 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
              <Layers className="h-5 w-5" aria-hidden="true" />
            </div>
            <h3 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
              No custom formatting profiles yet
            </h3>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
              Upload up to 10 sample study guides or outlines to create a reusable personal style
              template.
            </p>
            <div className="mt-5 flex justify-center">
              <Button variant="secondary" onClick={openCreateDialog}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create custom profile</span>
              </Button>
            </div>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {customProfiles.map((profile) => (
              <Card key={profile.id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="font-mono text-xs tabular-nums text-[var(--accent-primary)]">
                      {profile.files.length} / {MAX_FORMATTING_FILES_PER_PROFILE} reference file
                      {profile.files.length === 1 ? '' : 's'}
                    </span>
                    <CardTitle className="mt-1 truncate text-lg">{profile.name}</CardTitle>
                    <CardDescription>{profile.profileJson.organization}</CardDescription>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Edit profile ${profile.name}`}
                      onClick={() => openEditDialog(profile)}
                      className="rounded-lg p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer"
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete profile ${profile.name}`}
                      onClick={() => setDeleteTarget(profile)}
                      className="rounded-lg p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-red-600 dark:hover:text-red-400 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <dl className="mt-4 space-y-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
                  <div>
                    <dt className="text-[var(--text-secondary)]">Headings</dt>
                    <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                      {profile.profileJson.headingHierarchy.join(' → ')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-secondary)]">Tone</dt>
                    <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                      {profile.profileJson.tone}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-secondary)]">Attached references</dt>
                    <dd className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[var(--text-primary)]">
                      {profile.files.map((f) => (
                        <span key={f.id} className="inline-flex items-center gap-1">
                          <FileText className="h-3 w-3 text-[var(--accent-primary)]" aria-hidden="true" />
                          <span>{f.originalName}</span>
                          <span className="font-mono text-[var(--text-secondary)]">
                            ({formatFileSize(f.sizeBytes)})
                          </span>
                        </span>
                      ))}
                    </dd>
                  </div>
                </dl>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Create / Edit Custom Profile Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={editingProfile ? `Edit "${editingProfile.name}"` : 'New custom formatting profile'}
        description="Upload up to 10 reference files, analyze formatting traits with Gemini, and customize before saving."
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-5">
          <div>
            <label
              htmlFor="custom-profile-name"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Profile name
            </label>
            <input
              id="custom-profile-name"
              type="text"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder="e.g. Cornell Outline, Exam Review Sheet"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
          </div>

          <UploadPanel
            label={
              editingProfile
                ? 'Replace reference files (optional)'
                : 'Formatting reference files'
            }
            helperText="Accepted: DOCX, PPTX, PDF, TXT, MD · Maximum 10 files per profile (30 MB max per file)."
            allowedExtensions={FORMATTING_ALLOWED_EXTENSIONS}
            maxFiles={MAX_FORMATTING_FILES_PER_PROFILE}
            maxFileBytes={MAX_SOURCE_FILE_BYTES}
            files={referenceFiles}
            onFilesChange={(next) => {
              setReferenceFiles(next);
              setUploadedIds([]);
            }}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Checkbox
              checked={includeExamples}
              onChange={setIncludeExamples}
              label="Preserve worked examples"
              description="Keep step-by-step examples from material"
            />
            <Checkbox
              checked={includeSummary}
              onChange={setIncludeSummary}
              label="Include summary section"
              description="Add key takeaways at the end of notes"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              size="sm"
              loading={analyzing}
              disabled={referenceFiles.length === 0 || saving}
              onClick={() => void handleAnalyzeWithGemini()}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Upload & analyze with Gemini</span>
            </Button>

            {!draftJson ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={analyzing || saving}
                onClick={() => void handlePrepareManualDraft()}
              >
                <span>Edit structure manually</span>
              </Button>
            ) : null}
          </div>

          {profileError ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              {profileError}
            </p>
          ) : null}

          {profileStatus ? (
            <p
              role="status"
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-primary)]"
            >
              {profileStatus}
            </p>
          ) : null}

          {/* Editable Preview before saving */}
          {draftJson ? (
            <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Style structure preview (editable)
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="draft-organization"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Organization style
                  </label>
                  <input
                    id="draft-organization"
                    type="text"
                    value={draftJson.organization}
                    onChange={(e) =>
                      setDraftJson({ ...draftJson, organization: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="draft-tone"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Tone
                  </label>
                  <input
                    id="draft-tone"
                    type="text"
                    value={draftJson.tone}
                    onChange={(e) => setDraftJson({ ...draftJson, tone: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label
                    htmlFor="draft-definitions"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Definitions format
                  </label>
                  <input
                    id="draft-definitions"
                    type="text"
                    value={draftJson.definitions}
                    onChange={(e) =>
                      setDraftJson({ ...draftJson, definitions: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label
                    htmlFor="draft-rules"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Formatting rules (one per line)
                  </label>
                  <textarea
                    id="draft-rules"
                    rows={3}
                    value={draftJson.formattingRules.join('\n')}
                    onChange={(e) => {
                      const rules = e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean);
                      setDraftJson({
                        ...draftJson,
                        formattingRules: rules.length > 0 ? rules : ['Preserve key terminology'],
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex justify-end gap-3 border-t border-[var(--border-hairline)] pt-4">
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!draftJson || analyzing}
              onClick={() => void handleSaveProfile()}
            >
              {editingProfile ? 'Save changes' : 'Save formatting profile'}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={`Delete "${deleteTarget?.name ?? ''}"?`}
        description="This removes the custom formatting profile and its attached reference files."
      >
        <div className="space-y-4 text-sm text-[var(--text-secondary)]">
          <p>
            Existing study notes previously created with this profile will remain intact in your
            library.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              Delete profile
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
