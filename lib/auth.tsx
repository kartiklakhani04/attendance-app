import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react';

import { API_BASE_URL, buildApiUrl, setAuthToken, setSessionExpiredHandler } from '@/lib/api';
import { saveSession, loadSession, clearSession } from '@/lib/session';
import { cancelSecondCheck } from '@/lib/background-check';

type LoginCredentials = {
  email: string;
  password: string;
};

export type StudentSession = {
  id?: number;
  studentId?: string;
  email: string;
  role: string;
  enabled: boolean;
  firstName?: string;
  lastName?: string;
  displayName: string;
  /** JWT bearer token — persisted in SecureStore, attached to every API request. */
  token: string;
};

type AuthState =
  | { status: 'loggedOut' }
  | { status: 'loading' }
  | { status: 'authenticated'; student: StudentSession };

type AuthContextValue = {
  authState: AuthState;
  login: (credentials: LoginCredentials) => Promise<void>;
  logout: () => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: PropsWithChildren) {
  // Start in 'loading' so the app shows a splash until we know if the session exists
  const [authState, setAuthState] = useState<AuthState>({ status: 'loading' });

  // Register a callback so apiFetch can force-logout on HTTP 401
  useEffect(() => {
    setSessionExpiredHandler(() => {
      void clearSession();
      void cancelSecondCheck();
      setAuthState({ status: 'loggedOut' });
    });
  }, []);

  // Restore persisted session on mount
  useEffect(() => {
    loadSession()
      .then((session) => {
        if (session && !isTokenExpired(session.token)) {
          // Sync token to api module so apiFetch can use it immediately
          setAuthToken(session.token);
          setAuthState({ status: 'authenticated', student: session });
        } else {
          // Expired or missing — wipe stale data
          void clearSession();
          setAuthState({ status: 'loggedOut' });
        }
      })
      .catch(() => setAuthState({ status: 'loggedOut' }));
  }, []);

  const login = async (credentials: LoginCredentials) => {
    setAuthState({ status: 'loading' });

    try {
      const student = await loginStudent(credentials);
      await saveSession(student);
      // Make the token available to apiFetch before any subsequent API calls
      setAuthToken(student.token);
      setAuthState({ status: 'authenticated', student });
    } catch (error) {
      setAuthState({ status: 'loggedOut' });
      throw error;
    }
  };

  const logout = () => {
    setAuthToken(null);
    void clearSession();
    void cancelSecondCheck();
    setAuthState({ status: 'loggedOut' });
  };

  return <AuthContext.Provider value={{ authState, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }

  return context;
}

async function loginStudent({ email, password }: LoginCredentials): Promise<StudentSession> {
  let response: Response;

  try {
    response = await fetch(buildApiUrl('/users/login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: email.trim(),
        password,
      }),
    });
  } catch {
    throw new Error(
      `Could not reach ${API_BASE_URL}. If you are testing on Android, use 10.0.2.2 for the emulator or set EXPO_PUBLIC_API_URL to your computer's LAN IP.`,
    );
  }

  const payload = await readResponseBody(response);

  if (response.status === 401) {
    throw new Error('Email or password is incorrect.');
  }

  if (!response.ok) {
    throw new Error(readApiErrorMessage(payload) ?? 'Unable to sign in right now.');
  }

  if (!isRecord(payload)) {
    throw new Error('The login response was not a valid JSON object.');
  }

  // ── JWT token ──────────────────────────────────────────────────────────
  // Backend: LoginResponse { token: string, user: UserDTO }
  // Support both `token` and `jwtToken` field names.
  const token = getString(payload.token) ?? getString(payload.jwtToken);

  if (!token) {
    throw new Error('The login response did not include an authentication token.');
  }

  // ── Unwrap nested user object ──────────────────────────────────────────
  // Backend wraps user fields under `user`. Fall back to flat payload for
  // other potential response shapes.
  const userRecord = getRecord(payload.user) ?? getRecord(payload.student);

  // Helper: check userRecord first, then flat payload
  const fromUser = (key: string) => userRecord?.[key];

  const role = getString(fromUser('role')) ?? getString(payload.role);

  if (!role) {
    throw new Error('The login response did not include a user role.');
  }

  if (!isStudentRole(role)) {
    throw new Error(`Only student accounts are allowed in this app. API returned role: ${role}`);
  }

  const enabled = getBoolean(fromUser('enabled')) ?? getBoolean(payload.enabled);

  if (enabled === false) {
    throw new Error('This account is currently disabled.');
  }

  // ── User fields ────────────────────────────────────────────────────────
  // `name` on UserDTO is set by UserService.login() to firstName + lastName.
  const name        = getString(fromUser('name'))        ?? getString(payload.name);
  const firstName   = getString(fromUser('firstName'))   ?? getString(payload.firstName);
  const lastName    = getString(fromUser('lastName'))    ?? getString(payload.lastName);
  const userEmail   = getString(fromUser('email'))       ?? getString(payload.email)
                   ?? getString(fromUser('studentEmail'));
  const studentId   = getString(fromUser('studentId'))   ?? getString(payload.studentId);
  const userId      = getNumber(fromUser('id'))          ?? getNumber(payload.id);

  if (!userEmail) {
    throw new Error('The login response did not include an email address.');
  }

  // Build display name: prefer the pre-built `name` from UserDTO, then
  // construct from first + last, then fall through buildStudentDisplayName.
  const displayName =
    normalizeString(name) ??
    normalizeString([firstName, lastName].filter(Boolean).join(' ')) ??
    buildStudentDisplayName(payload, userRecord, firstName, lastName);

  if (!displayName) {
    throw new Error('The login response did not include a student name.');
  }

  return {
    id: userId,
    studentId,
    email: userEmail,
    role,
    enabled: enabled ?? true,
    firstName,
    lastName,
    displayName,
    token,
  };
}

/**
 * Decode the JWT payload and check whether `exp` has passed.
 * Returns true (treat as expired) on any parse failure.
 * Uses `atob` — available in Hermes (RN ≥ 0.70) and all Expo SDK versions.
 */
function isTokenExpired(token?: string): boolean {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    // base64url → base64 (pad to multiple of 4)
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    return !payload.exp || payload.exp * 1000 < Date.now();
  } catch {
    return true;
  }
}

async function readResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';

  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  try {
    const text = await response.text();
    return text || null;
  } catch {
    return null;
  }
}

function readApiErrorMessage(payload: unknown) {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    return trimmed || null;
  }

  if (!isRecord(payload)) {
    return null;
  }

  return getString(payload.message) ?? getString(payload.error) ?? getString(payload.details) ?? null;
}

function getRecord(value: unknown) {
  return isRecord(value) ? value : undefined;
}

function getString(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}

function getBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : undefined;
}

function getNumber(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const trimmedValue = value.trim();

    if (trimmedValue && /^-?\d+(\.\d+)?$/.test(trimmedValue)) {
      return Number(trimmedValue);
    }
  }

  return undefined;
}

function buildStudentDisplayName(
  payload: Record<string, unknown>,
  student: Record<string, unknown> | undefined,
  firstName?: string,
  lastName?: string,
) {
  const explicitName = firstNonEmptyString([
    payload.name,
    payload.fullName,
    payload.displayName,
    payload.studentName,
    payload.username,
    student?.name,
    student?.fullName,
    student?.displayName,
    student?.studentName,
    student?.username,
  ]);

  if (explicitName) {
    return explicitName;
  }

  return normalizeString([firstName, lastName].filter(Boolean).join(' '));
}

function firstNonEmptyString(values: unknown[]) {
  for (const value of values) {
    const normalizedValue = normalizeString(getString(value));

    if (normalizedValue) {
      return normalizedValue;
    }
  }

  return undefined;
}

function normalizeString(value?: string) {
  const trimmedValue = value?.trim();

  return trimmedValue ? trimmedValue : undefined;
}

function isStudentRole(role: string) {
  const normalizedRole = role
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');

  return normalizedRole === 'STUDENT' || normalizedRole.endsWith('_STUDENT');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
