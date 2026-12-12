let currentCsrfToken = '';

export function setCsrfToken(token: string) {
  currentCsrfToken = token;
}

export function getCsrfToken(): string {
  return currentCsrfToken;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: any;

  constructor(status: number, code: string, message: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (options.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && currentCsrfToken) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.message || `Request failed (${res.status})`;
    if (data.error === 'VALIDATION_ERROR' && data.details && typeof data.details === 'object') {
      const firstErrors = Object.entries(data.details)
        .flatMap(([field, errs]) => (Array.isArray(errs) && errs.length > 0 ? [`${field}: ${errs[0]}`] : []))
        .slice(0, 3);
      if (firstErrors.length > 0) {
        msg = `${msg} (${firstErrors.join('; ')})`;
      }
    }
    throw new ApiError(res.status, data.error || 'HTTP_ERROR', msg, data.details);
  }
  return data as T;
}
