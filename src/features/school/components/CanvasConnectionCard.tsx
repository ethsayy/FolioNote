import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2Off,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { formatSchoolDateTime } from '../../../shared/schoolFormatters';
import { ApiError } from '../../../lib/api';
import { invalidateWorkspaceCache } from '../../../lib/workspaceCache';
import { Button } from '../../../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../../../components/ui/Card';
import {
  connectCanvasManual,
  disconnectSchool,
  syncSchoolData,
} from '../schoolApi';
import type {
  LmsSyncRunRecord,
  PublicLmsConnection,
  SchoolConnectionCapabilities,
  SchoolResourceCategory,
} from '../schoolTypes';

const RESOURCE_LABELS: Record<SchoolResourceCategory, string> = {
  courses: 'Courses',
  assignments: 'Assignments',
  modules: 'Modules',
  pages: 'Pages',
  files: 'Files',
  syllabus: 'Syllabus',
  announcements: 'Announcements',
  externalLinks: 'External links',
};

function describeSyncStatus(connection: PublicLmsConnection | null): string {
  if (!connection) return 'Not connected';
  if (connection.connectionStatus === 'needs_attention') return 'Needs attention';
  switch (connection.lastSyncStatus) {
    case 'succeeded':
      return 'Synced';
    case 'partial':
      return 'Partially synced';
    case 'running':
      return 'Syncing';
    case 'failed':
      return 'Last refresh failed';
    default:
      return 'Connected';
  }
}

export function CanvasConnectionCard({
  connection,
  latestSyncRun,
  capabilities,
  onUpdated,
  compact = false,
}: {
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
  onUpdated: () => Promise<void> | void;
  compact?: boolean;
}) {
  const suggestedHost = capabilities.allowedHosts[0]
    ? `https://${capabilities.allowedHosts[0]}`
    : 'https://school.instructure.com';

  const [institutionUrl, setInstitutionUrl] = useState(
    connection?.institutionOrigin || suggestedHost
  );
  const [accessToken, setAccessToken] = useState('');
  const [acknowledgedSelfUseOnly, setAcknowledgedSelfUseOnly] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectPhase, setConnectPhase] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [showReconnectForm, setShowReconnectForm] = useState(false);
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  const [purgeCacheOnDisconnect, setPurgeCacheOnDisconnect] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const isConnected =
    connection !== null && connection.connectionStatus !== 'disconnected';
  const needsAttention = connection?.connectionStatus === 'needs_attention';

  const partialNotices = latestSyncRun
    ? (Object.entries(latestSyncRun.resourceResults) as Array<
        [
          SchoolResourceCategory,
          { status: string; count: number; message?: string } | undefined,
        ]
      >).filter(
        ([, outcome]) =>
          outcome &&
          outcome.status !== 'succeeded'
      )
    : [];

  const lastCompleted = formatSchoolDateTime(connection?.lastSyncCompletedAt);

  const handleManualConnect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusNotice(null);

    const tokenToSubmit = accessToken;
    const urlToSubmit = institutionUrl.trim();
    // Clear raw token from React state immediately so it does not linger in component memory.
    setAccessToken('');

    if (!urlToSubmit) {
      setErrorMessage('Enter your Canvas school HTTPS URL.');
      return;
    }
    if (!tokenToSubmit.trim()) {
      setErrorMessage('Paste your Canvas personal access token.');
      return;
    }
    if (!acknowledgedSelfUseOnly) {
      setErrorMessage(
        'Confirm that you are connecting only your own Canvas account in this private development environment.'
      );
      return;
    }

    setConnecting(true);
    setConnectPhase('Verifying & connecting…');
    let accountConnected = false;
    try {
      await connectCanvasManual({
        institutionUrl: urlToSubmit,
        accessToken: tokenToSubmit,
        acknowledgedSelfUseOnly: true,
        runInitialSync: false,
      });
      accountConnected = true;
      setShowReconnectForm(false);
      setAcknowledgedSelfUseOnly(false);

      setConnectPhase('Syncing courses & materials…');
      try {
        const syncResult = await syncSchoolData({ scope: 'full' });
        if (syncResult.syncRun?.status === 'partial') {
          setStatusNotice(
            'Canvas connected. Most course materials synced, with partial permissions on some resources.'
          );
        } else {
          setStatusNotice('Canvas connected and initial read-only sync completed.');
        }
      } catch (syncErr) {
        if (syncErr instanceof ApiError && syncErr.status === 504) {
          setConnectPhase('Syncing courses & assignments…');
          try {
            await syncSchoolData({ scope: 'core' });
            setStatusNotice(
              'Canvas connected! Your courses, syllabus, announcements, and assignments synced. Use Refresh Canvas data to load remaining modules, pages, and files.'
            );
          } catch (coreErr) {
            setStatusNotice(
              'Canvas account connected! Initial sync did not complete yet—use Refresh Canvas data above to load your courses.'
            );
            setErrorMessage(
              coreErr instanceof Error ? coreErr.message : 'Unable to complete initial sync.'
            );
          }
        } else {
          setStatusNotice(
            'Canvas account connected! Use Refresh Canvas data above to finish syncing your courses.'
          );
          setErrorMessage(
            syncErr instanceof Error ? syncErr.message : 'Unable to complete initial sync.'
          );
        }
      }

      invalidateWorkspaceCache('school:');
      await onUpdated();
    } catch (err) {
      if (accountConnected) {
        invalidateWorkspaceCache('school:');
        await onUpdated();
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to connect to Canvas right now.'
      );
    } finally {
      setConnecting(false);
      setConnectPhase(null);
    }
  };

  const handleManualSync = async () => {
    setErrorMessage(null);
    setStatusNotice(null);
    setSyncing(true);
    try {
      const result = await syncSchoolData({ scope: 'full' });
      if (result.syncRun?.status === 'partial') {
        setStatusNotice(
          'Refresh completed with limited access to one or more resource categories.'
        );
      } else {
        setStatusNotice(
          result.coalesced
            ? 'Joined an in-progress Canvas refresh and updated your dashboard.'
            : 'Canvas courses and materials refreshed.'
        );
      }
      invalidateWorkspaceCache('school:');
      await onUpdated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 504) {
        try {
          await syncSchoolData({ scope: 'core' });
          setStatusNotice(
            'Courses, syllabus, announcements, and assignments refreshed. Some detailed course materials skipped the server timeout.'
          );
          invalidateWorkspaceCache('school:');
          await onUpdated();
          return;
        } catch (coreErr) {
          setErrorMessage(
            coreErr instanceof Error ? coreErr.message : 'Canvas refresh failed. Cached data was preserved.'
          );
          await onUpdated();
          return;
        }
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Canvas refresh failed. Cached data was preserved.'
      );
      await onUpdated();
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setErrorMessage(null);
    setStatusNotice(null);
    setDisconnecting(true);
    try {
      await disconnectSchool(purgeCacheOnDisconnect);
      setShowDisconnectConfirm(false);
      setShowReconnectForm(false);
      setStatusNotice(
        purgeCacheOnDisconnect
          ? 'Canvas disconnected and synced school data was removed.'
          : 'Canvas credentials removed. Previously cached course metadata was kept.'
      );
      invalidateWorkspaceCache('school:');
      await onUpdated();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to disconnect Canvas right now.'
      );
    } finally {
      setDisconnecting(false);
    }
  };

  const renderConnectForm = () => {
    if (!capabilities.manualTokenEnabled) {
      return (
        <div className="mt-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-4 text-sm text-[var(--text-secondary)]">
          <p className="font-medium text-[var(--text-primary)]">
            Canvas connection is disabled in this environment
          </p>
          <p className="mt-1 text-xs leading-relaxed">
            Manual Canvas access tokens are turned off by default (
            <code className="font-mono">CANVAS_MANUAL_TOKEN_ENABLED=false</code>). Multi-user
            production Canvas access requires institution-approved OAuth authorization from a Canvas
            administrator.
          </p>
        </div>
      );
    }

    if (!capabilities.encryptionConfigured) {
      return (
        <div className="mt-4 rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 text-sm text-[var(--text-primary)]">
          <p className="font-medium">Canvas credential encryption key is not configured yet</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
            FolioNote requires a 32-byte{' '}
            <code className="font-mono">CANVAS_TOKEN_ENCRYPTION_KEY</code> in your server
            environment before any Canvas personal access token can be encrypted and saved. Add a
            valid key in Settings &rarr; Secrets and restart the server.
          </p>
        </div>
      );
    }

    return (
      <form onSubmit={(e) => void handleManualConnect(e)} className="mt-4 space-y-4">
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs leading-relaxed text-[var(--text-primary)]">
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden="true"
          />
          <div>
            <p className="font-semibold">Private single-owner development token notice</p>
            <p className="mt-0.5 text-[var(--text-secondary)]">
              A Canvas personal access token acts like your password for your Canvas account. Never
              share tokens with other people. FolioNote encrypts your token on the server for
              read-only syncing only and never stores it in your browser.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="canvas-institution-url"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Canvas school URL (HTTPS)
            </label>
            <input
              id="canvas-institution-url"
              type="url"
              required
              autoComplete="url"
              value={institutionUrl}
              onChange={(e) => setInstitutionUrl(e.target.value)}
              placeholder={suggestedHost}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
            {capabilities.allowedHosts.length > 0 ? (
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Allowed host{capabilities.allowedHosts.length === 1 ? '' : 's'}:{' '}
                <span className="font-mono">{capabilities.allowedHosts.join(', ')}</span>
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="canvas-access-token"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Personal access token
            </label>
            <input
              id="canvas-access-token"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="Paste token (masked and cleared on submit)"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Read-only access: courses, assignments, modules, pages, files, syllabus, announcements.
            </p>
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-xs text-[var(--text-primary)] cursor-pointer">
          <input
            type="checkbox"
            checked={acknowledgedSelfUseOnly}
            onChange={(e) => setAcknowledgedSelfUseOnly(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)]"
          />
          <span>
            I confirm this is my own Canvas account for private single-owner development and testing
            only.
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" loading={connecting} disabled={connecting}>
            {connecting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <KeyRound className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{connecting ? (connectPhase ?? 'Connecting & syncing…') : 'Connect Canvas & sync'}</span>
          </Button>
          {showReconnectForm ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setAccessToken('');
                setShowReconnectForm(false);
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
    );
  };

  return (
    <Card>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {needsAttention ? (
              <AlertTriangle
                className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
            ) : isConnected ? (
              <CheckCircle2
                className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                aria-hidden="true"
              />
            ) : (
              <KeyRound
                className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
            )}
            <CardTitle>Canvas connection</CardTitle>
          </div>
          {isConnected ? (
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)]">
                {connection.canvasUserDisplayName ?? 'Connected student'}
              </span>{' '}
              · <span className="font-mono text-xs">{connection.institutionOrigin}</span> ·{' '}
              <span>{describeSyncStatus(connection)}</span>
              {lastCompleted ? (
                <>
                  {' '}
                  ·{' '}
                  <span className="whitespace-nowrap">
                    Last synced{' '}
                    <span className="font-mono text-xs tabular-nums">
                      {lastCompleted.formatted}
                    </span>
                  </span>
                </>
              ) : null}
            </p>
          ) : (
            <CardDescription>
              Connect your Canvas LMS account (read-only) to browse courses, assignments, modules,
              pages, files, syllabus, and announcements.
            </CardDescription>
          )}
        </div>

        {isConnected ? (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="primary"
              size={compact ? 'sm' : 'md'}
              loading={syncing}
              disabled={syncing || disconnecting}
              onClick={() => void handleManualSync()}
            >
              <RefreshCw
                className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{syncing ? 'Refreshing…' : 'Refresh Canvas data'}</span>
            </Button>
            {needsAttention && capabilities.manualTokenEnabled && !showReconnectForm ? (
              <Button
                variant="secondary"
                size={compact ? 'sm' : 'md'}
                onClick={() => setShowReconnectForm(true)}
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>Reconnect</span>
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size={compact ? 'sm' : 'md'}
              disabled={syncing || disconnecting}
              onClick={() => setShowDisconnectConfirm((prev) => !prev)}
            >
              <Link2Off className="h-4 w-4" aria-hidden="true" />
              <span>Disconnect</span>
            </Button>
          </div>
        ) : null}
      </div>

      {needsAttention ? (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-[var(--text-primary)]"
        >
          <p className="font-semibold">Canvas credentials need attention</p>
          <p className="mt-1 text-[var(--text-secondary)]">
            Your last Canvas request could not be authorized (expired or revoked token). Your
            previously synced courses and materials remain available below until you reconnect or
            disconnect.
          </p>
        </div>
      ) : null}

      {partialNotices.length > 0 ? (
        <div className="mt-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-3.5 text-xs">
          <p className="font-semibold text-[var(--text-primary)]">
            Partial sync resource notices
          </p>
          <ul className="mt-1.5 space-y-1 text-[var(--text-secondary)]">
            {partialNotices.map(([category, outcome]) => (
              <li key={category}>
                <span className="font-medium text-[var(--text-primary)]">
                  {RESOURCE_LABELS[category] ?? category}:
                </span>{' '}
                {outcome?.message ||
                  (outcome?.status === 'permission_denied'
                    ? 'Access restricted by course or role permissions.'
                    : 'Temporarily unavailable during the last refresh.')}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {showDisconnectConfirm && isConnected ? (
        <div className="mt-4 space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            Disconnect Canvas from FolioNote?
          </p>
          <label className="flex items-start gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={purgeCacheOnDisconnect}
              onChange={(e) => setPurgeCacheOnDisconnect(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)]"
            />
            <span>
              Also purge cached Canvas courses, assignments, files metadata, and course links
              (recommended). Your FolioNote notes and study groups are never deleted.
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="danger"
              size="sm"
              loading={disconnecting}
              onClick={() => void handleDisconnect()}
            >
              <span>{disconnecting ? 'Disconnecting…' : 'Confirm disconnect'}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={disconnecting}
              onClick={() => setShowDisconnectConfirm(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {statusNotice ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
        >
          {statusNotice}
        </p>
      ) : null}

      {errorMessage ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
        >
          {errorMessage}
        </p>
      ) : null}

      {(!isConnected || showReconnectForm) && renderConnectForm()}
    </Card>
  );
}
