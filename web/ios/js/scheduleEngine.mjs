// 浙江省高中教师上课日历与提醒核心计算引擎（与安卓原生 ScheduleEngine.kt 保持完全一致的数据结构与算法）

export const WEEKDAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const WEEKDAY_SHORT = ['', '一', '二', '三', '四', '五', '六', '日'];
export const COURSE_COLORS = [
  '#1d6fe8', '#0d9488', '#d97706', '#7c3aed',
  '#db2777', '#0284c7', '#059669', '#dc2626'
];
export const COURSE_TYPES = ['正课', '走班课', '晚自修', '早自修', '实验课', '辅导/答疑', '监考', '教研/会议'];

export function defaultZhejiangBells() {
  return [
    {
      id: 'zj-summer',
      name: '浙江高中常规夏令时',
      periods: [
        { index: 1, name: '早自修', group: 'morning_study', start: '07:20', end: '07:50' },
        { index: 2, name: '第1节', group: 'morning', start: '08:00', end: '08:40' },
        { index: 3, name: '第2节', group: 'morning', start: '08:50', end: '09:30' },
        { index: 4, name: '第3节', group: 'morning', start: '09:55', end: '10:35' },
        { index: 5, name: '第4节', group: 'morning', start: '10:45', end: '11:25' },
        { index: 6, name: '第5节', group: 'afternoon', start: '13:30', end: '14:10' },
        { index: 7, name: '第6节', group: 'afternoon', start: '14:20', end: '15:00' },
        { index: 8, name: '第7节', group: 'afternoon', start: '15:15', end: '15:55' },
        { index: 9, name: '第8节', group: 'afternoon', start: '16:05', end: '16:45' },
        { index: 10, name: '晚1节', group: 'evening', start: '18:30', end: '19:20' },
        { index: 11, name: '晚2节', group: 'evening', start: '19:30', end: '20:20' },
        { index: 12, name: '晚3节', group: 'evening', start: '20:30', end: '21:20' }
      ]
    },
    {
      id: 'zj-winter',
      name: '浙江高中常规冬令时',
      periods: [
        { index: 1, name: '早自修', group: 'morning_study', start: '07:25', end: '07:55' },
        { index: 2, name: '第1节', group: 'morning', start: '08:05', end: '08:45' },
        { index: 3, name: '第2节', group: 'morning', start: '08:55', end: '09:35' },
        { index: 4, name: '第3节', group: 'morning', start: '10:00', end: '10:40' },
        { index: 5, name: '第4节', group: 'morning', start: '10:50', end: '11:30' },
        { index: 6, name: '第5节', group: 'afternoon', start: '13:15', end: '13:55' },
        { index: 7, name: '第6节', group: 'afternoon', start: '14:05', end: '14:45' },
        { index: 8, name: '第7节', group: 'afternoon', start: '15:00', end: '15:40' },
        { index: 9, name: '第8节', group: 'afternoon', start: '15:50', end: '16:30' },
        { index: 10, name: '晚1节', group: 'evening', start: '18:20', end: '19:10' },
        { index: 11, name: '晚2节', group: 'evening', start: '19:20', end: '20:10' },
        { index: 12, name: '晚3节', group: 'evening', start: '20:20', end: '21:10' }
      ]
    }
  ];
}

export function formatDateYmd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateYmd(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str.trim())) return null;
  const [y, m, d] = str.trim().split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

export function getMondayOf(date) {
  const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const jsDay = dt.getDay(); // 0=Sun..6=Sat
  const diff = jsDay === 0 ? -6 : 1 - jsDay;
  dt.setDate(dt.getDate() + diff);
  return dt;
}

export function addDays(date, n) {
  const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  dt.setDate(dt.getDate() + n);
  return dt;
}

export function isoDayOfWeek(date) {
  const d = date.getDay();
  return d === 0 ? 7 : d;
}

export function defaultZhejiangSchedule(today = new Date()) {
  const bells = defaultZhejiangBells();
  return {
    version: 1,
    updatedAt: Date.now(),
    term: {
      name: `${today.getFullYear()}学年学期`,
      startMonday: formatDateYmd(getMondayOf(today)),
      totalWeeks: 22,
      showWeekendMode: 'auto'
    },
    activeBellId: bells[0].id,
    bellSchedules: bells,
    courses: [],
    dayOverrides: [],
    sessionOverrides: [],
    reminder: {
      enabled: true,
      leadMinutes: 10,
      secondReminderEnabled: false,
      secondLeadMinutes: 5,
      includeMorningStudy: true,
      includeEveningStudy: true,
      vibrate: true,
      sound: true,
      silentMode: false,
      showLastProgress: true
    }
  };
}

export function normalizeSchedule(raw) {
  const base = defaultZhejiangSchedule();
  if (!raw || typeof raw !== 'object') return base;
  const termRaw = raw.term && typeof raw.term === 'object' ? raw.term : {};
  const term = {
    name: String(termRaw.name || base.term.name).trim() || base.term.name,
    startMonday: parseDateYmd(termRaw.startMonday) ? termRaw.startMonday.trim() : base.term.startMonday,
    totalWeeks: Math.max(1, Math.min(36, Number(termRaw.totalWeeks) || 22)),
    showWeekendMode: ['auto', 'always5', 'always6', 'always7'].includes(termRaw.showWeekendMode)
      ? termRaw.showWeekendMode : 'auto'
  };
  const bells = Array.isArray(raw.bellSchedules) && raw.bellSchedules.length
    ? raw.bellSchedules.map((b, i) => ({
      id: String(b?.id || `bell-${i + 1}`).trim(),
      name: String(b?.name || `作息方案 ${i + 1}`).trim(),
      periods: (Array.isArray(b?.periods) ? b.periods : [])
        .filter((p) => p && /^\d{2}:\d{2}$/.test(String(p.start || '')) && /^\d{2}:\d{2}$/.test(String(p.end || '')))
        .map((p, j) => ({
          index: Number(p.index) || (j + 1),
          name: String(p.name || `第${j + 1}节`).trim(),
          group: ['morning_study', 'morning', 'afternoon', 'evening'].includes(p.group) ? p.group : 'morning',
          start: String(p.start),
          end: String(p.end)
        }))
        .sort((a, b2) => a.index - b2.index)
    })).filter((b) => b.periods.length > 0)
    : base.bellSchedules;
  const finalBells = bells.length ? bells : base.bellSchedules;
  const activeBellId = finalBells.some((b) => b.id === raw.activeBellId) ? raw.activeBellId : finalBells[0].id;
  const remRaw = raw.reminder && typeof raw.reminder === 'object' ? raw.reminder : {};
  const reminder = {
    enabled: remRaw.enabled !== false,
    leadMinutes: Math.max(1, Math.min(60, Number(remRaw.leadMinutes) || 10)),
    secondReminderEnabled: Boolean(remRaw.secondReminderEnabled),
    secondLeadMinutes: Math.max(1, Math.min(30, Number(remRaw.secondLeadMinutes) || 5)),
    includeMorningStudy: remRaw.includeMorningStudy !== false,
    includeEveningStudy: remRaw.includeEveningStudy !== false,
    vibrate: remRaw.vibrate !== false,
    sound: remRaw.sound !== false,
    silentMode: Boolean(remRaw.silentMode),
    showLastProgress: remRaw.showLastProgress !== false
  };
  return {
    version: 1,
    updatedAt: Number(raw.updatedAt) || Date.now(),
    term,
    activeBellId,
    bellSchedules: finalBells,
    courses: Array.isArray(raw.courses) ? raw.courses : [],
    dayOverrides: Array.isArray(raw.dayOverrides) ? raw.dayOverrides : [],
    sessionOverrides: Array.isArray(raw.sessionOverrides) ? raw.sessionOverrides : [],
    reminder
  };
}

export function activeBellOf(schedule) {
  return schedule.bellSchedules.find((b) => b.id === schedule.activeBellId) || schedule.bellSchedules[0];
}

export function weekNumberFor(term, date) {
  const start = parseDateYmd(term?.startMonday);
  if (!start) return 1;
  const startMon = getMondayOf(start);
  const targetMon = getMondayOf(date);
  const diffDays = Math.round((targetMon - startMon) / 86400000);
  return Math.floor(diffDays / 7) + 1;
}

export function normalizeClassName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\s()（）【】\[\]\-－_·•]/g, '')
    .replace(/班$/, '');
}

export function lookupClassProgress(progressMap, classId, className) {
  if (!progressMap || typeof progressMap !== 'object') return null;
  if (classId && progressMap.byClassId && progressMap.byClassId[classId]) {
    return progressMap.byClassId[classId];
  }
  if (className && progressMap.byClassName && progressMap.byClassName[className]) {
    return progressMap.byClassName[className];
  }
  if (className) {
    const norm = normalizeClassName(className);
    if (norm && progressMap.byNormalizedName && progressMap.byNormalizedName[norm]) {
      return progressMap.byNormalizedName[norm];
    }
  }
  return null;
}

export function formatProgressSummary(prog) {
  if (!prog) return '';
  const name = prog.title || prog.fileName || '课件';
  const page = Number(prog.page) || 1;
  const total = Number(prog.pageCount) || 0;
  const rem = typeof prog.remaining === 'number' ? prog.remaining : (total > 0 ? Math.max(0, total - page) : null);
  if (total > 0 && rem === 0) return `《${name}》已讲完（共 ${total} 页）`;
  if (total > 0 && rem !== null) return `《${name}》第 ${page}/${total} 页，还剩 ${rem} 页`;
  return `《${name}》第 ${page} 页`;
}

export function resolveDay(schedule, date) {
  const dateStr = formatDateYmd(date);
  const dow = isoDayOfWeek(date);
  const weekNumber = weekNumberFor(schedule.term, date);
  const bell = activeBellOf(schedule);
  const periodMap = new Map(bell.periods.map((p) => [p.index, p]));

  const dayOverride = (schedule.dayOverrides || []).find((d) => d.date === dateStr) || null;
  const isHoliday = dayOverride?.type === 'holiday';
  const workdayAs = dayOverride?.type === 'workday_as' && dayOverride.asDayOfWeek >= 1 && dayOverride.asDayOfWeek <= 7
    ? Number(dayOverride.asDayOfWeek) : 0;

  const daySess = (schedule.sessionOverrides || []).filter((s) => s.date === dateStr);
  const cancelByCourseId = new Set(daySess.filter((s) => s.action === 'cancel' && s.targetCourseId).map((s) => s.targetCourseId));
  const cancelByPeriod = new Set(daySess.filter((s) => s.action === 'cancel' && !s.targetCourseId).map((s) => Number(s.startPeriod)));
  const modifyByCourseId = new Map(daySess.filter((s) => s.action === 'modify' && s.targetCourseId).map((s) => [s.targetCourseId, s]));

  const sessions = [];
  if (!isHoliday) {
    const effectiveDow = workdayAs || dow;
    const hasStart = Boolean(parseDateYmd(schedule.term?.startMonday));
    const inTerm = !hasStart || (weekNumber >= 1 && weekNumber <= (schedule.term?.totalWeeks || 22));
    if (inTerm) {
      for (const c of schedule.courses || []) {
        if (Number(c.dayOfWeek) !== effectiveDow) continue;
        if (hasStart && (weekNumber < Number(c.startWeek || 1) || weekNumber > Number(c.endWeek || 22))) continue;
        if (c.weekType === 'odd' && weekNumber % 2 === 0) continue;
        if (c.weekType === 'even' && weekNumber % 2 !== 0) continue;
        if (cancelByCourseId.has(c.id) || cancelByPeriod.has(Number(c.startPeriod))) continue;

        const mod = modifyByCourseId.get(c.id);
        const startPeriod = Number(mod?.startPeriod || c.startPeriod) || 1;
        const span = Number(mod?.span || c.span) || 1;
        const slotStart = periodMap.get(startPeriod) || bell.periods[0];
        const slotEnd = periodMap.get(startPeriod + span - 1) || slotStart;
        if (!slotStart) continue;
        const badge = mod ? '调' : (c.weekType === 'odd' ? '单' : (c.weekType === 'even' ? '双' : ''));
        sessions.push({
          uid: `${dateStr}:${c.id}`,
          courseId: c.id,
          overrideId: mod?.id || '',
          isTempAdd: false,
          dateStr,
          classId: mod?.classId || c.classId || '',
          className: mod?.className || c.className || '',
          subject: mod?.subject || c.subject || '',
          type: mod?.type || c.type || '正课',
          location: mod?.location || c.location || '',
          startPeriod,
          span,
          periodLabel: slotStart.name,
          group: slotStart.group,
          start: slotStart.start,
          end: slotEnd.end,
          color: mod?.color || c.color || '#1d6fe8',
          note: mod?.note || c.note || '',
          badge,
          sourceHint: mod?.sourceHint || '',
          remindEnabled: mod ? mod.remindEnabled !== false : c.remindEnabled !== false
        });
      }
    }
  }

  for (const add of daySess.filter((s) => s.action === 'add')) {
    const startPeriod = Number(add.startPeriod) || 1;
    const span = Number(add.span) || 1;
    const slotStart = periodMap.get(startPeriod) || bell.periods[0];
    const slotEnd = periodMap.get(startPeriod + span - 1) || slotStart;
    if (!slotStart) continue;
    const badge = (add.sourceHint || String(add.type || '').includes('调')) ? '调' : '加';
    sessions.push({
      uid: `${dateStr}:add:${add.id}`,
      courseId: '',
      overrideId: add.id,
      isTempAdd: true,
      dateStr,
      classId: add.classId || '',
      className: add.className || '',
      subject: add.subject || '',
      type: add.type || '加课',
      location: add.location || '',
      startPeriod,
      span,
      periodLabel: slotStart.name,
      group: slotStart.group,
      start: slotStart.start,
      end: slotEnd.end,
      color: add.color || '#0ea5e9',
      note: add.note || '',
      badge,
      sourceHint: add.sourceHint || '',
      remindEnabled: add.remindEnabled !== false
    });
  }

  sessions.sort((a, b) => a.startPeriod - b.startPeriod || a.start.localeCompare(b.start));
  return {
    date,
    dateStr,
    dayOfWeek: dow,
    weekNumber,
    isHoliday,
    holidayNote: isHoliday ? (dayOverride?.note || '放假') : '',
    workdayAsDayOfWeek: workdayAs,
    workdayNote: workdayAs ? (dayOverride?.note || '') : '',
    sessions
  };
}

export function resolveWeek(schedule, weekOffset = 0, today = new Date()) {
  const monday = addDays(getMondayOf(today), weekOffset * 7);
  const days = Array.from({ length: 7 }, (_, i) => resolveDay(schedule, addDays(monday, i)));
  const weekNumber = weekNumberFor(schedule.term, monday);
  const hasSun = days[6].sessions.length > 0 || days[6].workdayAsDayOfWeek > 0;
  const hasSat = days[5].sessions.length > 0 || days[5].workdayAsDayOfWeek > 0;
  const mode = schedule.term?.showWeekendMode || 'auto';
  const visibleDayCount = mode === 'always5' ? 5
    : (mode === 'always6' ? 6 : (mode === 'always7' ? 7 : (hasSun ? 7 : (hasSat ? 6 : 5))));
  return {
    weekStartMonday: monday,
    weekNumber,
    visibleDayCount,
    bellSchedule: activeBellOf(schedule),
    days
  };
}

export function findTodayStatus(schedule, now = new Date()) {
  const day = resolveDay(schedule, now);
  const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const current = day.sessions.find((s) => nowHm >= s.start && nowHm <= s.end) || null;
  const next = day.sessions.find((s) => nowHm < s.start) || null;
  return { day, current, next };
}
