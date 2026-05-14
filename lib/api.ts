import { Platform } from 'react-native';

const configuredBaseUrl = process.env.EXPO_PUBLIC_API_URL?.trim();

export const API_BASE_URL =
    configuredBaseUrl ||
    (Platform.OS === 'android'
        ? 'http://192.168.1.104:8080/api'
        : 'http://localhost:8080/api');

export function buildApiUrl(path: string) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

// ── Token store ───────────────────────────────────────────────────────────────
//
// Module-level singleton — avoids passing the token through every call site.
// AuthProvider calls setAuthToken after login / session restore / logout.

let _token: string | null = null;
let _onSessionExpired: (() => void) | null = null;

/** Called by AuthProvider whenever the token changes (login, restore, logout). */
export function setAuthToken(token: string | null): void {
  _token = token;
}

/**
 * Called by AuthProvider once on mount.
 * The handler should clear auth state so the app routes back to the login screen.
 * Triggered automatically when the server returns HTTP 401.
 */
export function setSessionExpiredHandler(handler: () => void): void {
  _onSessionExpired = handler;
}

// ── Authenticated fetch ───────────────────────────────────────────────────────

/**
 * Drop-in replacement for `fetch` against the API.
 *
 * - Attaches `Authorization: Bearer <token>` when a token is loaded.
 * - On **401**: clears the stored token, fires the session-expired handler
 *   (AuthProvider clears SecureStore and routes to login), then throws.
 * - On other non-2xx: throws with the API error message if one is present.
 * - On 204 No Content: returns `undefined` cast to T.
 */
export async function apiFetch<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers as Record<string, string> | undefined),
  };

  if (_token) {
    headers['Authorization'] = `Bearer ${_token}`;
  }

  const response = await fetch(buildApiUrl(path), {
    ...options,
    headers,
  });

  if (response.status === 401) {
    _token = null;
    _onSessionExpired?.();
    throw new Error('Your session has expired. Please sign in again.');
  }

  if (response.status === 204) {
    return undefined as T;
  }

  if (!response.ok) {
    const body = await readBody(response);
    throw new Error(readErrorMessage(body) ?? `HTTP ${response.status}`);
  }

  return response.json() as Promise<T>;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function readBody(response: Response): Promise<unknown> {
  const ct = response.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    try { return await response.json(); } catch { return null; }
  }
  try { return (await response.text()) || null; } catch { return null; }
}

function readErrorMessage(payload: unknown): string | null {
  if (typeof payload === 'string') return payload.trim() || null;
  if (typeof payload === 'object' && payload !== null) {
    const p = payload as Record<string, unknown>;
    const msg = p['message'] ?? p['error'] ?? p['details'];
    return typeof msg === 'string' ? msg.trim() || null : null;
  }
  return null;
}
