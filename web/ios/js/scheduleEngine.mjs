// 浙江省高中教师上课日历与提醒核心计算引擎（与服务端 scheduleStore.js 及安卓原生 ScheduleEngine.kt 完全同步）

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
    },
    {
      id: 'zj-weekend',
      name: '周末/周六补课作息',
      periods: [
        { index: 1, name: '早自修', group: 'morning_study', start: '07:30', end: '08:00' },
        { index: 2, name: '第1节', group: 'morning', start: '08:10', end: '08:55' },
        { index: 3, name: '第2节', group: 'morning', start: '09:05', end: '09:50' },
        { index: 4, name: '第3节', group: 'morning', start: '10:10', end: '10:55' },
        { index: 5, name: '第4节', group: 'morning', start: '11:05', end: '11:50' },
        { index: 6, name: '第5节', group: 'afternoon', start: '13:30', end: '14:15' },
        { index: 7, name: '第6节', group: 'afternoon', start: '14:25', end: '15:10' },
        { index: 8, name: '第7节', group: 'afternoon', start: '15:25', end: '16:10' },
        { index: 9, name: '第8节', group: 'afternoon', start: '16:20', end: '17:05' },
        { index: 10, name: '晚1节', group: 'evening', start: '18:30', end: '19:20' },
        { index: 11, name: '晚2节', group: 'evening', start: '19:30', end: '20:20' },
        { index: 12, name: '晚3节', group: 'evening', start: '20:30', end: '21:20' }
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
  const jsDay = dt.getDay();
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
    weekdayBellMap: {},
    gradeBellRules: [],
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
        .filter((p) => p && /^\d{1,2}:\d{2}$/.test(String(p.start || '')) && /^\d{1,2}:\d{2}$/.test(String(p.end || '')))
        .map((p, j) => {
          const padHm = (t) => String(t).replace(/^(\d):/, '0$1:');
          return {
            index: Number(p.index) || (j + 1),
            name: String(p.name || `第${j + 1}节`).trim(),
            group: ['morning_study', 'morning', 'afternoon', 'evening'].includes(p.group) ? p.group : 'morning',
            start: padHm(p.start),
            end: padHm(p.end)
          };
        })
        .sort((a, b2) => a.index - b2.index)
    })).filter((b) => b.periods.length > 0)
    : base.bellSchedules;
  const finalBells = bells.length ? bells : base.bellSchedules;
  const validBellIds = new Set(finalBells.map((b) => b.id));
  const activeBellId = validBellIds.has(raw.activeBellId) ? raw.activeBellId : finalBells[0].id;

  const weekdayBellMap = {};
  if (raw.weekdayBellMap && typeof raw.weekdayBellMap === 'object' && !Array.isArray(raw.weekdayBellMap)) {
    for (let d = 1; d <= 7; d += 1) {
      const bid = String(raw.weekdayBellMap[String(d)] || '').trim();
      if (bid && validBellIds.has(bid)) weekdayBellMap[String(d)] = bid;
    }
  }

  const gradeBellRules = [];
  const seenKw = new Set();
  if (Array.isArray(raw.gradeBellRules)) {
    for (const r of raw.gradeBellRules) {
      if (!r || typeof r !== 'object') continue;
      const keyword = String(r.keyword || '').trim().slice(0, 24);
      const bellId = String(r.bellId || '').trim();
      if (keyword && bellId && validBellIds.has(bellId) && !seenKw.has(keyword)) {
        seenKw.add(keyword);
        gradeBellRules.push({ keyword, bellId });
      }
    }
  }

  const autoColorByClass = new Map();
  let autoColorCursor = 0;
  const courses = (Array.isArray(raw.courses) ? raw.courses : [])
    .filter((c) => c && typeof c === 'object' && (String(c.className || '').trim() || String(c.subject || '').trim()))
    .map((c, idx) => {
      const sw = Math.max(1, Math.min(36, Number(c.startWeek) || 1));
      const ew = Math.max(sw, Math.min(36, Number(c.endWeek) || term.totalWeeks));
      const cBell = String(c.bellId || '').trim();
      const classId = String(c.classId || '').trim();
      const className = String(c.className || '').trim();
      const subject = String(c.subject || '').trim();
      const colorKey = classId || normalizeClassName(className) || subject || `idx-${idx}`;
      let color = String(c.color || '').trim();
      if (color) {
        if (!autoColorByClass.has(colorKey)) autoColorByClass.set(colorKey, color);
      } else {
        if (!autoColorByClass.has(colorKey)) {
          autoColorByClass.set(colorKey, COURSE_COLORS[autoColorCursor % COURSE_COLORS.length]);
          autoColorCursor += 1;
        }
        color = autoColorByClass.get(colorKey);
      }
      return {
        id: String(c.id || `c-${idx + 1}`).trim(),
        classId,
        className,
        subject,
        type: String(c.type || '正课').trim() || '正课',
        location: String(c.location || '').trim(),
        dayOfWeek: Math.max(1, Math.min(7, Number(c.dayOfWeek) || 1)),
        startPeriod: Math.max(1, Math.min(30, Number(c.startPeriod) || 1)),
        span: Math.max(1, Math.min(6, Number(c.span) || 1)),
        weekType: ['all', 'odd', 'even'].includes(c.weekType) ? c.weekType : 'all',
        startWeek: sw,
        endWeek: ew,
        bellId: validBellIds.has(cBell) ? cBell : '',
        color,
        note: String(c.note || '').trim(),
        remindEnabled: c.remindEnabled !== false
      };
    });

  const dayOverrides = (Array.isArray(raw.dayOverrides) ? raw.dayOverrides : [])
    .filter((d) => d && typeof d === 'object' && parseDateYmd(d.date))
    .map((d) => {
      const type = d.type === 'workday_as' ? 'workday_as' : 'holiday';
      const dBell = String(d.bellId || '').trim();
      return {
        date: String(d.date).trim(),
        type,
        asDayOfWeek: type === 'workday_as' ? Math.max(1, Math.min(7, Number(d.asDayOfWeek) || 1)) : 0,
        bellId: validBellIds.has(dBell) ? dBell : '',
        note: String(d.note || '').trim()
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const sessionOverrides = (Array.isArray(raw.sessionOverrides) ? raw.sessionOverrides : [])
    .filter((s) => s && typeof s === 'object' && parseDateYmd(s.date))
    .map((s, idx) => {
      const action = ['add', 'cancel', 'modify'].includes(s.action) ? s.action : 'add';
      const sBell = String(s.bellId || '').trim();
      return {
        id: String(s.id || `so-${idx + 1}`).trim(),
        date: String(s.date).trim(),
        action,
        targetCourseId: String(s.targetCourseId || '').trim(),
        classId: String(s.classId || '').trim(),
        className: String(s.className || '').trim(),
        subject: String(s.subject || '').trim(),
        type: String(s.type || (action === 'add' ? '加课' : '调课')).trim(),
        location: String(s.location || '').trim(),
        startPeriod: Math.max(1, Math.min(30, Number(s.startPeriod) || 1)),
        span: Math.max(1, Math.min(6, Number(s.span) || 1)),
        bellId: validBellIds.has(sBell) ? sBell : '',
        color: String(s.color || '#0ea5e9').trim(),
        note: String(s.note || '').trim(),
        sourceHint: String(s.sourceHint || '').trim(),
        remindEnabled: s.remindEnabled !== false
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod);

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
    weekdayBellMap,
    gradeBellRules,
    bellSchedules: finalBells,
    courses,
    dayOverrides,
    sessionOverrides,
    reminder
  };
}

export function activeBellOf(schedule) {
  return schedule.bellSchedules.find((b) => b.id === schedule.activeBellId) || schedule.bellSchedules[0];
}

export function bellById(schedule, id) {
  if (!id) return null;
  return (schedule.bellSchedules || []).find((b) => b.id === id) || null;
}

/** 与安卓原生 ScheduleEngine.resolveBellForSession 完全一致的 7 级优先级作息解析 */
export function resolveBellForSession(schedule, effectiveDow, className, subject, { courseBellId = '', dayBellId = '', overrideBellId = '' } = {}) {
  const b1 = bellById(schedule, overrideBellId);
  if (b1) return b1;
  const b2 = bellById(schedule, dayBellId);
  if (b2) return b2;
  const b3 = bellById(schedule, courseBellId);
  if (b3) return b3;
  if (effectiveDow === 6 || effectiveDow === 7) {
    const bw = bellById(schedule, schedule.weekdayBellMap?.[String(effectiveDow)]);
    if (bw) return bw;
  }
  const target = `${className || ''} ${subject || ''}`;
  for (const rule of schedule.gradeBellRules || []) {
    if (rule?.keyword && target.includes(rule.keyword)) {
      const bg = bellById(schedule, rule.bellId);
      if (bg) return bg;
    }
  }
  const bd = bellById(schedule, schedule.weekdayBellMap?.[String(effectiveDow)]);
  if (bd) return bd;
  return activeBellOf(schedule);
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
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/高1/g, '高一').replace(/高2/g, '高二').replace(/高3/g, '高三')
    .toLowerCase()
    .replace(/[\s()（）【】\[\]\-－_·•]/g, '')
    .replace(/班$/, '');
}

/** 浙江高中班级结构化签名：高二(4)班 ↔ 高二2804、高二通1 ↔ 高二通选1、德语班 ↔ 高二德语班 */
export function parseZhejiangClassSignature(rawName) {
  const norm = normalizeClassName(rawName);
  if (!norm) return { norm: '', grade: '', track: '', num: null, cohort: '' };
  let rest = norm;
  let grade = '';
  const gm = rest.match(/^(高一|高二|高三|初一|初二|初三)/);
  if (gm) {
    grade = gm[1];
    rest = rest.slice(grade.length);
  } else if (/^[一二三]\d/.test(rest)) {
    grade = `高${rest[0]}`;
    rest = rest.slice(1);
  }
  rest = rest.replace(/(?:选考|学考)$/, '').replace(/班$/, '');
  if (/^\d+(?:通学|信学|物学|化学|生学|政学|史学|地学)$/.test(rest)) {
    rest = rest.replace(/(?:通学|信学|物学|化学|生学|政学|史学|地学)$/, '');
  }
  let track = '';
  if (/通用技术选考|通用选考|通技选考|通选|通技|技选|技术选考|技术|通用|^通(?=\d)/.test(rest)) {
    track = '通选';
    rest = rest.replace(/通用技术选考|通用选考|通技选考|通选|通技|技选|技术选考|技术|通用|^通(?=\d)/, '');
  } else if (/信息选考|信选|信息技术|^信(?=\d)/.test(rest)) {
    track = '信选';
    rest = rest.replace(/信息选考|信选|信息技术|^信(?=\d)/, '');
  } else {
    const nonNum = rest.replace(/\d+/g, '');
    if (nonNum) track = nonNum;
  }
  let num = null;
  let cohort = '';
  const nm = rest.match(/(\d+)/);
  if (nm) {
    const digits = nm[1];
    if (!track && digits.length === 4 && /^2\d/.test(digits)) {
      cohort = digits.slice(0, 2);
      num = Number(digits.slice(2));
    } else if (!track && digits.length === 3 && /^[123]/.test(digits)) {
      if (!grade) grade = digits[0] === '1' ? '高一' : (digits[0] === '2' ? '高二' : '高三');
      num = Number(digits.slice(1));
    } else {
      num = Number(digits);
    }
  }
  return { norm, grade, track, num, cohort };
}

export function matchClassCandidate(queryName, candidates) {
  const qNorm = normalizeClassName(queryName);
  if (!qNorm || !Array.isArray(candidates) || !candidates.length) return null;
  const exact = candidates.find((c) => normalizeClassName(c.name) === qNorm);
  if (exact) return exact;
  const qSig = parseZhejiangClassSignature(queryName);
  const scored = [];
  for (const c of candidates) {
    const cSig = parseZhejiangClassSignature(c.name);
    if (qSig.grade && cSig.grade && qSig.grade !== cSig.grade) continue;
    if (qSig.track !== cSig.track) continue;
    if (qSig.num !== null && cSig.num !== null && qSig.num !== cSig.num) continue;
    if ((qSig.num === null) !== (cSig.num === null)) continue;
    if (!qSig.track && qSig.num === null) continue;
    const score = (qSig.grade && qSig.grade === cSig.grade ? 10 : 0)
      + (qSig.cohort && qSig.cohort === cSig.cohort ? 5 : 0)
      + (qSig.track ? 3 : 0)
      + (qSig.num !== null ? 3 : 0);
    scored.push({ candidate: c, score });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 1 || scored[0].score > scored[1].score) return scored[0].candidate;
  return null;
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
    const candidates = Object.entries(progressMap.byClassName || {}).map(([name, val]) => ({ id: val.classId || name, name, val }));
    const hit = matchClassCandidate(className, candidates);
    if (hit) return hit.val;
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

  const dayOverride = (schedule.dayOverrides || []).find((d) => d.date === dateStr) || null;
  const isHoliday = dayOverride?.type === 'holiday';
  const workdayAs = dayOverride?.type === 'workday_as' && dayOverride.asDayOfWeek >= 1 && dayOverride.asDayOfWeek <= 7
    ? Number(dayOverride.asDayOfWeek) : 0;
  const dayBellId = dayOverride?.bellId || '';
  const effectiveDow = workdayAs || dow;

  const daySess = (schedule.sessionOverrides || []).filter((s) => s.date === dateStr);
  const cancelByCourseId = new Set(daySess.filter((s) => s.action === 'cancel' && s.targetCourseId).map((s) => s.targetCourseId));
  const cancelByPeriod = new Set(daySess.filter((s) => s.action === 'cancel' && !s.targetCourseId).map((s) => Number(s.startPeriod)));
  const modifyByCourseId = new Map(daySess.filter((s) => s.action === 'modify' && s.targetCourseId).map((s) => [s.targetCourseId, s]));

  const sessions = [];
  if (!isHoliday) {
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
        const finalClassName = mod?.className || c.className || '';
        const finalSubject = mod?.subject || c.subject || '';
        const bell = resolveBellForSession(schedule, effectiveDow, finalClassName, finalSubject, {
          courseBellId: c.bellId || '',
          dayBellId,
          overrideBellId: mod?.bellId || ''
        });
        const periodMap = new Map(bell.periods.map((p) => [p.index, p]));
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
          className: finalClassName,
          subject: finalSubject,
          type: mod?.type || c.type || '正课',
          location: mod?.location || c.location || '',
          startPeriod,
          span,
          periodLabel: slotStart.name,
          bellName: bell.name,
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
    const bell = resolveBellForSession(schedule, effectiveDow, add.className || '', add.subject || '', {
      dayBellId,
      overrideBellId: add.bellId || ''
    });
    const periodMap = new Map(bell.periods.map((p) => [p.index, p]));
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
      bellName: bell.name,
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

/**
 * 生成可一键复制给任意 AI（DeepSeek / 豆包 / Kimi / 通义千问 / ChatGPT / Gemini）的标准化提示词。
 * 自动带上当前教师在 MyClass（及从晨计导入）里的真实班级清单，确保 AI 输出的班级名和 classId 精准对齐。
 */
export function buildAiImportPrompt({ classesList = [], currentSchedule = null, today = new Date() } = {}) {
  const classLines = Array.isArray(classesList) && classesList.length
    ? classesList.map((c) => `  - className: "${c.name}"  |  classId: "${c.id}"`).join('\n')
    : '  （当前账号尚未导入班级，请直接按课表上的班级名称填写 className，classId 留空 ""）';

  const todayStr = formatDateYmd(today);
  const thisMonday = formatDateYmd(getMondayOf(today));
  const curTermObj = currentSchedule?.term;
  const curWeek = curTermObj ? weekNumberFor(curTermObj, today) : 0;
  const curTotalWeeks = curTermObj?.totalWeeks || 22;
  const curValid = Boolean(curTermObj?.startMonday) && curWeek >= 1 && curWeek <= curTotalWeeks;
  const suggestedStartMonday = curValid ? curTermObj.startMonday : thisMonday;
  const curTerm = (curValid && curTermObj?.name) ? curTermObj.name : `${today.getFullYear()}学年学期`;

  return [
    '你是一个专门帮助浙江省高中教师整理课表、作息表和校历的助手。',
    '接下来我会把我的【课表】【作息时间表】【学校校历（含放假/调休/考试周）】以图片、PDF、表格或文字发给你。',
    '请你仔细核对后，严格输出一个 **纯 JSON** 代码块（用 ```json 和 ``` 包裹，不要包含注释、尾逗号或多余解释），以便我直接导入 MyClass 上课提醒系统。',
    '',
    '### 一、我当前在 MyClass / 晨计平台中的精确班级列表（极其重要！）',
    classLines,
    '⚠️ 班级名称与教室对齐规则：',
    '1. 课表上的班级简称或带学科后缀（例如「高二(4)班」「高二2806通学」「高二通用1班(选考)」「高三通选1班(选考)」「德语班」）必须优先映射为上面列表里**完全一致的 className 和 classId**（如 `高二2804`、`高二2806`、`高二通选1`、`高三通选1`、`高二德语班`），这样课前提醒才能精准读取该班上节课的课件页码和剩余页数！',
    '2. 课表里方括号/括号中的教室号（如 `【2701】`、`【2803】`）请填入 `location` 字段；若同一格有合班（如 `高二2801通学 / 高二2802通学`），请不要漏掉，按合班名保留一条课程（无对应 classId 则留空 `""`）。',
    '3. 请仔细区分课表中的「高二」与「高三」（尤其走班选考班），不要混淆年级！',
    '',
    '### 二、学期起始周规则（极其重要！避免导入后看不到课）',
    `1. 当前日期是 **${todayStr}**。`,
    `2. 只有当用户明确提供了**本学期校历或开学日期**时，才按校历填写 \`term.startMonday\`。如果用户只发了课表和作息表、**没有发校历**，**严禁**根据作息表图片角落里的历史印发日期（如“2025年4月”）倒推旧学期！请直接填 \`"startMonday": "${suggestedStartMonday}"\`，确保今天落在第 \`1 ~ totalWeeks\` 周内！`,
    '',
    '### 三、错峰吃饭与周末作息规则（极其重要！）',
    '1. 浙江高中高一/高二/高三经常**错峰吃饭**（如第4节、时段2、第5节时间不同），请分别在 `bellSchedules` 中建立对应作息表（例如 `bell-g2`、`bell-g3`），并在 `gradeBellRules` 中配置 `[{"keyword":"高二","bellId":"bell-g2"},{"keyword":"高三","bellId":"bell-g3"}]`（也可以在单门课上单独指定 `bellId`）。',
    '2. 如果**周六或周日**的上课时间表与周一至周五不同，请单独建一套周末作息表（例如 `bell-weekend`），并在 `weekdayBellMap` 中配置 `{"6":"bell-weekend","7":"bell-weekend"}`。',
    '3. 所有作息表的 `index` 节次编号应保持一致（例如 1=时段1/早自修, 2=第1节, ...），并且课程的 `startPeriod` 必须精准对应作息表中对应节次的 `index`。',
    '',
    '### 四、校历放假与调休补班规则',
    '- 放假/考试停课的每一天都在 `dayOverrides` 中写一条 `{"date":"YYYY-MM-DD","type":"holiday","note":"事由"}`（连续多天请逐日展开）。',
    '- 调休补班（例如周日按周四课表上课）写 `{"date":"YYYY-MM-DD","type":"workday_as","asDayOfWeek":4,"note":"补周四课"}`（若当天使用特殊作息表，可附加 `"bellId":"..."`）。',
    '',
    '### 五、严格 JSON 格式模板',
    '```json',
    '{',
    '  "version": 1,',
    '  "term": {',
    `    "name": "${curTerm}",`,
    `    "startMonday": "${suggestedStartMonday}",`,
    '    "totalWeeks": 22,',
    '    "showWeekendMode": "auto"',
    '  },',
    '  "activeBellId": "bell-g3",',
    '  "weekdayBellMap": {',
    '    "6": "bell-weekend",',
    '    "7": "bell-weekend"',
    '  },',
    '  "gradeBellRules": [',
    '    { "keyword": "高二", "bellId": "bell-g2" },',
    '    { "keyword": "高三", "bellId": "bell-g3" }',
    '  ],',
    '  "bellSchedules": [',
    '    {',
    '      "id": "bell-g2",',
    '      "name": "高二错峰作息",',
    '      "periods": [',
    '        { "index": 1, "name": "早自修", "group": "morning_study", "start": "07:20", "end": "07:50" },',
    '        { "index": 2, "name": "第1节", "group": "morning", "start": "08:00", "end": "08:40" }',
    '      ]',
    '    },',
    '    {',
    '      "id": "bell-g3",',
    '      "name": "高三错峰作息",',
    '      "periods": [',
    '        { "index": 1, "name": "早自修", "group": "morning_study", "start": "07:20", "end": "07:50" },',
    '        { "index": 2, "name": "第1节", "group": "morning", "start": "08:00", "end": "08:40" }',
    '      ]',
    '    },',
    '    {',
    '      "id": "bell-weekend",',
    '      "name": "周末作息",',
    '      "periods": [',
    '        { "index": 2, "name": "第1节", "group": "morning", "start": "08:10", "end": "08:55" }',
    '      ]',
    '    }',
    '  ],',
    '  "courses": [',
    '    {',
    '      "classId": "",',
    '      "className": "高二2804",',
    '      "subject": "通用技术",',
    '      "type": "正课",',
    '      "location": "1号楼302",',
    '      "dayOfWeek": 1,',
    '      "startPeriod": 2,',
    '      "span": 1,',
    '      "weekType": "all",',
    '      "startWeek": 1,',
    '      "endWeek": 20,',
    '      "bellId": "",',
    '      "note": "",',
    '      "remindEnabled": true',
    '    }',
    '  ],',
    '  "dayOverrides": [',
    '    { "date": "2026-05-01", "type": "holiday", "note": "劳动节放假" },',
    '    { "date": "2026-05-09", "type": "workday_as", "asDayOfWeek": 5, "note": "补周五课" }',
    '  ],',
    '  "sessionOverrides": []',
    '}',
    '```',
    '',
    '字段说明：`dayOfWeek` 为 1(周一)~7(周日)；`weekType` 为 `"all"`(每周) / `"odd"`(单周) / `"even"`(双周)；`group` 为 `"morning_study"`(早自修) / `"morning"`(上午) / `"afternoon"`(下午) / `"evening"`(晚自修)；连堂课请将 `span` 设为 2 或 3。',
    '请现在等待我发送课表、作息表和校历，收到后直接输出上述标准 JSON。'
  ].join('\n');
}

/** 容错解析 AI 回复中的 JSON（自动提取 ```json 代码块、移除 // 注释和尾逗号） */
export function parseAiImportedText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请先粘贴 AI 生成的课表配置文本');

  let candidate = text;
  const fenced = text.match(/```(?:json|jsonc|javascript)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    candidate = fenced[1].trim();
  } else {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidate = text.slice(firstBrace, lastBrace + 1);
    }
  }

  let parsed = null;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    // 容错清理：移除行内 // 注释（避开 http://）与多余尾逗号
    const cleaned = candidate
      .replace(/(^|[^:\\])\/\/[^\n\r]*/g, '$1')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/,\s*([}\]])/g, '$1');
    try {
      parsed = JSON.parse(cleaned);
    } catch (err) {
      throw new Error(`JSON 解析失败：${err.message}。请确认完整复制了 AI 输出的大括号内容。`);
    }
  }

  const payload = parsed?.schedule && typeof parsed.schedule === 'object' ? parsed.schedule : parsed;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('识别到的 JSON 不是有效的课表对象');
  }
  const hasAnySection = Boolean(
    payload.term || payload.bellSchedules || payload.courses || payload.dayOverrides || payload.sessionOverrides
  );
  if (!hasAnySection) {
    throw new Error('JSON 中未包含 term、bellSchedules、courses 或 dayOverrides 字段');
  }
  return payload;
}

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIcsLocalStamp(dateStr, hmStr) {
  const d = String(dateStr || '').replace(/-/g, '');
  const [h = '08', m = '00'] = String(hmStr || '08:00').split(':');
  return `${d}T${pad2(Number(h) || 0)}${pad2(Number(m) || 0)}00`;
}

function toIcsUtcStamp(date = new Date()) {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

/**
 * 将教师课表（含错峰作息、周末独立作息、单双周、放假跳过、调休补班与临时加/调课）
 * 展开生成标准 RFC 5545 .ics 文件，供 iPhone/iPad 系统「日历」与 macOS/Outlook 一键导入并自动开启课前提醒。
 */
export function buildTermIcsCalendar(schedule, { scope = 'term', today = new Date() } = {}) {
  const norm = normalizeSchedule(schedule);
  const rem = norm.reminder;
  const thisMonday = getMondayOf(today);
  const termStart = parseDateYmd(norm.term?.startMonday) || thisMonday;
  const totalWeeks = Math.max(1, Math.min(36, Number(norm.term?.totalWeeks) || 22));
  const termEnd = addDays(getMondayOf(termStart), totalWeeks * 7 - 1);

  let rangeStart;
  let rangeEnd;
  if (scope === '4weeks') {
    rangeStart = thisMonday;
    rangeEnd = addDays(thisMonday, 27);
  } else {
    rangeStart = getMondayOf(termStart);
    rangeEnd = termEnd;
    // 若当前日期已超过学期范围，也避免导出空范围：优先以本学期区间为准，若全部在过去则保留从本周起 4 周的临时课
    if (rangeEnd < thisMonday && (norm.sessionOverrides || []).some((s) => parseDateYmd(s.date) >= thisMonday)) {
      rangeEnd = addDays(thisMonday, 27);
    }
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MyClass//Teacher Timetable//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`MyClass 课表（${norm.term.name}）`)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE'
  ];

  const dtstamp = toIcsUtcStamp(today);
  let eventCount = 0;
  let holidayCount = 0;

  const totalDays = Math.min(260, Math.max(1, Math.round((rangeEnd - rangeStart) / 86400000) + 1));
  for (let i = 0; i < totalDays; i += 1) {
    const dt = addDays(rangeStart, i);
    const day = resolveDay(norm, dt);
    if (day.isHoliday && !day.sessions.length) holidayCount += 1;

    for (const s of day.sessions) {
      const prefix = s.badge === '加' ? '[加课] ' : (s.badge === '调' ? '[调课] ' : '');
      const titleCore = s.className || s.subject || s.type || '课程';
      const subjPart = s.subject && s.subject !== titleCore ? ` · ${s.subject}` : '';
      const periodPart = s.span > 1 ? `${s.periodLabel}等${s.span}节` : s.periodLabel;
      const summary = `${prefix}${titleCore}${subjPart}（${periodPart}）`;

      const descParts = [
        day.weekNumber > 0 ? `第 ${day.weekNumber} 周` : '',
        s.bellName ? `作息：${s.bellName}` : '',
        s.type ? `类型：${s.type}` : '',
        s.sourceHint ? `说明：${s.sourceHint}` : '',
        s.note ? `备注：${s.note}` : ''
      ].filter(Boolean);

      const safeKey = String(s.courseId || s.overrideId || `p${s.startPeriod}`).replace(/[^a-zA-Z0-9_-]/g, '');
      const uid = `myclass-${day.dateStr}-${safeKey}-${s.startPeriod}@myclass.local`;

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${uid}`);
      lines.push(`DTSTAMP:${dtstamp}`);
      lines.push(`DTSTART;TZID=Asia/Shanghai:${toIcsLocalStamp(day.dateStr, s.start)}`);
      lines.push(`DTEND;TZID=Asia/Shanghai:${toIcsLocalStamp(day.dateStr, s.end)}`);
      lines.push(`SUMMARY:${escapeIcsText(summary)}`);
      if (s.location) lines.push(`LOCATION:${escapeIcsText(s.location)}`);
      if (descParts.length) lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);

      const allowGroup = (s.group !== 'morning_study' || rem.includeMorningStudy)
        && (s.group !== 'evening' || rem.includeEveningStudy);
      if (rem.enabled && s.remindEnabled && allowGroup) {
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`TRIGGER:-PT${Math.max(1, Number(rem.leadMinutes) || 10)}M`);
        lines.push(`DESCRIPTION:${escapeIcsText(`${rem.leadMinutes}分钟后上课：${titleCore}${s.location ? ` @ ${s.location}` : ''}`)}`);
        lines.push('END:VALARM');

        if (rem.secondReminderEnabled && rem.secondLeadMinutes > 0 && rem.secondLeadMinutes !== rem.leadMinutes) {
          lines.push('BEGIN:VALARM');
          lines.push('ACTION:DISPLAY');
          lines.push(`TRIGGER:-PT${Math.max(1, Number(rem.secondLeadMinutes) || 5)}M`);
          lines.push(`DESCRIPTION:${escapeIcsText(`${rem.secondLeadMinutes}分钟后上课：${titleCore}${s.location ? ` @ ${s.location}` : ''}`)}`);
          lines.push('END:VALARM');
        }
      }
      lines.push('END:VEVENT');
      eventCount += 1;
    }
  }

  lines.push('END:VCALENDAR');
  return {
    ics: `${lines.join('\r\n')}\r\n`,
    eventCount,
    holidayCount,
    startDate: formatDateYmd(rangeStart),
    endDate: formatDateYmd(rangeEnd),
    filename: scope === '4weeks' ? 'myclass-4weeks.ics' : 'myclass-term.ics'
  };
}
