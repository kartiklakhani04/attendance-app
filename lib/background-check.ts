/**
 * Background second-attendance-check module.
 *
 * Flow:
 *   1. After the first check passes, call scheduleSecondCheck().
 *      This persists the pending-check details and starts a background
 *      location-update task (visible on Android as a foreground-service
 *      notification, minimal battery impact).
 *
 *   2. Every location update the task fires.  If the scheduled time has
 *      arrived it POSTs the latest coordinates to /attendance/mark
 *      (embedding omitted → second-check path on the API) and then
 *      cancels itself.
 *
 *   3. If the lecture ends before the offset time (e.g. the student left
 *      the app open but never triggered the check), cancelSecondCheck()
 *      is called automatically.
 *
 * ⚠️  TaskManager.defineTask() MUST be called at module load time.
 *     Import this file in app/_layout.tsx (a single bare import is enough)
 *     so the task is registered before Expo Router renders any screen.
 */

import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';

import {buildApiUrl} from '@/lib/api';


export const SECOND_CHECK_TASK = 'SMART_ATTENDANCE_SECOND_CHECK';
const PENDING_KEY = 'smart_attendance_pending_check_v1';


export type PendingSecondCheck = {
    lectureId: number;
    userId: number;
    /** ISO-8601 datetime at which to submit the second check. */
    checkAt: string;
    /** ISO-8601 datetime when the lecture ends — used to auto-cancel stale tasks. */
    lectureEndsAt: string;
};


TaskManager.defineTask(
    SECOND_CHECK_TASK,
    async ({
               data,
               error,
           }: TaskManager.TaskManagerTaskBody<{ locations: Location.LocationObject[] }>) => {
        if (error) {
            console.error('[SecondCheck]', error.message);
            return;
        }

        const raw = await SecureStore.getItemAsync(PENDING_KEY);
        if (!raw) {
            await _stopTask();
            return;
        }

        const pending: PendingSecondCheck = JSON.parse(raw) as PendingSecondCheck;
        const now = Date.now();

        if (now > new Date(pending.lectureEndsAt).getTime()) {
            console.log('[SecondCheck] Lecture ended — cancelling task.');
            await SecureStore.deleteItemAsync(PENDING_KEY);
            await _stopTask();
            return;
        }

        if (now < new Date(pending.checkAt).getTime()) {
            return;
        }

        // Time to submit — use the most recent location from this batch
        const locations = data?.locations ?? [];
        const loc = locations[locations.length - 1];
        if (!loc) return;

        try {
            const response = await fetch(buildApiUrl('/attendance/mark'), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    lectureId: pending.lectureId,
                    userId: pending.userId,
                    latitude: loc.coords.latitude,
                    longitude: loc.coords.longitude,
                    // embedding intentionally omitted → second-check path on the API
                }),
            });

            if (response.ok) {
                console.log('[SecondCheck] Submitted successfully.');
            } else {
                console.warn('[SecondCheck] Submission failed, will retry on next update.');
                return;
            }
        } catch (fetchErr) {
            console.warn('[SecondCheck] Network error, will retry.', fetchErr);
            return;
        }


        await SecureStore.deleteItemAsync(PENDING_KEY);
        await _stopTask();
    },
);


export async function scheduleSecondCheck(check: PendingSecondCheck): Promise<void> {
    await SecureStore.setItemAsync(PENDING_KEY, JSON.stringify(check));

    // Request background location permission
    const {status} = await Location.requestBackgroundPermissionsAsync();
    if (status !== 'granted') {
        console.warn('[SecondCheck] Background location denied — foreground fallback active.');
        return;
    }

    const isRunning = await Location.hasStartedLocationUpdatesAsync(SECOND_CHECK_TASK);
    if (!isRunning) {
        await Location.startLocationUpdatesAsync(SECOND_CHECK_TASK, {
            accuracy: Location.Accuracy.Balanced,
            // Fire at most once per minute to minimise battery use
            timeInterval: 60_000,
            distanceInterval: 0,
            showsBackgroundLocationIndicator: true,
            foregroundService: {
                notificationTitle: 'Smart Attendance',
                notificationBody: 'Verifying classroom attendance in the background.',
                notificationColor: '#4A90D9',
            },
        });
    }
}

export async function cancelSecondCheck(): Promise<void> {
    await SecureStore.deleteItemAsync(PENDING_KEY);
    await _stopTask();
}

export async function getPendingSecondCheck(): Promise<PendingSecondCheck | null> {
    try {
        const raw = await SecureStore.getItemAsync(PENDING_KEY);
        return raw ? (JSON.parse(raw) as PendingSecondCheck) : null;
    } catch {
        return null;
    }
}

export async function resumePendingSecondCheck(): Promise<void> {
    const pending = await getPendingSecondCheck();
    if (!pending) return;

    const now = Date.now();
    if (now > new Date(pending.lectureEndsAt).getTime()) {
        await SecureStore.deleteItemAsync(PENDING_KEY);
        return;
    }

    const isRunning = await Location.hasStartedLocationUpdatesAsync(SECOND_CHECK_TASK);
    if (isRunning) return; // already running — nothing to do

    const {status} = await Location.getBackgroundPermissionsAsync();
    if (status !== 'granted') return;

    await Location.startLocationUpdatesAsync(SECOND_CHECK_TASK, {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 60_000,
        distanceInterval: 0,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
            notificationTitle: 'Smart Attendance',
            notificationBody: 'Verifying classroom attendance in the background.',
            notificationColor: '#4A90D9',
        },
    });
}

async function _stopTask(): Promise<void> {
    try {
        const isRunning = await Location.hasStartedLocationUpdatesAsync(SECOND_CHECK_TASK);
        if (isRunning) {
            await Location.stopLocationUpdatesAsync(SECOND_CHECK_TASK);
        }
    } catch {
        // ignore
    }
}
