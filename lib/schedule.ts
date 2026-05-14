import { apiFetch } from '@/lib/api';

export type LectureScheduleItem = {
    id: string;
    moduleName: string;
    teacherName: string;
    courseName: string;
    classroomName: string | null;
    lectureDate: string;
    startTime: string;
    endTime: string;
    lateToleranceMinutes: number | null;
    secondCheckOffsetMinutes: number | null;
    classroomLatitude: number | null;
    classroomLongitude: number | null;
    classroomRadiusMeters: number | null;
};

export async function fetchStudentSchedule(userId: number): Promise<LectureScheduleItem[]> {
    const payload = await apiFetch<unknown>(`/lectures/user/${userId}`);

    if (!Array.isArray(payload)) return [];

    return payload.map((item: Record<string, unknown>) => ({
        id: String(item.id),
        moduleName: String(item.moduleName ?? ''),
        teacherName: String(item.teacherName ?? ''),
        courseName: String(item.courseName ?? ''),
        classroomName: item.classroomName != null ? String(item.classroomName) : null,
        lectureDate: String(item.lectureDate ?? ''),
        startTime: String(item.startTime ?? '00:00:00'),
        endTime: String(item.endTime ?? '00:00:00'),
        lateToleranceMinutes: item.lateToleranceMinutes != null ? Number(item.lateToleranceMinutes) : null,
        secondCheckOffsetMinutes: item.secondCheckOffsetMinutes != null ? Number(item.secondCheckOffsetMinutes) : null,
        classroomLatitude: item.classroomLatitude != null ? Number(item.classroomLatitude) : null,
        classroomLongitude: item.classroomLongitude != null ? Number(item.classroomLongitude) : null,
        classroomRadiusMeters: item.classroomRadiusMeters != null ? Number(item.classroomRadiusMeters) : null,
    }));
}
