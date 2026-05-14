/**
 * Persistent login session stored in device's secure encrypted storage.
 * The session survives app restarts and backgrounding.
 */
import * as SecureStore from 'expo-secure-store';

import type {StudentSession} from '@/lib/auth';

const SESSION_KEY = 'smart_attendance_session_v1';

export async function saveSession(session: StudentSession): Promise<void> {
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
}

export async function loadSession(): Promise<StudentSession | null> {
    try {
        const raw = await SecureStore.getItemAsync(SESSION_KEY);
        return raw ? (JSON.parse(raw) as StudentSession) : null;
    } catch {
        return null;
    }
}

export async function clearSession(): Promise<void> {
    try {
        await SecureStore.deleteItemAsync(SESSION_KEY);
    } catch {
        // ignore — key may not exist
    }
}
