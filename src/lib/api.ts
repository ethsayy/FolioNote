export class ApiError extends Error {
  readonly status: number;
  readonly fieldErrors?: Record<string, string[] | undefined>;
  readonly data?: unknown;

  constructor(
    message: string,
    status: number,
    fieldErrors?: Record<string, string[] | undefined>,
    data?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fieldErrors = fieldErrors;
    this.data = data;
  }
}

function getTimeoutMessage(path: string): string {
  if (path.includes('/api/quizzes')) {
    return 'The server request timed out (504). Try 5–10 questions or retry in a moment.';
  }
  if (path.includes('/api/school/')) {
    return 'The Canvas server request timed out (504). Your school Canvas server took too long to respond—please retry in a moment.';
  }
  return 'The server request timed out (504). Please retry in a moment.';
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'FolioNote');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  const contentType = response.headers.get('content-type') ?? '';
  const rawText = await response.text();

  let payload: Record<string, unknown> | null = null;
  const trimmedText = rawText.trim();
  if (trimmedText && (contentType.includes('application/json') || trimmedText.startsWith('{'))) {
    try {
      payload = JSON.parse(trimmedText) as Record<string, unknown>;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && typeof window !== 'undefined') {
      if (path.startsWith('/api/admin/')) {
        if (
          !path.startsWith('/api/admin/login') &&
          !path.startsWith('/api/admin/bootstrap') &&
          !path.startsWith('/api/admin/session')
        ) {
          window.dispatchEvent(new CustomEvent('folionote:admin-unauthorized'));
        }
      } else if (
        !path.startsWith('/api/auth/login') &&
        !path.startsWith('/api/auth/register') &&
        !path.startsWith('/api/auth/recover') &&
        !path.startsWith('/api/auth/session')
      ) {
        window.dispatchEvent(new CustomEvent('folionote:unauthorized'));
      }
    }

    const message =
      payload && typeof payload.error === 'string'
        ? payload.error
        : response.status === 504
          ? getTimeoutMessage(path)
          : `Request failed (${response.status}). Please try again.`;
    throw new ApiError(
      message,
      response.status,
      payload?.fieldErrors as Record<string, string[] | undefined> | undefined,
      payload
    );
  }

  if (payload === null) {
    throw new ApiError(
      `Unexpected server response (${response.status}). Please refresh and try again.`,
      response.status
    );
  }

  return payload as T;
}
