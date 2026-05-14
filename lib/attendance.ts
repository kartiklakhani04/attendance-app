import { apiFetch } from '@/lib/api';

export type AttendanceStatus = 'PRESENT' | 'LATE_PRESENT' | 'ABSENT' | 'EARLY_LEFT';

export type AttendanceResult = {
  id: number;
  lectureId: number;
  moduleName: string;
  status: AttendanceStatus;
  firstVerifiedAt: string | null;
  secondVerifiedAt: string | null;
  firstCheckPassed: boolean;
  secondCheckPassed: boolean;
  insideRadius?: boolean;
  faceMatched?: boolean;
  distanceMeters?: number;
  allowedRadiusMeters?: number;
};

export type MarkAttendanceRequest = {
  lectureId: number;
  userId: number;
  /**
   * 512-dimensional float vector produced by runFacePipeline on-device.
   * Required for the first check; omit (leave undefined) for the second check.
   */
  embedding?: number[];
  latitude: number;
  longitude: number;
};

export async function markAttendance(request: MarkAttendanceRequest): Promise<AttendanceResult> {
  return apiFetch<AttendanceResult>('/attendance/mark', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

/**
 * Returns the current attendance record for a specific lecture, or null if
 * the student has not marked attendance yet.
 */
export async function fetchLectureAttendance(
  lectureId: number,
  userId: number,
): Promise<AttendanceResult | null> {
  try {
    return await apiFetch<AttendanceResult>(
      `/attendance/lecture/${lectureId}/student/${userId}`,
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'HTTP 404') return null;
    throw err;
  }
}

export async function fetchStudentAttendance(userId: number): Promise<AttendanceResult[]> {
  const payload = await apiFetch<unknown>(`/attendance/student/${userId}`);
  return Array.isArray(payload) ? (payload as AttendanceResult[]) : [];
}

export function statusLabel(status: AttendanceStatus): string {
  switch (status) {
    case 'PRESENT':      return 'Present';
    case 'LATE_PRESENT': return 'Late';
    case 'ABSENT':       return 'Absent';
    case 'EARLY_LEFT':   return 'Left Early';
  }
}

export function statusColor(status: AttendanceStatus): string {
  switch (status) {
    case 'PRESENT':      return '#4E8D17';
    case 'LATE_PRESENT': return '#B17A19';
    case 'ABSENT':       return '#D24D4D';
    case 'EARLY_LEFT':   return '#D24D4D';
  }
}

export function statusBackground(status: AttendanceStatus): string {
  switch (status) {
    case 'PRESENT':      return '#F3F8EA';
    case 'LATE_PRESENT': return '#FDF5E6';
    case 'ABSENT':       return '#F9E4E8';
    case 'EARLY_LEFT':   return '#F9E4E8';
  }
}
