import {MaterialCommunityIcons} from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import {Redirect, router} from 'expo-router';
import {useEffect, useMemo, useState} from 'react';
import {
    ActivityIndicator,
    Modal,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';

import {AppShell} from '@/components/app-shell';
import {useAuth} from '@/lib/auth';
import {markAttendance, fetchLectureAttendance, fetchStudentAttendance, type AttendanceResult, statusLabel, statusColor, statusBackground} from '@/lib/attendance';
import {scheduleSecondCheck, cancelSecondCheck, getPendingSecondCheck, type PendingSecondCheck} from '@/lib/background-check';
import {runFacePipeline} from '@/lib/face-pipeline';
import {fetchStudentSchedule, type LectureScheduleItem} from '@/lib/schedule';
import {appTheme} from '@/lib/theme';

type ScheduleStatus = 'loading' | 'ready' | 'error';
type WeekDay = {dateStr: string; dayName: string; dateLabel: string; isToday: boolean};
type CardColor = {bg: string; border: string; text: string; badgeBg: string};
type LectureCardState = 'active' | 'present' | 'late' | 'absent' | 'early_left' | 'past_unmarked' | 'upcoming_today' | 'upcoming_future';

type AttendState =
    | {status: 'idle'}
    | {status: 'locating'}
    | {status: 'capturing'}
    | {status: 'processing'}
    | {status: 'submitting'}
    | {status: 'done'; result: AttendanceResult}
    | {status: 'error'; message: string};

const HOUR_HEIGHT = 72;
const START_HOUR = 8;
const END_HOUR = 20;
const HOURS = Array.from({length: END_HOUR - START_HOUR}, (_, i) => START_HOUR + i);
const TIME_COL_WIDTH = 44;
const DAY_COL_WIDTH = 155;
const DAY_HEADER_HEIGHT = 52;
const GRID_HEIGHT = HOURS.length * HOUR_HEIGHT;

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const CARD_PALETTE: CardColor[] = [
    {bg: '#E8F0FE', border: '#6495ED', text: '#3E73D8', badgeBg: '#6495ED'},
    {bg: '#EFF7E1', border: '#8DB600', text: '#4A7800', badgeBg: '#8DB600'},
    {bg: '#F0EBFF', border: '#9B7DFF', text: '#6B4FE6', badgeBg: '#9B7DFF'},
    {bg: '#FFF0E6', border: '#FF8C42', text: '#C4540A', badgeBg: '#FF8C42'},
];

export default function HomeScreen() {
    const {authState, logout} = useAuth();
    const [lectures, setLectures] = useState<LectureScheduleItem[]>([]);
    const [scheduleStatus, setScheduleStatus] = useState<ScheduleStatus>('loading');
    const [scheduleError, setScheduleError] = useState<string | null>(null);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [selectedLectureId, setSelectedLectureId] = useState<string | null>(null);
    const [weekOffset, setWeekOffset] = useState(0);
    const [attendState, setAttendState] = useState<AttendState>({status: 'idle'});
    // Existing attendance record for the currently open lecture (null = none, 'loading' = fetching)
    const [attendRecord, setAttendRecord] = useState<AttendanceResult | null | 'loading'>(null);
    // Tracks whether a background second-check is pending (used to drive the foreground fallback timer)
    const [pendingCheck, setPendingCheck] = useState<PendingSecondCheck | null>(null);
    // Map of lectureId → attendance record, drives timetable card colours
    const [attendanceMap, setAttendanceMap] = useState<Map<number, AttendanceResult>>(new Map());

    const student = authState.status === 'authenticated' ? authState.student : null;

    const selectedLecture = useMemo(
        () => lectures.find((l) => l.id === selectedLectureId) ?? null,
        [lectures, selectedLectureId],
    );

    const weekDays = useMemo(() => getWeekDays(weekOffset), [weekOffset]);

    /** The lecture that is currently in session right now. */
    const currentLecture = useMemo(() => {
        const now = new Date();
        const nowMins = now.getHours() * 60 + now.getMinutes();
        return (
            lectures.find((l) => {
                if (!isToday(l.lectureDate)) return false;
                const s = parseTimeToMinutes(l.startTime);
                const e = parseTimeToMinutes(l.endTime);
                return s !== null && e !== null && nowMins >= s && nowMins < e;
            }) ?? null
        );
    }, [lectures]);

    /** Next lecture that hasn't started yet (excludes the currently active one). */
    const nextLecture = useMemo(
        () => getNextLecture(lectures.filter((l) => l !== currentLecture)),
        [lectures, currentLecture],
    );

    /** Today's attendance summary for the stats strip. */
    const todayStats = useMemo(() => {
        const todayLectures = lectures.filter((l) => isToday(l.lectureDate));
        if (!todayLectures.length) return null;
        let present = 0, late = 0, absent = 0, earlyLeft = 0;
        for (const l of todayLectures) {
            const rec = attendanceMap.get(Number(l.id));
            if (!rec) continue;
            if (rec.status === 'PRESENT')      present++;
            else if (rec.status === 'LATE_PRESENT') late++;
            else if (rec.status === 'ABSENT')   absent++;
            else if (rec.status === 'EARLY_LEFT') earlyLeft++;
        }
        return {
            total: todayLectures.length,
            attended: present + late,
            present, late, absent, earlyLeft,
        };
    }, [lectures, attendanceMap]);

    const lecturesByDate = useMemo(() => {
        const map = new Map<string, LectureScheduleItem[]>();
        for (const lecture of lectures) {
            const existing = map.get(lecture.lectureDate) ?? [];
            map.set(lecture.lectureDate, [...existing, lecture]);
        }
        return map;
    }, [lectures]);

    useEffect(() => {
        let isActive = true;

        const loadSchedule = async () => {
            if (!student?.id) return;
            setScheduleStatus('loading');
            setScheduleError(null);

            const [scheduleResult, attendanceResult] = await Promise.allSettled([
                fetchStudentSchedule(student.id),
                fetchStudentAttendance(student.id),
            ]);

            if (!isActive) return;

            if (scheduleResult.status === 'fulfilled') {
                setLectures(scheduleResult.value);
                setScheduleStatus('ready');
            } else {
                setLectures([]);
                setScheduleStatus('error');
                setScheduleError(
                    scheduleResult.reason instanceof Error
                        ? scheduleResult.reason.message
                        : 'Unable to load the lecture schedule right now.',
                );
            }

            if (attendanceResult.status === 'fulfilled') {
                setAttendanceMap(new Map(attendanceResult.value.map((r) => [r.lectureId, r])));
            }
        };

        void loadSchedule();
        return () => {
            isActive = false;
        };
    }, [student?.id]);

    // Load any pending second-check that survived an app restart
    useEffect(() => {
        void getPendingSecondCheck().then(setPendingCheck);
    }, []);

    // Re-sync pending check state after each attendance action completes
    useEffect(() => {
        if (attendState.status === 'done') {
            void getPendingSecondCheck().then(setPendingCheck);
        }
    }, [attendState.status]);

    // Foreground fallback: when the app is active, fire the second check via setTimeout
    // so students don't have to wait for a background location update to trigger it.
    useEffect(() => {
        if (!pendingCheck || !student?.id) return;
        const delay = new Date(pendingCheck.checkAt).getTime() - Date.now();
        if (delay <= 0) return;
        const snapshot = pendingCheck;
        const timer = setTimeout(() => {
            void (async () => {
                try {
                    const perm = await Location.requestForegroundPermissionsAsync();
                    if (!perm.granted) return;
                    const loc = await Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced});
                    await markAttendance({
                        lectureId: snapshot.lectureId,
                        userId: snapshot.userId,
                        latitude: loc.coords.latitude,
                        longitude: loc.coords.longitude,
                    });
                } catch {
                    // Silently fail — the background task will retry on the next location update
                } finally {
                    await cancelSecondCheck();
                    setPendingCheck(null);
                }
            })();
        }, delay);
        return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingCheck?.checkAt]);

    // Fetch existing attendance record whenever the modal opens on a today lecture
    useEffect(() => {
        if (!selectedLecture || !isToday(selectedLecture.lectureDate) || !student?.id) {
            setAttendRecord(null);
            setAttendState({status: 'idle'});
            return;
        }
        let active = true;
        setAttendRecord('loading');
        fetchLectureAttendance(Number(selectedLecture.id), student.id)
            .then((r) => { if (active) setAttendRecord(r); })
            .catch(() => { if (active) setAttendRecord(null); });
        return () => { active = false; };
    }, [selectedLectureId, student?.id]);

    const refreshSchedule = async () => {
        if (!student?.id || isRefreshing) return;
        setIsRefreshing(true);

        const [scheduleResult, attendanceResult] = await Promise.allSettled([
            fetchStudentSchedule(student.id),
            fetchStudentAttendance(student.id),
        ]);

        if (scheduleResult.status === 'fulfilled') {
            setLectures(scheduleResult.value);
            setScheduleStatus('ready');
            setScheduleError(null);
        } else {
            setScheduleStatus(lectures.length ? 'ready' : 'error');
            setScheduleError(
                scheduleResult.reason instanceof Error
                    ? scheduleResult.reason.message
                    : 'Unable to refresh the schedule.',
            );
        }

        if (attendanceResult.status === 'fulfilled') {
            setAttendanceMap(new Map(attendanceResult.value.map((r) => [r.lectureId, r])));
        }

        setIsRefreshing(false);
    };

    const isBusy = attendState.status !== 'idle' &&
                   attendState.status !== 'done' &&
                   attendState.status !== 'error';

    /** First check — location + face capture + embedding */
    const handleFirstCheck = async (lecture: LectureScheduleItem) => {
        if (!student?.id || isBusy) return;

        try {
            // 1 ── GPS location ────────────────────────────────────────────────
            setAttendState({status: 'locating'});
            const locPerm = await Location.requestForegroundPermissionsAsync();
            if (!locPerm.granted) {
                setAttendState({status: 'error', message: 'Location permission is required to mark attendance.'});
                return;
            }
            const loc = await Promise.race([
                Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced}),
                new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Unable to get your location. Please ensure location services are enabled and try again.')), 15000),
                ),
            ]);

            // 2 ── Camera capture ──────────────────────────────────────────────
            setAttendState({status: 'capturing'});
            const camPerm = await ImagePicker.requestCameraPermissionsAsync();
            if (!camPerm.granted) {
                setAttendState({status: 'error', message: 'Camera permission is required to mark attendance.'});
                return;
            }
            const photo = await ImagePicker.launchCameraAsync({
                mediaTypes: ['images'],
                allowsEditing: false,
                quality: 0.85,
            });
            if (photo.canceled || !photo.assets[0]) {
                setAttendState({status: 'idle'});
                return;
            }

            // 3 ── Face embedding ──────────────────────────────────────────────
            setAttendState({status: 'processing'});
            const {embedding} = await runFacePipeline(photo.assets[0].uri);

            // 4 ── Submit ──────────────────────────────────────────────────────
            setAttendState({status: 'submitting'});
            const result = await markAttendance({
                lectureId: Number(lecture.id),
                userId: student.id,
                embedding,
                latitude: loc.coords.latitude,
                longitude: loc.coords.longitude,
            });

            setAttendRecord(result);
            setAttendState({status: 'done', result});
            // Immediately colour the timetable card for this lecture
            setAttendanceMap((prev) => new Map(prev).set(Number(lecture.id), result));

            // If first check passed, start background location tracking for the second check
            if (result.firstCheckPassed && lecture.secondCheckOffsetMinutes != null) {
                const checkAt = buildLectureDatetime(
                    lecture.lectureDate,
                    lecture.startTime,
                    lecture.secondCheckOffsetMinutes,
                );
                const lectureEndsAt = buildLectureDatetime(lecture.lectureDate, lecture.endTime);
                const check: PendingSecondCheck = {
                    lectureId: Number(lecture.id),
                    userId: student.id,
                    checkAt: checkAt.toISOString(),
                    lectureEndsAt: lectureEndsAt.toISOString(),
                };
                await scheduleSecondCheck(check);
                setPendingCheck(check);
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Something went wrong. Please try again.';
            setAttendState({status: 'error', message});
        }
    };

    if (authState.status === 'loggedOut') return <Redirect href="/"/>;

    if (authState.status === 'loading' || !student) {
        return (
            <AppShell title="Loading" subtitle="Signing you in to your student account.">
                <View style={styles.centered}>
                    <ActivityIndicator color={appTheme.colors.attendanceBlue} size="large"/>
                </View>
            </AppShell>
        );
    }

    const initials = getInitials(student.displayName);
    const greeting = getGreeting();

    return (
        <>
            <AppShell
                hideTextBlock
                headerContent={
                    <View style={styles.heroSection}>
                        {/* Greeting + logout row */}
                        <View style={styles.heroTopRow}>
                            <Text style={styles.heroGreeting}>{greeting}</Text>
                            <Pressable
                                onPress={logout}
                                style={({pressed}) => [styles.logoutBtn, pressed && styles.pressed]}
                            >
                                <MaterialCommunityIcons
                                    color={appTheme.colors.absentRed}
                                    name="logout"
                                    size={16}
                                />
                                <Text style={styles.logoutBtnText}>Logout</Text>
                            </Pressable>
                        </View>

                        {/* Avatar + name row — tappable → profile page */}
                        <Pressable
                            onPress={() => router.push('/profile')}
                            style={({pressed}) => [styles.profileRow, pressed && styles.pressed]}
                        >
                            <View style={styles.avatar}>
                                <Text style={styles.avatarText}>{initials}</Text>
                            </View>
                            <View style={styles.profileText}>
                                <Text style={styles.profileName}>{student.displayName}</Text>
                                <Text style={styles.profileEmail}>{student.email}</Text>
                            </View>
                            <MaterialCommunityIcons
                                color={appTheme.colors.mutedText}
                                name="chevron-right"
                                size={20}
                            />
                        </Pressable>

                        <Text style={styles.heroSubtitle}>
                            Track your attendance and stay on top of your weekly schedule.
                        </Text>
                    </View>
                }
                maxWidth={920}
                subtitle=""
                title=""
            >
                {/* ── NOW IN SESSION card ──────────────────────────────────── */}
                {scheduleStatus === 'ready' && currentLecture ? (
                    <Pressable
                        onPress={() => setSelectedLectureId(currentLecture.id)}
                        style={({pressed}) => [styles.currentCard, pressed && styles.pressed]}
                    >
                        {/* Live pulse indicator */}
                        <View style={styles.currentCardHeader}>
                            <View style={styles.livePill}>
                                <View style={styles.liveDot}/>
                                <Text style={styles.livePillText}>NOW IN SESSION</Text>
                            </View>
                            <View style={styles.upcomingArrow}>
                                <MaterialCommunityIcons color="rgba(255,255,255,0.9)" name="arrow-right" size={20}/>
                            </View>
                        </View>
                        <Text numberOfLines={1} style={styles.currentModule}>{currentLecture.moduleName}</Text>
                        <Text numberOfLines={1} style={styles.currentCourse}>{currentLecture.courseName}</Text>
                        <View style={styles.upcomingMetaRow}>
                            <View style={styles.upcomingMeta}>
                                <MaterialCommunityIcons color="rgba(255,255,255,0.8)" name="clock-outline" size={13}/>
                                <Text style={styles.upcomingMetaText}>
                                    {formatTimeRange(currentLecture.startTime, currentLecture.endTime)}
                                </Text>
                            </View>
                            <View style={styles.upcomingMeta}>
                                <MaterialCommunityIcons color="rgba(255,255,255,0.8)" name="map-marker-outline" size={13}/>
                                <Text style={styles.upcomingMetaText}>
                                    {currentLecture.classroomName ?? 'Room TBA'} · {currentLecture.teacherName}
                                </Text>
                            </View>
                        </View>
                    </Pressable>
                ) : null}

                {/* ── Next lecture / all-caught-up card ────────────────────── */}
                {scheduleStatus === 'ready' ? (
                    nextLecture ? (
                        <Pressable
                            onPress={() => setSelectedLectureId(nextLecture.id)}
                            style={({pressed}) => [styles.upcomingCard, pressed && styles.pressed]}
                        >
                            <View style={styles.upcomingLeft}>
                                <Text style={styles.upcomingEyebrow}>
                                    {currentLecture ? 'UP NEXT' : 'NEXT LECTURE'}
                                </Text>
                                <Text numberOfLines={1} style={styles.upcomingModule}>
                                    {nextLecture.moduleName}
                                </Text>
                                <Text numberOfLines={1} style={styles.upcomingCourse}>
                                    {nextLecture.courseName}
                                </Text>
                                <View style={styles.upcomingMetaRow}>
                                    <View style={styles.upcomingMeta}>
                                        <MaterialCommunityIcons color="rgba(255,255,255,0.8)" name="clock-outline" size={13}/>
                                        <Text style={styles.upcomingMetaText}>
                                            {formatTimeRange(nextLecture.startTime, nextLecture.endTime)}
                                        </Text>
                                    </View>
                                    <View style={styles.upcomingMeta}>
                                        <MaterialCommunityIcons color="rgba(255,255,255,0.8)" name="calendar-outline" size={13}/>
                                        <Text style={styles.upcomingMetaText}>
                                            {formatLectureDate(nextLecture.lectureDate)}
                                        </Text>
                                    </View>
                                </View>
                                <View style={styles.upcomingMeta}>
                                    <MaterialCommunityIcons color="rgba(255,255,255,0.8)" name="map-marker-outline" size={13}/>
                                    <Text style={styles.upcomingMetaText}>
                                        {nextLecture.classroomName ?? 'Room TBA'} · {nextLecture.teacherName}
                                    </Text>
                                </View>
                            </View>
                            <View style={styles.upcomingArrow}>
                                <MaterialCommunityIcons color="rgba(255,255,255,0.9)" name="arrow-right" size={20}/>
                            </View>
                        </Pressable>
                    ) : !currentLecture ? (
                        <View style={styles.noUpcomingCard}>
                            <MaterialCommunityIcons color={appTheme.colors.mutedText} name="calendar-check-outline" size={20}/>
                            <View style={{flex: 1}}>
                                <Text style={styles.noUpcomingTitle}>All caught up!</Text>
                                <Text style={styles.noUpcomingText}>No upcoming lectures scheduled for now.</Text>
                            </View>
                        </View>
                    ) : null
                ) : null}

                {/* ── Today's attendance stats strip ───────────────────────── */}
                {todayStats ? (
                    <View style={styles.statsStrip}>
                        <StatTile
                            color={appTheme.colors.attendanceBlueDark}
                            icon="calendar-today"
                            label="Today"
                            value={String(todayStats.total)}
                        />
                        <View style={styles.statsDivider}/>
                        <StatTile
                            color="#22A855"
                            icon="check-circle-outline"
                            label="Present"
                            value={String(todayStats.present + todayStats.late)}
                        />
                        <View style={styles.statsDivider}/>
                        <StatTile
                            color={appTheme.colors.absentRed}
                            icon="close-circle-outline"
                            label="Absent"
                            value={String(todayStats.absent + todayStats.earlyLeft)}
                        />
                        <View style={styles.statsDivider}/>
                        <StatTile
                            color={appTheme.colors.mutedText}
                            icon="clock-outline"
                            label="Pending"
                            value={String(todayStats.total - todayStats.present - todayStats.late - todayStats.absent - todayStats.earlyLeft)}
                        />
                    </View>
                ) : null}

                {/* Week navigation */}
                <View style={styles.weekNav}>
                    <Pressable
                        onPress={() => setWeekOffset((w) => w - 1)}
                        style={({pressed}) => [styles.navArrow, pressed && styles.pressed]}
                    >
                        <MaterialCommunityIcons color={appTheme.colors.text} name="chevron-left" size={20}/>
                    </Pressable>

                    <View style={styles.weekLabelGroup}>
                        <Text style={styles.weekNavEyebrow}>WEEKLY TIMETABLE</Text>
                        <Text style={styles.weekLabel}>{getWeekRange(weekDays)}</Text>
                    </View>

                    <Pressable
                        onPress={() => setWeekOffset((w) => w + 1)}
                        style={({pressed}) => [styles.navArrow, pressed && styles.pressed]}
                    >
                        <MaterialCommunityIcons color={appTheme.colors.text} name="chevron-right" size={20}/>
                    </Pressable>

                    <Pressable
                        onPress={() => {
                            void refreshSchedule();
                        }}
                        style={({pressed}) => [styles.refreshBtn, pressed && styles.pressed]}
                    >
                        {isRefreshing ? (
                            <ActivityIndicator color={appTheme.colors.surface} size="small"/>
                        ) : (
                            <MaterialCommunityIcons color={appTheme.colors.surface} name="refresh" size={15}/>
                        )}
                        <Text style={styles.refreshBtnText}>Refresh</Text>
                    </Pressable>
                </View>

                {/* Calendar grid */}
                {scheduleStatus === 'loading' ? (
                    <View style={styles.stateBox}>
                        <ActivityIndicator color={appTheme.colors.attendanceBlue} size="large"/>
                        <Text style={styles.stateTitle}>Loading your timetable</Text>
                        <Text style={styles.stateText}>Fetching lectures from your institution…</Text>
                    </View>
                ) : scheduleStatus === 'error' ? (
                    <View style={styles.stateBox}>
                        <MaterialCommunityIcons
                            color={appTheme.colors.absentRed}
                            name="calendar-remove-outline"
                            size={30}
                        />
                        <Text style={styles.stateTitle}>Timetable unavailable</Text>
                        <Text style={styles.stateText}>{scheduleError ?? 'Unable to load your timetable right now.'}</Text>
                    </View>
                ) : (
                    <View style={styles.calendarWrapper}>
                        {/* Fixed time column */}
                        <View style={styles.timeCol}>
                            <View style={{height: DAY_HEADER_HEIGHT}}/>
                            {HOURS.map((h) => (
                                <View key={h} style={styles.timeSlot}>
                                    <Text style={styles.timeLabel}>{formatHour(h)}</Text>
                                </View>
                            ))}
                        </View>

                        {/* Scrollable day columns */}
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.dayScroll}>
                            <View style={styles.dayColumnsRow}>
                                {weekDays.map((day) => {
                                    const dayLectures = lecturesByDate.get(day.dateStr) ?? [];
                                    return (
                                        <View key={day.dateStr} style={styles.dayColumn}>
                                            <View style={[styles.dayHeader, day.isToday && styles.dayHeaderToday]}>
                                                <Text style={[styles.dayName, day.isToday && styles.dayNameToday]}>
                                                    {day.dayName}
                                                </Text>
                                                <Text style={[styles.dayDate, day.isToday && styles.dayDateToday]}>
                                                    {day.dateLabel}
                                                </Text>
                                            </View>

                                            <View style={[styles.dayGrid, {height: GRID_HEIGHT}]}>
                                                {HOURS.map((h) => (
                                                    <View
                                                        key={h}
                                                        style={[
                                                            styles.gridLine,
                                                            {top: (h - START_HOUR) * HOUR_HEIGHT},
                                                        ]}
                                                    />
                                                ))}

                                                {dayLectures.map((lecture) => {
                                                    const top = getTimeTop(lecture.startTime);
                                                    const height = getTimeHeight(lecture.startTime, lecture.endTime);
                                                    const cardState = getLectureCardState(lecture, attendanceMap);
                                                    const color = getCardStyleByState(cardState, lecture.courseName);
                                                    const abbr = getCourseAbbr(lecture.courseName);
                                                    const statusIcon = getLectureStatusIcon(cardState);

                                                    return (
                                                        <Pressable
                                                            key={lecture.id}
                                                            onPress={() => setSelectedLectureId(lecture.id)}
                                                            style={({pressed}) => [
                                                                styles.lectureCard,
                                                                {top, height, backgroundColor: color.bg, borderColor: color.border},
                                                                cardState === 'active' && styles.lectureCardActive,
                                                                pressed && styles.pressed,
                                                            ]}
                                                        >
                                                            {/* Top row: course badge + status icon */}
                                                            <View style={styles.lectureCardTopRow}>
                                                                <View style={[styles.lectureBadge, {backgroundColor: color.badgeBg}]}>
                                                                    <Text style={styles.lectureBadgeText}>{abbr}</Text>
                                                                </View>
                                                                {statusIcon ? (
                                                                    <MaterialCommunityIcons
                                                                        color={color.badgeBg}
                                                                        name={statusIcon as never}
                                                                        size={13}
                                                                    />
                                                                ) : null}
                                                            </View>
                                                            <Text numberOfLines={1} style={[styles.lectureTime, {color: color.text}]}>
                                                                {formatTimeRange(lecture.startTime, lecture.endTime)}
                                                            </Text>
                                                            <Text numberOfLines={2} style={[styles.lectureName, {color: color.text}]}>
                                                                {lecture.moduleName}
                                                            </Text>
                                                            {height >= HOUR_HEIGHT ? (
                                                                <>
                                                                    <View style={styles.lectureMeta}>
                                                                        <MaterialCommunityIcons color={color.text} name="account-outline" size={11} style={{opacity: 0.6}}/>
                                                                        <Text numberOfLines={1} style={[styles.lectureMetaText, {color: color.text, opacity: 0.75}]}>
                                                                            {lecture.teacherName}
                                                                        </Text>
                                                                    </View>
                                                                    <View style={styles.lectureMeta}>
                                                                        <MaterialCommunityIcons color={color.text} name="map-marker-outline" size={11} style={{opacity: 0.6}}/>
                                                                        <Text numberOfLines={1} style={[styles.lectureMetaText, {color: color.text, opacity: 0.75}]}>
                                                                            {lecture.classroomName ?? 'TBA'}
                                                                        </Text>
                                                                    </View>
                                                                </>
                                                            ) : null}
                                                        </Pressable>
                                                    );
                                                })}
                                            </View>
                                        </View>
                                    );
                                })}
                            </View>
                        </ScrollView>
                    </View>
                )}
            </AppShell>

            {/* Lecture detail modal */}
            <Modal
                animationType="slide"
                onRequestClose={() => {
                    setSelectedLectureId(null);
                    setAttendState({status: 'idle'});
                    setAttendRecord(null);
                }}
                transparent
                visible={Boolean(selectedLecture)}
            >
                <View style={styles.modalScreen}>
                    <Pressable
                        onPress={() => {
                            setSelectedLectureId(null);
                            setAttendState({status: 'idle'});
                            setAttendRecord(null);
                        }}
                        style={StyleSheet.absoluteFill}
                    />

                    {selectedLecture ? (
                        <View style={styles.modalCard}>
                            <View style={styles.modalHandle}/>

                            <View style={styles.modalHeader}>
                                <View style={styles.modalHeaderCopy}>
                                    <Text style={styles.modalTitle}>{selectedLecture.moduleName}</Text>
                                    <Text style={styles.modalSubtitle}>{selectedLecture.courseName}</Text>
                                </View>
                                <Pressable
                                    onPress={() => setSelectedLectureId(null)}
                                    style={({pressed}) => [styles.modalClose, pressed && styles.pressed]}
                                >
                                    <MaterialCommunityIcons color={appTheme.colors.text} name="close" size={20}/>
                                </Pressable>
                            </View>

                            <ScrollView
                                contentContainerStyle={styles.modalContent}
                                showsVerticalScrollIndicator={false}
                            >
                                <View style={styles.detailCard}>
                                    <DetailRow
                                        icon="calendar-month-outline"
                                        label="Day"
                                        value={formatFullDay(selectedLecture.lectureDate)}
                                    />
                                    <DetailRow
                                        icon="clock-outline"
                                        label="Time"
                                        value={formatTimeRange(selectedLecture.startTime, selectedLecture.endTime)}
                                    />
                                    <DetailRow
                                        icon="map-marker-outline"
                                        label="Classroom"
                                        value={selectedLecture.classroomName ?? 'Room TBA'}
                                    />
                                    <DetailRow
                                        icon="account-tie-outline"
                                        label="Teacher"
                                        value={selectedLecture.teacherName}
                                    />
                                    <DetailRow
                                        icon="book-open-outline"
                                        label="Course"
                                        value={selectedLecture.courseName}
                                    />
                                    {selectedLecture.lateToleranceMinutes != null ? (
                                        <DetailRow
                                            icon="timer-sand"
                                            label="Late after"
                                            value={`${selectedLecture.lateToleranceMinutes} minutes`}
                                        />
                                    ) : null}
                                </View>

                                {/* ── Mark Attendance ─────────────────────────── */}
                                {isToday(selectedLecture.lectureDate) ? (
                                    <View style={styles.attendSection}>
                                        <Text style={styles.attendTitle}>Attendance</Text>

                                        {/* Loading record */}
                                        {attendRecord === 'loading' && attendState.status === 'idle' ? (
                                            <View style={styles.attendLoading}>
                                                <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                                                <Text style={styles.attendLoadingText}>Checking attendance…</Text>
                                            </View>
                                        ) : null}

                                        {/* Step progress (while first check is running) */}
                                        {isBusy ? (
                                            <View style={styles.attendSteps}>
                                                <AttendStep
                                                    active={attendState.status === 'locating'}
                                                    done={['capturing','processing','submitting'].includes(attendState.status)}
                                                    icon="map-marker-outline"
                                                    label="Getting location"
                                                />
                                                <View style={styles.attendConnector}/>
                                                <AttendStep
                                                    active={attendState.status === 'capturing'}
                                                    done={['processing','submitting'].includes(attendState.status)}
                                                    icon="camera-outline"
                                                    label="Capturing face"
                                                />
                                                <View style={styles.attendConnector}/>
                                                <AttendStep
                                                    active={attendState.status === 'processing'}
                                                    done={attendState.status === 'submitting'}
                                                    icon="brain"
                                                    label="Analysing face"
                                                />
                                                <View style={styles.attendConnector}/>
                                                <AttendStep
                                                    active={attendState.status === 'submitting'}
                                                    done={false}
                                                    icon="cloud-upload-outline"
                                                    label="Submitting"
                                                />
                                            </View>
                                        ) : null}

                                        {/* Result / current-record card */}
                                        {(() => {
                                            const display =
                                                attendState.status === 'done' ? attendState.result :
                                                typeof attendRecord === 'object' && attendRecord !== null ? attendRecord :
                                                null;
                                            if (!display) return null;
                                            return (
                                                <View style={[styles.attendResult, {backgroundColor: statusBackground(display.status)}]}>
                                                    <MaterialCommunityIcons
                                                        color={statusColor(display.status)}
                                                        name={
                                                            display.status === 'PRESENT'      ? 'check-circle-outline' :
                                                            display.status === 'LATE_PRESENT' ? 'clock-alert-outline'  :
                                                            display.status === 'ABSENT'       ? 'close-circle-outline' :
                                                            'exit-run'
                                                        }
                                                        size={32}
                                                    />
                                                    <View style={{flex: 1, gap: 3}}>
                                                        <Text style={[styles.attendResultStatus, {color: statusColor(display.status)}]}>
                                                            {statusLabel(display.status)}
                                                        </Text>
                                                        <Text style={styles.attendResultMeta}>
                                                            {display.secondVerifiedAt
                                                                ? 'Attendance fully verified'
                                                                : 'Attendance recorded'}
                                                        </Text>
                                                        {display.status === 'ABSENT' && (display.insideRadius === false || display.faceMatched === false) ? (
                                                            <View style={styles.absentReasons}>
                                                                {display.insideRadius === false ? (
                                                                    <View style={styles.absentReasonRow}>
                                                                        <MaterialCommunityIcons color={appTheme.colors.absentRed} name="map-marker-off-outline" size={13}/>
                                                                        <Text style={styles.absentReasonText}>
                                                                            {`Too far from classroom (${display.distanceMeters != null ? Math.round(display.distanceMeters) : '?'}m away, max ${display.allowedRadiusMeters != null ? Math.round(display.allowedRadiusMeters) : '?'}m)`}
                                                                        </Text>
                                                                    </View>
                                                                ) : null}
                                                                {display.faceMatched === false ? (
                                                                    <View style={styles.absentReasonRow}>
                                                                        <MaterialCommunityIcons color={appTheme.colors.absentRed} name="face-recognition" size={13}/>
                                                                        <Text style={styles.absentReasonText}>Face not recognized</Text>
                                                                    </View>
                                                                ) : null}
                                                            </View>
                                                        ) : null}
                                                    </View>
                                                </View>
                                            );
                                        })()}

                                        {/* Error card */}
                                        {attendState.status === 'error' ? (
                                            <View style={styles.attendError}>
                                                <MaterialCommunityIcons
                                                    color={appTheme.colors.absentRed}
                                                    name="alert-circle-outline"
                                                    size={20}
                                                />
                                                <Text style={styles.attendErrorText}>{attendState.message}</Text>
                                            </View>
                                        ) : null}

                                        {/* Mark Attendance button — only shown when window is open and no record yet */}
                                        {!isBusy && attendRecord !== 'loading' ? (() => {
                                            const rec = typeof attendRecord === 'object' ? attendRecord : null;

                                            // Already have any record → nothing for the student to do
                                            if (rec) return null;

                                            // Outside lecture window → show timing hint
                                            if (!isAttendanceWindowOpen(selectedLecture)) {
                                                return (
                                                    <View style={styles.attendWindowClosed}>
                                                        <MaterialCommunityIcons
                                                            color={appTheme.colors.mutedText}
                                                            name="clock-outline"
                                                            size={16}
                                                        />
                                                        <Text style={styles.attendWindowClosedText}>
                                                            Attendance marking opens at{' '}
                                                            {formatClockTime(selectedLecture.startTime)} and closes at{' '}
                                                            {formatClockTime(selectedLecture.endTime)}.
                                                        </Text>
                                                    </View>
                                                );
                                            }

                                            // Window open, no record → show first check button
                                            return (
                                                <Pressable
                                                    onPress={() => void handleFirstCheck(selectedLecture)}
                                                    style={({pressed}) => [styles.attendBtn, pressed && styles.pressed]}
                                                >
                                                    <MaterialCommunityIcons color="#fff" name="face-recognition" size={20}/>
                                                    <Text style={styles.attendBtnText}>Mark Attendance</Text>
                                                </Pressable>
                                            );
                                        })() : null}
                                    </View>
                                ) : null}
                            </ScrollView>
                        </View>
                    ) : null}
                </View>
            </Modal>
        </>
    );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function StatTile({icon, label, value, color}: {icon: string; label: string; value: string; color: string}) {
    return (
        <View style={statStyles.tile}>
            <MaterialCommunityIcons color={color} name={icon as never} size={18}/>
            <Text style={[statStyles.value, {color}]}>{value}</Text>
            <Text style={statStyles.label}>{label}</Text>
        </View>
    );
}

const statStyles = StyleSheet.create({
    tile: {
        flex: 1,
        alignItems: 'center',
        gap: 3,
    },
    value: {
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 20,
        lineHeight: 24,
    },
    label: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 10,
        letterSpacing: 0.6,
        textTransform: 'uppercase',
    },
});

function DetailRow({icon, label, value}: {icon: string; label: string; value: string}) {
    return (
        <View style={styles.detailRow}>
            <View style={styles.detailIcon}>
                <MaterialCommunityIcons color={appTheme.colors.attendanceBlueDark} name={icon as never} size={18}/>
            </View>
            <View style={styles.detailCopy}>
                <Text style={styles.detailLabel}>{label}</Text>
                <Text style={styles.detailValue}>{value}</Text>
            </View>
        </View>
    );
}

// ─── Sub-components (attendance) ─────────────────────────────────────────────

function AttendStep({icon, label, active, done}: {icon: string; label: string; active: boolean; done: boolean}) {
    const color = done
        ? '#4E8D17'
        : active
          ? appTheme.colors.attendanceBlue
          : appTheme.colors.border;
    return (
        <View style={attendStyles.step}>
            <View style={[attendStyles.stepIcon, {borderColor: color, backgroundColor: done || active ? (done ? '#EDF7E6' : appTheme.colors.lightBlue) : appTheme.colors.surfaceAlt}]}>
                {active ? (
                    <ActivityIndicator color={appTheme.colors.attendanceBlue} size="small"/>
                ) : (
                    <MaterialCommunityIcons
                        color={color}
                        name={done ? 'check' : (icon as never)}
                        size={16}
                    />
                )}
            </View>
            <Text style={[attendStyles.stepLabel, {color}]}>{label}</Text>
        </View>
    );
}

const attendStyles = StyleSheet.create({
    step: {
        flex: 1,
        alignItems: 'center',
        gap: 5,
    },
    stepIcon: {
        height: 36,
        width: 36,
        borderRadius: 18,
        borderWidth: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
    },
    stepLabel: {
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 10,
        textAlign: 'center',
    },
});

// ─── Data helpers ─────────────────────────────────────────────────────────────

function getInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'ST';
    return parts
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? '')
        .join('');
}

function getGreeting(): string {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning 👋';
    if (h < 17) return 'Good afternoon 👋';
    return 'Good evening 👋';
}

function getNextLecture(lectures: LectureScheduleItem[]): LectureScheduleItem | null {
    const now = Date.now();
    return (
        lectures.find((lecture) => {
            const d = parseLocalDate(lecture.lectureDate);
            if (!d) return false;
            const match = lecture.startTime.match(/^(\d{1,2}):(\d{2})/);
            if (!match) return false;
            d.setHours(Number(match[1]), Number(match[2]), 0, 0);
            return d.getTime() >= now;
        }) ?? null
    );
}

function getWeekDays(offset: number): WeekDay[] {
    const now = new Date();
    const dayOfWeek = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((dayOfWeek + 6) % 7) + offset * 7);
    monday.setHours(0, 0, 0, 0);

    const todayStr = offset === 0 ? formatDateStr(now) : '';

    return Array.from({length: 7}, (_, i) => {
        const date = new Date(monday);
        date.setDate(monday.getDate() + i);
        const dateStr = formatDateStr(date);
        return {
            dateStr,
            dayName: WEEKDAY_LABELS[date.getDay()],
            dateLabel: `${date.getDate()} ${MONTH_LABELS[date.getMonth()]}`,
            isToday: dateStr === todayStr,
        };
    });
}

function isToday(dateStr: string): boolean {
    return dateStr === formatDateStr(new Date());
}

// ─── Lecture card state helpers ───────────────────────────────────────────────

/**
 * Determines the display state of a lecture card based on attendance records
 * and whether the lecture is currently active, upcoming, or past.
 */
function getLectureCardState(
    lecture: LectureScheduleItem,
    attendanceMap: Map<number, AttendanceResult>,
): LectureCardState {
    const record = attendanceMap.get(Number(lecture.id));
    if (record) {
        switch (record.status) {
            case 'PRESENT':      return 'present';
            case 'LATE_PRESENT': return 'late';
            case 'ABSENT':       return 'absent';
            case 'EARLY_LEFT':   return 'early_left';
        }
    }

    const today = isToday(lecture.lectureDate);
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const startMins = parseTimeToMinutes(lecture.startTime);
    const endMins = parseTimeToMinutes(lecture.endTime);

    if (today && startMins !== null && endMins !== null) {
        if (nowMins >= startMins && nowMins < endMins) return 'active';
        if (nowMins >= endMins) return 'past_unmarked';
        return 'upcoming_today';
    }

    const d = parseLocalDate(lecture.lectureDate);
    if (d) {
        const lectureDayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        if (lectureDayStart < todayStart) return 'past_unmarked';
    }

    return 'upcoming_future';
}

/** Returns the color palette for a lecture card based on its state. */
function getCardStyleByState(state: LectureCardState, courseName: string): CardColor {
    switch (state) {
        case 'active':
            return {bg: '#DBEAFE', border: '#3B82F6', text: '#1D4ED8', badgeBg: '#3B82F6'};
        case 'present':
            return {bg: '#DCFCE7', border: '#4ADE80', text: '#166534', badgeBg: '#16A34A'};
        case 'late':
            return {bg: '#FEF9C3', border: '#FDE047', text: '#854D0E', badgeBg: '#CA8A04'};
        case 'absent':
            return {bg: '#FEE2E2', border: '#FCA5A5', text: '#991B1B', badgeBg: '#DC2626'};
        case 'early_left':
            return {bg: '#FFEDD5', border: '#FDBA74', text: '#9A3412', badgeBg: '#EA580C'};
        case 'past_unmarked':
            return {bg: '#F3F4F6', border: '#E5E7EB', text: '#9CA3AF', badgeBg: '#D1D5DB'};
        case 'upcoming_today':
        case 'upcoming_future':
            return getCardColor(courseName);
    }
}

/** Returns a small status icon name for a lecture card, or null if none. */
function getLectureStatusIcon(state: LectureCardState): string | null {
    switch (state) {
        case 'present':      return 'check-circle';
        case 'late':         return 'clock-alert';
        case 'absent':       return 'close-circle';
        case 'early_left':   return 'exit-run';
        default:             return null;
    }
}

/** Returns true only if today's date matches and the current clock time is within the lecture's time window. */
function isAttendanceWindowOpen(lecture: LectureScheduleItem): boolean {
    if (!isToday(lecture.lectureDate)) return false;
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const startMins = parseTimeToMinutes(lecture.startTime);
    const endMins = parseTimeToMinutes(lecture.endTime);
    if (startMins === null || endMins === null) return false;
    return nowMins >= startMins && nowMins < endMins;
}

/**
 * Build a JS Date from a lecture date string (YYYY-MM-DD), a time string (HH:MM or HH:MM:SS),
 * and an optional offset in minutes added on top of the time.
 */
function buildLectureDatetime(dateStr: string, timeStr: string, offsetMinutes = 0): Date {
    const [y, mo, d] = dateStr.split('-').map(Number);
    if (!y || !mo || !d) return new Date();
    const baseMins = parseTimeToMinutes(timeStr);
    if (baseMins === null) return new Date();
    const total = baseMins + offsetMinutes;
    return new Date(y, mo - 1, d, Math.floor(total / 60), total % 60, 0, 0);
}

function formatDateStr(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getWeekRange(weekDays: WeekDay[]): string {
    const first = parseLocalDate(weekDays[0]?.dateStr ?? '');
    const last = parseLocalDate(weekDays[6]?.dateStr ?? '');
    if (!first || !last) return '';
    if (first.getMonth() === last.getMonth()) {
        return `${first.getDate()} – ${last.getDate()} ${MONTH_LABELS[last.getMonth()]}`;
    }
    return `${first.getDate()} ${MONTH_LABELS[first.getMonth()]} – ${last.getDate()} ${MONTH_LABELS[last.getMonth()]}`;
}

function getTimeTop(time: string): number {
    const match = time.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return 0;
    return (Number(match[1]) + Number(match[2]) / 60 - START_HOUR) * HOUR_HEIGHT;
}

function getTimeHeight(startTime: string, endTime: string): number {
    return Math.max(getTimeTop(endTime) - getTimeTop(startTime), HOUR_HEIGHT * 0.6);
}

function getCourseAbbr(courseName: string): string {
    const words = courseName.split(/\s+/).filter((w) => w.length > 2);
    if (!words.length) return courseName.slice(0, 2).toUpperCase();
    return words
        .map((w) => w[0]?.toUpperCase() ?? '')
        .join('')
        .slice(0, 2);
}

function getCardColor(courseName: string): CardColor {
    let hash = 0;
    for (let i = 0; i < courseName.length; i++) {
        hash = (hash * 31 + courseName.charCodeAt(i)) % CARD_PALETTE.length;
    }
    return CARD_PALETTE[Math.abs(hash)] ?? CARD_PALETTE[0];
}

// ─── Formatting ───────────────────────────────────────────────────────────────

function formatHour(h: number): string {
    if (h === 12) return '12 PM';
    if (h > 12) return `${h - 12} PM`;
    return `${h} AM`;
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

function formatTimeRange(start: string, end: string): string {
    return `${formatClockTime(start)} – ${formatClockTime(end)}`;
}

function parseLocalDate(dateValue: string): Date | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return null;
    const [y, mo, d] = dateValue.split('-').map(Number);
    if ([y, mo, d].some((v) => Number.isNaN(v))) return null;
    return new Date(y, mo - 1, d, 12, 0, 0, 0);
}

function formatLectureDate(dateValue: string): string {
    const d = parseLocalDate(dateValue);
    if (!d) return dateValue;
    const today = new Date();
    const isToday =
        d.getFullYear() === today.getFullYear() &&
        d.getMonth() === today.getMonth() &&
        d.getDate() === today.getDate();
    if (isToday) return 'Today';
    return `${WEEKDAY_LABELS[d.getDay()]}, ${d.getDate()} ${MONTH_LABELS[d.getMonth()]}`;
}

function formatFullDay(dateValue: string): string {
    const d = parseLocalDate(dateValue);
    if (!d) return dateValue;
    return `${WEEKDAY_LABELS[d.getDay()]}, ${d.getDate()} ${MONTH_LABELS[d.getMonth()]} ${d.getFullYear()}`;
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
    centered: {
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 180,
    },
    pressed: {
        opacity: 0.88,
        transform: [{scale: 0.98}],
    },

    // ── Hero ──────────────────────────────────────────────────────────────────
    heroSection: {
        gap: 10,
    },
    heroTopRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    heroGreeting: {
        color: appTheme.colors.attendanceBlueDark,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 14,
        letterSpacing: 0.2,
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
    profileRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
    },
    avatar: {
        height: 58,
        width: 58,
        borderRadius: 29,
        backgroundColor: appTheme.colors.attendanceBlue,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: appTheme.colors.attendanceBlue,
        shadowOffset: {width: 0, height: 6},
        shadowOpacity: 0.28,
        shadowRadius: 10,
        elevation: 5,
    },
    avatarText: {
        color: '#fff',
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 20,
    },
    profileText: {
        flex: 1,
        gap: 3,
    },
    profileName: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 26,
        lineHeight: 30,
    },
    profileEmail: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },
    heroSubtitle: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 14,
        lineHeight: 21,
        marginTop: 2,
    },

    // ── Upcoming lecture banner ───────────────────────────────────────────────
    upcomingCard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: 22,
        backgroundColor: appTheme.colors.attendanceBlue,
        padding: 18,
        shadowColor: appTheme.colors.attendanceBlue,
        shadowOffset: {width: 0, height: 8},
        shadowOpacity: 0.28,
        shadowRadius: 14,
        elevation: 6,
    },
    upcomingLeft: {
        flex: 1,
        gap: 5,
    },
    upcomingEyebrow: {
        color: 'rgba(255,255,255,0.65)',
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
        letterSpacing: 1.4,
        textTransform: 'uppercase',
    },
    upcomingModule: {
        color: '#fff',
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 19,
        lineHeight: 24,
    },
    upcomingCourse: {
        color: 'rgba(255,255,255,0.75)',
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },
    upcomingMetaRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
        marginTop: 2,
    },
    upcomingMeta: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    upcomingMetaText: {
        color: 'rgba(255,255,255,0.88)',
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 12,
    },
    upcomingArrow: {
        height: 36,
        width: 36,
        borderRadius: 18,
        backgroundColor: 'rgba(255,255,255,0.18)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    noUpcomingCard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: 18,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
    noUpcomingTitle: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 14,
    },
    noUpcomingText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 13,
        marginTop: 1,
    },

    // ── Week navigation ───────────────────────────────────────────────────────
    weekNav: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    navArrow: {
        height: 36,
        width: 36,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
    },
    weekLabelGroup: {
        flex: 1,
        alignItems: 'center',
        gap: 1,
    },
    weekNavEyebrow: {
        color: appTheme.colors.attendanceBlueDark,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 9,
        letterSpacing: 1.2,
        textTransform: 'uppercase',
    },
    weekLabel: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 14,
    },
    refreshBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.attendanceBlue,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    refreshBtnText: {
        color: appTheme.colors.surface,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 13,
    },

    // ── State cards ───────────────────────────────────────────────────────────
    stateBox: {
        alignItems: 'center',
        gap: 10,
        borderRadius: appTheme.radius.lg,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        paddingHorizontal: 20,
        paddingVertical: 28,
    },
    stateTitle: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 20,
    },
    stateText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 14,
        lineHeight: 21,
        textAlign: 'center',
    },

    // ── Calendar ──────────────────────────────────────────────────────────────
    calendarWrapper: {
        flexDirection: 'row',
        height: DAY_HEADER_HEIGHT + GRID_HEIGHT,
        borderRadius: 18,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: appTheme.colors.border,
        overflow: 'hidden',
    },
    timeCol: {
        width: TIME_COL_WIDTH,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: appTheme.colors.border,
    },
    timeSlot: {
        height: HOUR_HEIGHT,
        justifyContent: 'flex-start',
        paddingTop: 5,
        paddingRight: 6,
        paddingLeft: 2,
    },
    timeLabel: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
        textAlign: 'right',
    },
    dayScroll: {
        flex: 1,
    },
    dayColumnsRow: {
        flexDirection: 'row',
    },
    dayColumn: {
        width: DAY_COL_WIDTH,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: appTheme.colors.border,
    },
    dayHeader: {
        height: DAY_HEADER_HEIGHT,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: appTheme.colors.border,
        backgroundColor: appTheme.colors.surfaceAlt,
    },
    dayHeaderToday: {
        backgroundColor: appTheme.colors.lightBlue,
    },
    dayName: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 11,
        letterSpacing: 0.8,
        textTransform: 'uppercase',
    },
    dayNameToday: {
        color: appTheme.colors.attendanceBlueDark,
    },
    dayDate: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 15,
    },
    dayDateToday: {
        color: appTheme.colors.attendanceBlueDark,
    },
    dayGrid: {
        position: 'relative',
    },
    gridLine: {
        position: 'absolute',
        left: 0,
        right: 0,
        height: StyleSheet.hairlineWidth,
        backgroundColor: appTheme.colors.border,
    },
    lectureCard: {
        position: 'absolute',
        left: 4,
        right: 4,
        borderRadius: 12,
        borderWidth: 1.5,
        padding: 7,
        gap: 2,
        overflow: 'hidden',
    },
    lectureBadge: {
        alignSelf: 'flex-start',
        borderRadius: appTheme.radius.pill,
        paddingHorizontal: 7,
        paddingVertical: 3,
        marginBottom: 1,
    },
    lectureBadgeText: {
        color: '#fff',
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
    },
    lectureTime: {
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
    },
    lectureName: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 13,
        lineHeight: 17,
    },
    lectureMeta: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
    },
    lectureMetaText: {
        flex: 1,
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyRegular,
        fontSize: 11,
    },

    // ── Modal ─────────────────────────────────────────────────────────────────
    modalScreen: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'flex-end',
        backgroundColor: 'rgba(19, 38, 61, 0.24)',
        paddingHorizontal: 14,
        paddingBottom: 18,
    },
    modalCard: {
        width: '100%',
        maxWidth: 520,
        maxHeight: '88%',
        borderRadius: 30,
        backgroundColor: appTheme.colors.surface,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        paddingHorizontal: 18,
        paddingTop: 12,
        paddingBottom: 18,
    },
    modalHandle: {
        alignSelf: 'center',
        height: 5,
        width: 58,
        borderRadius: appTheme.radius.pill,
        backgroundColor: '#D8E2F3',
        marginBottom: 16,
    },
    modalHeader: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
    },
    modalHeaderCopy: {
        flex: 1,
        gap: 4,
    },
    modalTitle: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 26,
        lineHeight: 31,
    },
    modalSubtitle: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 15,
        lineHeight: 20,
    },
    modalClose: {
        height: 36,
        width: 36,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: appTheme.radius.pill,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
    },
    modalContent: {
        gap: 16,
        paddingTop: 18,
    },
    detailCard: {
        gap: 14,
        borderRadius: 24,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        padding: 16,
    },
    detailRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
    },
    detailIcon: {
        height: 36,
        width: 36,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 12,
        backgroundColor: appTheme.colors.lightBlue,
    },
    detailCopy: {
        flex: 1,
        gap: 2,
    },
    detailLabel: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 11,
        letterSpacing: 1.1,
        textTransform: 'uppercase',
    },
    detailValue: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.bodySemiBold,
        fontSize: 15,
        lineHeight: 21,
    },

    // ── Attendance section ────────────────────────────────────────────────────
    attendSection: {
        gap: 12,
        borderRadius: 24,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        padding: 16,
    },
    attendTitle: {
        color: appTheme.colors.text,
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 17,
    },
    attendSteps: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 0,
    },
    attendConnector: {
        flex: 0,
        width: 12,
        height: 1.5,
        backgroundColor: appTheme.colors.border,
        marginTop: 17, // vertically centres with the icon
    },
    attendResult: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: 18,
        padding: 14,
    },
    attendLoading: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    attendLoadingText: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
    },
    attendResultStatus: {
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 20,
    },
    attendResultMeta: {
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 12,
    },
    absentReasons: {
        marginTop: 6,
        gap: 4,
    },
    absentReasonRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    absentReasonText: {
        color: appTheme.colors.absentRed,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 12,
        flex: 1,
    },
    attendError: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        borderRadius: 14,
        backgroundColor: '#FEF0F0',
        borderColor: '#F5C5C5',
        borderWidth: 1,
        padding: 12,
    },
    attendErrorText: {
        flex: 1,
        color: appTheme.colors.absentRed,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
        lineHeight: 19,
    },
    attendBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        borderRadius: 16,
        backgroundColor: appTheme.colors.attendanceBlue,
        paddingVertical: 14,
        shadowColor: appTheme.colors.attendanceBlue,
        shadowOffset: {width: 0, height: 4},
        shadowOpacity: 0.28,
        shadowRadius: 8,
        elevation: 4,
    },
    attendBtnText: {
        color: '#fff',
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 15,
    },
    attendWindowClosed: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 7,
        borderRadius: 12,
        backgroundColor: appTheme.colors.surfaceAlt,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        padding: 12,
    },
    attendWindowClosedText: {
        flex: 1,
        color: appTheme.colors.mutedText,
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
        lineHeight: 19,
    },

    // ── NOW IN SESSION card ───────────────────────────────────────────────────
    currentCard: {
        borderRadius: 22,
        backgroundColor: '#16A34A',
        padding: 18,
        gap: 6,
        shadowColor: '#16A34A',
        shadowOffset: {width: 0, height: 8},
        shadowOpacity: 0.32,
        shadowRadius: 14,
        elevation: 6,
    },
    currentCardHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    livePill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: 'rgba(255,255,255,0.22)',
        borderRadius: appTheme.radius.pill,
        paddingHorizontal: 10,
        paddingVertical: 5,
    },
    liveDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: '#A7F3D0',
    },
    livePillText: {
        color: '#fff',
        fontFamily: appTheme.fonts.bodyBold,
        fontSize: 10,
        letterSpacing: 1.2,
    },
    currentModule: {
        color: '#fff',
        fontFamily: appTheme.fonts.displayBold,
        fontSize: 20,
        lineHeight: 25,
    },
    currentCourse: {
        color: 'rgba(255,255,255,0.75)',
        fontFamily: appTheme.fonts.bodyMedium,
        fontSize: 13,
        marginBottom: 4,
    },

    // ── Today's stats strip ───────────────────────────────────────────────────
    statsStrip: {
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 18,
        backgroundColor: appTheme.colors.surface,
        borderColor: appTheme.colors.border,
        borderWidth: 1,
        paddingVertical: 14,
        paddingHorizontal: 12,
    },
    statsDivider: {
        width: StyleSheet.hairlineWidth,
        alignSelf: 'stretch',
        backgroundColor: appTheme.colors.border,
        marginHorizontal: 4,
    },

    // ── Lecture card active outline ───────────────────────────────────────────
    lectureCardActive: {
        borderWidth: 2,
        shadowColor: '#3B82F6',
        shadowOffset: {width: 0, height: 3},
        shadowOpacity: 0.22,
        shadowRadius: 6,
        elevation: 4,
    },
    lectureCardTopRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 1,
    },
});
