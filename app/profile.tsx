import {MaterialCommunityIcons} from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import {Image} from 'expo-image';
import {router} from 'expo-router';
import {useEffect, useMemo, useState} from 'react';
import {
    ActivityIndicator,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';

import {useAuth} from '@/lib/auth';
import {
    fetchStudentAttendance,
    type AttendanceResult,
    type AttendanceStatus,
    statusLabel,
    statusColor,
    statusBackground,
} from '@/lib/attendance';
import {runFacePipeline} from '@/lib/face-pipeline';
import {fetchStudentSchedule, type LectureScheduleItem} from '@/lib/schedule';
import {saveFaceEmbeddings, getFaceStatus} from '@/lib/student';
import {appTheme} from '@/lib/theme';

type RegisterState =
    | {status: 'idle'}
    | {status: 'processing'}
    | {status: 'saving'}
    | {status: 'success'; verb: 'registered' | 'updated'}
    | {status: 'error'; message: string};

export default function ProfileScreen() {
    const {authState, logout} = useAuth();
    const [imageUri, setImageUri] = useState<string | null>(null);
    const [registerState, setRegisterState] = useState<RegisterState>({status: 'idle'});
    const [faceRegistered, setFaceRegistered] = useState<boolean | null>(null);

    // Attendance data
    const [attendanceRecords, setAttendanceRecords] = useState<AttendanceResult[] | null>(null);
    const [todayLectures, setTodayLectures] = useState<LectureScheduleItem[] | null>(null);
    const [statsLoading, setStatsLoading] = useState(true);

    const student = authState.status === 'authenticated' ? authState.student : null;

    // ── Face status ───────────────────────────────────────────────────────────
    useEffect(() => {
        if (student?.studentId) {
            getFaceStatus(student.studentId)
                .then(setFaceRegistered)
                .catch(() => setFaceRegistered(false));
        }
    }, [student?.studentId]);

    // ── Attendance + today's schedule ─────────────────────────────────────────
    useEffect(() => {
        if (!student?.id) return;
        setStatsLoading(true);
        Promise.allSettled([
            fetchStudentAttendance(student.id),
            fetchStudentSchedule(student.id),
        ]).then(([recordsResult, scheduleResult]) => {
            if (recordsResult.status === 'fulfilled') {
                setAttendanceRecords(recordsResult.value);
            } else {
                setAttendanceRecords([]);
            }
            if (scheduleResult.status === 'fulfilled') {
                const today = formatDateStr(new Date());
                setTodayLectures(scheduleResult.value.filter((l) => l.lectureDate === today));
            } else {
                setTodayLectures([]);
            }
        }).finally(() => setStatsLoading(false));
    }, [student?.id]);

    // ── Derived stats ─────────────────────────────────────────────────────────
    const stats = useMemo(() => {
        if (!attendanceRecords?.length) return null;
        const total    = attendanceRecords.length;
        const present  = attendanceRecords.filter((r) => r.status === 'PRESENT').length;
        const late     = attendanceRecords.filter((r) => r.status === 'LATE_PRESENT').length;
        const absent   = attendanceRecords.filter((r) => r.status === 'ABSENT').length;
        const earlyLeft = attendanceRecords.filter((r) => r.status === 'EARLY_LEFT').length;
        const attended = present + late;
        const rate     = total > 0 ? Math.round((attended / total) * 100) : 0;
        return {total, present, late, absent, earlyLeft, attended, rate};
    }, [attendanceRecords]);

    // Map lectureId → record for today's schedule
    const todayRecordMap = useMemo(() => {
        const map = new Map<number, AttendanceResult>();
        for (const r of attendanceRecords ?? []) map.set(r.lectureId, r);
        return map;
    }, [attendanceRecords]);

    if (!student) {
        router.replace('/');
        return null;
    }

    const initials  = getInitials(student.displayName);
    const isBusy    = registerState.status === 'processing' || registerState.status === 'saving';

    // ── Image / face registration ─────────────────────────────────────────────
    const pickImage = async (source: 'camera' | 'library') => {
        let result: ImagePicker.ImagePickerResult;
        if (source === 'camera') {
            const perm = await ImagePicker.requestCameraPermissionsAsync();
            if (!perm.granted) return;
            result = await ImagePicker.launchCameraAsync({mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1});
        } else {
            const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (!perm.granted) return;
            result = await ImagePicker.launchImageLibraryAsync({mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1});
        }
        if (result.canceled || !result.assets[0]) return;
        const uri = result.assets[0].uri;
        setImageUri(uri);
        void runRegistration(uri);
    };

    const runRegistration = async (uri: string) => {
        if (!student.studentId) {
            setRegisterState({status: 'error', message: 'Student ID is missing. Please log out and sign in again.'});
            return;
        }
        const verb = faceRegistered ? 'updated' : 'registered';
        setRegisterState({status: 'processing'});
        try {
            const {embedding} = await runFacePipeline(uri);
            setRegisterState({status: 'saving'});
            await saveFaceEmbeddings(student.studentId, [embedding]);
            setFaceRegistered(true);
            setRegisterState({status: 'success', verb});
        } catch (err) {
            setRegisterState({status: 'error', message: err instanceof Error ? err.message : 'Something went wrong.'});
        }
    };

    // ── Today's lecture status label ──────────────────────────────────────────
    const getLectureStatus = (lecture: LectureScheduleItem): {label: string; color: string; bg: string} | null => {
        const rec = todayRecordMap.get(Number(lecture.id));
        if (rec) return {label: statusLabel(rec.status), color: statusColor(rec.status), bg: statusBackground(rec.status)};
        const now = new Date();
        const nowMins = now.getHours() * 60 + now.getMinutes();
        const startMins = parseTimeToMinutes(lecture.startTime);
        const endMins   = parseTimeToMinutes(lecture.endTime);
        if (startMins !== null && endMins !== null) {
            if (nowMins >= startMins && nowMins < endMins) return {label: 'In Session', color: '#1D4ED8', bg: '#DBEAFE'};
            if (nowMins < startMins) return {label: 'Upcoming', color: appTheme.colors.mutedText, bg: appTheme.colors.surfaceAlt};
        }
        return {label: 'Missed', color: '#991B1B', bg: '#FEE2E2'};
    };

    // ── Render ────────────────────────────────────────────────────────────────
    return (
        <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
            {/* Header bar */}
            <View style={styles.headerBar}>
                <Pressable onPress={() => router.back()} style={({pressed}) => [styles.backBtn, pressed && styles.pressed]}>
                    <MaterialCommunityIcons color={appTheme.colors.text} name="arrow-left" size={22}/>
                </Pressable>
                <Text style={styles.headerTitle}>My Profile</Text>
                <Pressable onPress={logout} style={({pressed}) => [styles.logoutBtn, pressed && styles.pressed]}>
                    <MaterialCommunityIcons color={appTheme.colors.absentRed} name="logout" size={16}/>
                    <Text style={styles.logoutBtnText}>Logout</Text>
                </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>

                {/* ── Profile card ───────────────────────────────────────────── */}
                <View style={styles.profileCard}>
                    <View style={styles.avatarLarge}>
                        <Text style={styles.avatarLargeText}>{initials}</Text>
                    </View>
                    <Text style={styles.studentName}>{student.displayName}</Text>
                    <Text style={styles.studentEmail}>{student.email}</Text>
                    {student.studentId ? (
                        <View style={styles.idPill}>
                            <MaterialCommunityIcons color={appTheme.colors.attendanceBlueDark} name="identifier" size={13}/>
                            <Text style={styles.idPillText}>{student.studentId}</Text>
                        </View>
                    ) : null}
                    {/* Attendance rate badge inside profile card */}
                    {stats ? (
                        <View style={styles.rateBadge}>
                            <Text style={styles.rateValue}>{stats.rate}%</Text>
                            <Text style={styles.rateLabel}>Attendance Rate</Text>
                        </View>
                    ) : null}
                </View>

                {/* ── Today's Schedule ───────────────────────────────────────── */}
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionTitle}>Today&apos;s Schedule</Text>
                        {todayLectures !== null ? (
                            <View style={styles.countPill}>
                                <Text style={styles.countPillText}>
                                    {todayLectures.length} {todayLectures.length === 1 ? 'class' : 'classes'}
                                </Text>
                            </View>
                        ) : null}
                    </View>

                    {statsLoading && todayLectures === null ? (
                        <View style={styles.loadingRow}>
                            <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                            <Text style={styles.loadingText}>Loading today&apos;s schedule…</Text>
                        </View>
                    ) : !todayLectures?.length ? (
                        <View style={styles.emptyCard}>
                            <MaterialCommunityIcons color={appTheme.colors.border} name="calendar-blank-outline" size={28}/>
                            <Text style={styles.emptyText}>No classes scheduled for today</Text>
                        </View>
                    ) : (
                        <View style={styles.scheduleList}>
                            {todayLectures.map((lecture) => {
                                const status = getLectureStatus(lecture);
                                return (
                                    <View key={lecture.id} style={styles.scheduleItem}>
                                        {/* Left: time */}
                                        <View style={styles.scheduleTime}>
                                            <Text style={styles.scheduleTimeText}>
                                                {formatClockTime(lecture.startTime)}
                                            </Text>
                                            <Text style={styles.scheduleTimeSep}>–</Text>
                                            <Text style={styles.scheduleTimeText}>
                                                {formatClockTime(lecture.endTime)}
                                            </Text>
                                        </View>

                                        {/* Vertical divider line */}
                                        <View style={styles.scheduleLineWrapper}>
                                            <View style={[
                                                styles.scheduleLine,
                                                status ? {backgroundColor: status.color} : undefined,
                                            ]}/>
                                        </View>

                                        {/* Right: lecture info */}
                                        <View style={styles.scheduleInfo}>
                                            <Text numberOfLines={1} style={styles.scheduleModule}>
                                                {lecture.moduleName}
                                            </Text>
                                            <Text numberOfLines={1} style={styles.scheduleCourse}>
                                                {lecture.courseName}
                                            </Text>
                                            <View style={styles.scheduleMeta}>
                                                <MaterialCommunityIcons
                                                    color={appTheme.colors.mutedText}
                                                    name="map-marker-outline"
                                                    size={11}
                                                />
                                                <Text numberOfLines={1} style={styles.scheduleMetaText}>
                                                    {lecture.classroomName ?? 'Room TBA'}
                                                </Text>
                                            </View>
                                        </View>

                                        {/* Status badge */}
                                        {status ? (
                                            <View style={[styles.statusBadge, {backgroundColor: status.bg}]}>
                                                <Text style={[styles.statusBadgeText, {color: status.color}]}>
                                                    {status.label}
                                                </Text>
                                            </View>
                                        ) : null}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                </View>

                {/* ── Attendance Overview ─────────────────────────────────────── */}
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionTitle}>Attendance Overview</Text>
                    </View>

                    {statsLoading && !stats ? (
                        <View style={styles.loadingRow}>
                            <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                            <Text style={styles.loadingText}>Loading attendance records…</Text>
                        </View>
                    ) : !stats ? (
                        <View style={styles.emptyCard}>
                            <MaterialCommunityIcons color={appTheme.colors.border} name="chart-bar" size={28}/>
                            <Text style={styles.emptyText}>No attendance records yet</Text>
                        </View>
                    ) : (
                        <>
                            {/* Attendance rate bar */}
                            <View style={styles.rateBarCard}>
                                <View style={styles.rateBarHeader}>
                                    <Text style={styles.rateBarLabel}>Overall Attendance</Text>
                                    <Text style={styles.rateBarValue}>{stats.attended}/{stats.total} classes</Text>
                                </View>
                                <View style={styles.rateBarTrack}>
                                    <View
                                        style={[
                                            styles.rateBarFill,
                                            {
                                                width: `${stats.rate}%` as `${number}%`,
                                                backgroundColor:
                                                    stats.rate >= 75 ? '#16A34A' :
                                                    stats.rate >= 50 ? '#CA8A04' :
                                                    '#DC2626',
                                            },
                                        ]}
                                    />
                                </View>
                                <Text style={[
                                    styles.rateBarPercent,
                                    {color: stats.rate >= 75 ? '#16A34A' : stats.rate >= 50 ? '#CA8A04' : '#DC2626'},
                                ]}>
                                    {stats.rate}% attendance rate
                                </Text>
                            </View>

                            {/* Stats grid */}
                            <View style={styles.statsGrid}>
                                <StatCard
                                    bg="#DCFCE7"
                                    border="#4ADE80"
                                    icon="check-circle-outline"
                                    iconColor="#16A34A"
                                    label="Present"
                                    value={stats.present}
                                />
                                <StatCard
                                    bg="#FEF9C3"
                                    border="#FDE047"
                                    icon="clock-alert-outline"
                                    iconColor="#CA8A04"
                                    label="Late"
                                    value={stats.late}
                                />
                                <StatCard
                                    bg="#FEE2E2"
                                    border="#FCA5A5"
                                    icon="close-circle-outline"
                                    iconColor="#DC2626"
                                    label="Absent"
                                    value={stats.absent}
                                />
                                <StatCard
                                    bg="#FFEDD5"
                                    border="#FDBA74"
                                    icon="exit-run"
                                    iconColor="#EA580C"
                                    label="Left Early"
                                    value={stats.earlyLeft}
                                />
                            </View>
                        </>
                    )}
                </View>

                {/* ── Face registration ──────────────────────────────────────── */}
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionTitle}>
                            {faceRegistered ? 'Update Face' : 'Face Registration'}
                        </Text>
                        {faceRegistered === null ? (
                            <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                        ) : faceRegistered ? (
                            <View style={[styles.badge, styles.badgeGreen]}>
                                <View style={[styles.badgeDot, styles.badgeDotGreen]}/>
                                <Text style={[styles.badgeText, styles.badgeTextGreen]}>Registered</Text>
                            </View>
                        ) : (
                            <View style={[styles.badge, styles.badgeGray]}>
                                <View style={[styles.badgeDot, styles.badgeDotGray]}/>
                                <Text style={[styles.badgeText, styles.badgeTextGray]}>Not Registered</Text>
                            </View>
                        )}
                    </View>

                    <Text style={styles.sectionSubtitle}>
                        {faceRegistered
                            ? 'Your face biometrics are saved. Take a new photo to update them.'
                            : 'Register your face to enable biometric attendance. Centre your face and ensure good lighting.'}
                    </Text>

                    {/* Image preview */}
                    <View style={styles.imageBox}>
                        {imageUri ? (
                            <Image contentFit="cover" source={{uri: imageUri}} style={styles.imagePreview}/>
                        ) : (
                            <View style={styles.imagePlaceholder}>
                                <MaterialCommunityIcons color={appTheme.colors.border} name="face-recognition" size={52}/>
                                <Text style={styles.imagePlaceholderText}>No image selected</Text>
                                <Text style={styles.imagePlaceholderHint}>
                                    Use the buttons below to add a face photo
                                </Text>
                            </View>
                        )}
                    </View>

                    {/* Inline status feedback */}
                    {registerState.status === 'processing' ? (
                        <View style={styles.statusRow}>
                            <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                            <Text style={styles.statusText}>Analysing face…</Text>
                        </View>
                    ) : registerState.status === 'saving' ? (
                        <View style={styles.statusRow}>
                            <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                            <Text style={styles.statusText}>Saving to server…</Text>
                        </View>
                    ) : registerState.status === 'success' ? (
                        <View style={[styles.statusRow, styles.statusRowSuccess]}>
                            <MaterialCommunityIcons color="#4E8D17" name="check-circle-outline" size={18}/>
                            <Text style={[styles.statusText, styles.statusTextSuccess]}>
                                Face {registerState.verb} successfully
                            </Text>
                        </View>
                    ) : registerState.status === 'error' ? (
                        <View style={[styles.statusRow, styles.statusRowError]}>
                            <MaterialCommunityIcons color={appTheme.colors.absentRed} name="alert-circle-outline" size={18}/>
                            <Text style={[styles.statusText, styles.statusTextError]}>
                                {registerState.message}
                            </Text>
                        </View>
                    ) : null}

                    {/* Picker buttons */}
                    <View style={styles.pickerRow}>
                        <Pressable
                            disabled={isBusy}
                            onPress={() => void pickImage('camera')}
                            style={({pressed}) => [styles.pickerBtn, styles.pickerBtnPrimary, isBusy && styles.disabledBtn, pressed && !isBusy && styles.pressed]}
                        >
                            <MaterialCommunityIcons color="#fff" name="camera-outline" size={20}/>
                            <Text style={styles.pickerBtnPrimaryText}>Camera</Text>
                        </Pressable>
                        <Pressable
                            disabled={isBusy}
                            onPress={() => void pickImage('library')}
                            style={({pressed}) => [styles.pickerBtn, styles.pickerBtnSecondary, isBusy && styles.disabledBtn, pressed && !isBusy && styles.pressed]}
                        >
                            <MaterialCommunityIcons color={appTheme.colors.attendanceBlueDark} name="folder-image" size={20}/>
                            <Text style={styles.pickerBtnSecondaryText}>Upload File</Text>
                        </Pressable>
                    </View>
                </View>

                <View style={{height: 40}}/>
            </ScrollView>
        </SafeAreaView>
    );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function StatCard({
    icon, iconColor, label, value, bg, border,
}: {
    icon: string; iconColor: string; label: string; value: number; bg: string; border: string;
}) {
    return (
        <View style={[statCardStyles.card, {backgroundColor: bg, borderColor: border}]}>
            <MaterialCommunityIcons color={iconColor} name={icon as never} size={22}/>
            <Text style={[statCardStyles.value, {color: iconColor}]}>{value}</Text>
            <Text style={statCardStyles.label}>{label}</Text>
        </View>
    );
}

const statCardStyles = StyleSheet.create({
    card: {
        flex: 1,
        alignItems: 'center',
        gap: 4,
        borderRadius: 16,
        borderWidth: 1.5,
        paddingVertical: 14,
        paddingHorizontal: 6,
    },
    value: {
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 22,
        lineHeight: 26,
    },
    label: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 11,
    },
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'ST';
    return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
}

function formatDateStr(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function parseTimeToMinutes(time: string): number | null {
    const match = time.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
}

function formatClockTime(time: string): string {
    const mins = parseTimeToMinutes(time);
    if (mins === null) return time;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const dh = h % 12 || 12;
    return `${dh}:${m.toString().padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
        backgroundColor: appTheme.colors.background,
    },
    pressed: {
        opacity: 0.85,
        transform: [{scale: 0.98}],
    },

    // ── Header ───────────────────────────────────────────────────────────────
    headerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: appTheme.colors.border,
        backgroundColor: appTheme.colors.background,
    },
    backBtn: {
        height: 38,
        width: 38,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderWidth: 1,
        borderColor: appTheme.colors.border,
    },
    headerTitle: {
        flex: 1,
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 18,
    },
    logoutBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: appTheme.radius.pill,
        borderWidth: 1,
        borderColor: '#F5C5C5',
        backgroundColor: '#FEF0F0',
        paddingHorizontal: 12,
        paddingVertical: 7,
    },
    logoutBtnText: {
        color: appTheme.colors.absentRed,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 12,
    },

    // ── Scroll ───────────────────────────────────────────────────────────────
    scrollContent: {
        paddingHorizontal: 20,
        paddingTop: 20,
        gap: 20,
    },

    // ── Profile card ─────────────────────────────────────────────────────────
    profileCard: {
        alignItems: 'center',
        gap: 6,
        borderRadius: appTheme.radius.xl,
        backgroundColor: appTheme.colors.surface,
        borderWidth: 1,
        borderColor: appTheme.colors.border,
        paddingVertical: 28,
        paddingHorizontal: 20,
        shadowColor: '#88A6D8',
        shadowOffset: {width: 0, height: 8},
        shadowOpacity: 0.1,
        shadowRadius: 18,
        elevation: 4,
    },
    avatarLarge: {
        height: 80,
        width: 80,
        borderRadius: 40,
        backgroundColor: appTheme.colors.attendanceBlue,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 8,
        shadowColor: appTheme.colors.attendanceBlue,
        shadowOffset: {width: 0, height: 6},
        shadowOpacity: 0.3,
        shadowRadius: 12,
        elevation: 6,
    },
    avatarLargeText: {
        color: '#fff',
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 28,
    },
    studentName: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 24,
        lineHeight: 30,
    },
    studentEmail: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 14,
    },
    idPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        marginTop: 4,
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.lightBlue,
        borderWidth: 1,
        borderColor: appTheme.colors.attendanceBlue,
        paddingHorizontal: 12,
        paddingVertical: 5,
    },
    idPillText: {
        color: appTheme.colors.attendanceBlueDark,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 12,
    },
    rateBadge: {
        alignItems: 'center',
        marginTop: 10,
        paddingTop: 10,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: appTheme.colors.border,
        width: '100%',
    },
    rateValue: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 32,
        lineHeight: 38,
    },
    rateLabel: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 12,
        letterSpacing: 0.4,
    },

    // ── Sections ─────────────────────────────────────────────────────────────
    section: {
        gap: 12,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    sectionTitle: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 18,
    },
    sectionSubtitle: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 13,
        lineHeight: 19,
    },
    countPill: {
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.lightBlue,
        paddingHorizontal: 10,
        paddingVertical: 4,
    },
    countPillText: {
        color: appTheme.colors.attendanceBlueDark,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 12,
    },
    loadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 14,
    },
    loadingText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },
    emptyCard: {
        alignItems: 'center',
        gap: 8,
        borderRadius: 18,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        paddingVertical: 24,
    },
    emptyText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },

    // ── Today's schedule list ─────────────────────────────────────────────────
    scheduleList: {
        borderRadius: 18,
        backgroundColor: appTheme.colors.surface,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        overflow: 'hidden',
    },
    scheduleItem: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 14,
        paddingHorizontal: 14,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: appTheme.colors.border,
    },
    scheduleTime: {
        width: 58,
        alignItems: 'flex-end',
        gap: 1,
    },
    scheduleTimeText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
    },
    scheduleTimeSep: {
        color: appTheme.colors.border,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 10,
    },
    scheduleLineWrapper: {
        width: 3,
        alignSelf: 'stretch',
        alignItems: 'center',
    },
    scheduleLine: {
        flex: 1,
        width: 3,
        borderRadius: 2,
        backgroundColor: appTheme.colors.border,
    },
    scheduleInfo: {
        flex: 1,
        gap: 2,
    },
    scheduleModule: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 13,
        lineHeight: 17,
    },
    scheduleCourse: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 11,
    },
    scheduleMeta: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        marginTop: 2,
    },
    scheduleMetaText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 11,
    },
    statusBadge: {
        borderRadius: appTheme.radius.pill,
        paddingHorizontal: 9,
        paddingVertical: 4,
    },
    statusBadgeText: {
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 11,
    },

    // ── Attendance overview ───────────────────────────────────────────────────
    rateBarCard: {
        borderRadius: 16,
        backgroundColor: appTheme.colors.surface,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        padding: 16,
        gap: 8,
    },
    rateBarHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    rateBarLabel: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 13,
    },
    rateBarValue: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 12,
    },
    rateBarTrack: {
        height: 8,
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        overflow: 'hidden',
    },
    rateBarFill: {
        height: '100%',
        borderRadius: appTheme.radius.pill,
    },
    rateBarPercent: {
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 12,
    },
    statsGrid: {
        flexDirection: 'row',
        gap: 10,
    },

    // ── Registration status badge ─────────────────────────────────────────────
    badge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderRadius: appTheme.radius.pill,
        borderWidth: 1,
        paddingHorizontal: 10,
        paddingVertical: 4,
    },
    badgeGreen:     {backgroundColor: '#EDF7E6', borderColor: '#A3D48B'},
    badgeGray:      {backgroundColor: appTheme.colors.surfaceAlt, borderColor: appTheme.colors.border},
    badgeDot:       {width: 7, height: 7, borderRadius: 4},
    badgeDotGreen:  {backgroundColor: '#4E8D17'},
    badgeDotGray:   {backgroundColor: appTheme.colors.border},
    badgeText:      {fontFamily: appTheme.fonts.bodyBold, fontSize: 12},
    badgeTextGreen: {color: '#3A6A10'},
    badgeTextGray:  {color: appTheme.colors.mutedText},

    // ── Image box ─────────────────────────────────────────────────────────────
    imageBox: {
        borderRadius: 20,
        overflow: 'hidden',
        borderWidth: 1.5,
        borderColor: appTheme.colors.border,
        backgroundColor: appTheme.colors.surfaceAlt,
    },
    imagePreview: {
        width: '100%',
        aspectRatio: 1,
    },
    imagePlaceholder: {
        aspectRatio: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        padding: 30,
    },
    imagePlaceholderText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 15,
    },
    imagePlaceholderHint: {
        color: appTheme.colors.border,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 13,
        textAlign: 'center',
    },

    // ── Status row ────────────────────────────────────────────────────────────
    statusRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderRadius: 12,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderWidth: 1,
        borderColor: appTheme.colors.border,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    statusRowSuccess: {backgroundColor: '#EDF7E6', borderColor: '#A3D48B'},
    statusRowError:   {backgroundColor: '#FEF0F0', borderColor: '#F5C5C5'},
    statusText: {
        flex: 1,
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },
    statusTextSuccess: {color: '#3A6A10'},
    statusTextError:   {color: appTheme.colors.absentRed},

    // ── Picker buttons ────────────────────────────────────────────────────────
    pickerRow: {
        flexDirection: 'row',
        gap: 12,
    },
    pickerBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        borderRadius: 16,
        paddingVertical: 14,
    },
    pickerBtnPrimary: {
        backgroundColor: appTheme.colors.attendanceBlue,
        shadowColor: appTheme.colors.attendanceBlue,
        shadowOffset: {width: 0, height: 4},
        shadowOpacity: 0.28,
        shadowRadius: 8,
        elevation: 4,
    },
    pickerBtnSecondary: {
        backgroundColor: appTheme.colors.surface,
        borderWidth: 1.5,
        borderColor: appTheme.colors.border,
    },
    pickerBtnPrimaryText: {
        color: '#fff',
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 15,
    },
    pickerBtnSecondaryText: {
        color: appTheme.colors.attendanceBlueDark,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 15,
    },
    disabledBtn: {
        opacity: 0.5,
    },
});
