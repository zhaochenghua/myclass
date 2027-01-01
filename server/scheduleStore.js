const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const fail = (status, message) => Object.assign(new Error(message), { status });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_BELL_SCHEDULES = 12;
const MAX_PERIODS = 20;
const MAX_COURSES = 200;
const MAX_DAY_OVERRIDES = 365;
const MAX_SESSION_OVERRIDES = 500;

function own(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
}

function cleanStr(value, maxLen = 80) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function validDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeClassName(name) {
  return cleanStr(name, 60)
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/高1/g, '高一').replace(/高2/g, '高二').replace(/高3/g, '高三')
    .toLowerCase()
    .replace(/[\s()（）【】\[\]\-－_·•]/g, '')
    .replace(/班$/, '');
}

/**
 * 浙江高中班级名称结构化签名：
 * 支持识别 `高二2804` ↔ `高二(4)班` / `2804班`、`高二通选1` ↔ `高二通用选考1` / `高二通1`、`高二德语班` ↔ `德语班` 等别名。
 */
function parseZhejiangClassSignature(rawName) {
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

  // 清理课表常见后缀：如「高二2806通学」「高二通用1班(选考)」「高三通选1班(选考)」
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

function matchClassCandidate(queryName, candidates) {
  const qNorm = normalizeClassName(queryName);
  if (!qNorm || !Array.isArray(candidates) || !candidates.length) return null;
  // 1. 精确归一化命中
  const exact = candidates.find((c) => normalizeClassName(c.name) === qNorm);
  if (exact) return exact;
  // 2. 结构化唯一匹配（处理 2804 <-> (4)班、通1 <-> 通选1、德语 <-> 高二德语班）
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
  if (scored.length === 1 || scored[0].score > scored[1].score) {
    return scored[0].candidate;
  }
  return null;
}

function sanitizeBellSchedule(raw, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanStr(raw.id, 48) || `bell-${idx + 1}`;
  const name = cleanStr(raw.name, 40) || `作息方案 ${idx + 1}`;
  const rawPeriods = Array.isArray(raw.periods) ? raw.periods.slice(0, MAX_PERIODS) : [];
  const periods = [];
  const usedIdx = new Set();
  for (let i = 0; i < rawPeriods.length; i += 1) {
    const p = rawPeriods[i];
    if (!p || typeof p !== 'object') continue;
    const index = clampInt(p.index, 1, 30, i + 1);
    if (usedIdx.has(index)) continue;
    const start = cleanStr(p.start, 10);
    const end = cleanStr(p.end, 10);
    if (!TIME_RE.test(start) || !TIME_RE.test(end)) continue;
    usedIdx.add(index);
    const group = ['morning_study', 'morning', 'afternoon', 'evening'].includes(p.group)
      ? p.group
      : (index <= 5 ? 'morning' : (index <= 9 ? 'afternoon' : 'evening'));
    periods.push({
      index,
      name: cleanStr(p.name, 20) || `第${index}节`,
      group,
      start,
      end
    });
  }
  periods.sort((a, b) => a.index - b.index);
  if (!periods.length) return null;
  return { id, name, periods };
}

function sanitizeSchedule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fail(400, '课表数据格式无效');
  }

  const rawTerm = input.term && typeof input.term === 'object' ? input.term : {};
  const startMonday = validDate(rawTerm.startMonday) ? rawTerm.startMonday : '';
  const showWeekendMode = ['auto', 'always5', 'always6', 'always7'].includes(rawTerm.showWeekendMode)
    ? rawTerm.showWeekendMode
    : 'auto';
  const term = {
    name: cleanStr(rawTerm.name, 50) || '新学期',
    startMonday,
    totalWeeks: clampInt(rawTerm.totalWeeks, 1, 36, 22),
    showWeekendMode
  };

  const rawBells = Array.isArray(input.bellSchedules) ? input.bellSchedules.slice(0, MAX_BELL_SCHEDULES) : [];
  const bellSchedules = [];
  const bellIds = new Set();
  for (let i = 0; i < rawBells.length; i += 1) {
    const b = sanitizeBellSchedule(rawBells[i], i);
    if (!b || bellIds.has(b.id)) continue;
    bellIds.add(b.id);
    bellSchedules.push(b);
  }
  const activeBellId = bellIds.has(cleanStr(input.activeBellId, 48))
    ? cleanStr(input.activeBellId, 48)
    : (bellSchedules[0]?.id || '');

  // 分星期作息映射（例如周六/周日使用不同作息表）
  const weekdayBellMap = {};
  if (input.weekdayBellMap && typeof input.weekdayBellMap === 'object' && !Array.isArray(input.weekdayBellMap)) {
    for (let d = 1; d <= 7; d += 1) {
      const bid = cleanStr(input.weekdayBellMap[String(d)], 48);
      if (bid && bellIds.has(bid)) {
        Object.defineProperty(weekdayBellMap, String(d), { value: bid, enumerable: true, configurable: true, writable: true });
      }
    }
  }

  // 年级/班级关键词错峰作息规则（例如 高二 -> 高二作息，高三 -> 高三作息）
  const rawGradeRules = Array.isArray(input.gradeBellRules) ? input.gradeBellRules.slice(0, 20) : [];
  const gradeBellRules = [];
  const seenKeywords = new Set();
  for (const r of rawGradeRules) {
    if (!r || typeof r !== 'object') continue;
    const keyword = cleanStr(r.keyword, 24);
    const bellId = cleanStr(r.bellId, 48);
    if (!keyword || !bellId || !bellIds.has(bellId) || seenKeywords.has(keyword)) continue;
    seenKeywords.add(keyword);
    gradeBellRules.push({ keyword, bellId });
  }

  const rawCourses = Array.isArray(input.courses) ? input.courses.slice(0, MAX_COURSES) : [];
  const courses = [];
  const courseIds = new Set();
  for (let i = 0; i < rawCourses.length; i += 1) {
    const c = rawCourses[i];
    if (!c || typeof c !== 'object') continue;
    const id = cleanStr(c.id, 64) || `c-${crypto.randomBytes(4).toString('hex')}`;
    if (courseIds.has(id)) continue;
    const className = cleanStr(c.className, 40);
    const subject = cleanStr(c.subject, 30);
    if (!className && !subject) continue;
    courseIds.add(id);
    const startWeek = clampInt(c.startWeek, 1, 36, 1);
    const endWeek = clampInt(c.endWeek, startWeek, 36, term.totalWeeks);
    const courseBellId = cleanStr(c.bellId, 48);
    courses.push({
      id,
      classId: cleanStr(c.classId, 64),
      className,
      subject,
      type: cleanStr(c.type, 20) || '正课',
      location: cleanStr(c.location, 40),
      dayOfWeek: clampInt(c.dayOfWeek, 1, 7, 1),
      startPeriod: clampInt(c.startPeriod, 1, 30, 1),
      span: clampInt(c.span, 1, 6, 1),
      weekType: ['all', 'odd', 'even'].includes(c.weekType) ? c.weekType : 'all',
      startWeek,
      endWeek,
      bellId: courseBellId && bellIds.has(courseBellId) ? courseBellId : '',
      color: cleanStr(c.color, 20) || '#1d6fe8',
      note: cleanStr(c.note, 120),
      remindEnabled: c.remindEnabled !== false
    });
  }

  const rawDayOverrides = Array.isArray(input.dayOverrides) ? input.dayOverrides.slice(0, MAX_DAY_OVERRIDES) : [];
  const dayOverridesByDate = new Map();
  for (const d of rawDayOverrides) {
    if (!d || typeof d !== 'object') continue;
    const date = cleanStr(d.date, 16);
    if (!validDate(date)) continue;
    const type = d.type === 'workday_as' ? 'workday_as' : 'holiday';
    const dayBellId = cleanStr(d.bellId, 48);
    dayOverridesByDate.set(date, {
      date,
      type,
      asDayOfWeek: type === 'workday_as' ? clampInt(d.asDayOfWeek, 1, 7, 1) : 0,
      bellId: dayBellId && bellIds.has(dayBellId) ? dayBellId : '',
      note: cleanStr(d.note, 60)
    });
  }
  const dayOverrides = [...dayOverridesByDate.values()].sort((a, b) => a.date.localeCompare(b.date));

  const rawSessionOverrides = Array.isArray(input.sessionOverrides) ? input.sessionOverrides.slice(0, MAX_SESSION_OVERRIDES) : [];
  const sessionOverrides = [];
  const sessionIds = new Set();
  for (const s of rawSessionOverrides) {
    if (!s || typeof s !== 'object') continue;
    const date = cleanStr(s.date, 16);
    if (!validDate(date)) continue;
    const action = ['add', 'cancel', 'modify'].includes(s.action) ? s.action : 'add';
    const id = cleanStr(s.id, 64) || `so-${crypto.randomBytes(4).toString('hex')}`;
    if (sessionIds.has(id)) continue;
    sessionIds.add(id);
    const sessBellId = cleanStr(s.bellId, 48);
    sessionOverrides.push({
      id,
      date,
      action,
      targetCourseId: cleanStr(s.targetCourseId, 64),
      classId: cleanStr(s.classId, 64),
      className: cleanStr(s.className, 40),
      subject: cleanStr(s.subject, 30),
      type: cleanStr(s.type, 20) || (action === 'add' ? '加课' : '调课'),
      location: cleanStr(s.location, 40),
      startPeriod: clampInt(s.startPeriod, 1, 30, 1),
      span: clampInt(s.span, 1, 6, 1),
      bellId: sessBellId && bellIds.has(sessBellId) ? sessBellId : '',
      color: cleanStr(s.color, 20) || '#0ea5e9',
      note: cleanStr(s.note, 120),
      sourceHint: cleanStr(s.sourceHint, 60),
      remindEnabled: s.remindEnabled !== false
    });
  }
  sessionOverrides.sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod);

  const rawRem = input.reminder && typeof input.reminder === 'object' ? input.reminder : {};
  const reminder = {
    enabled: rawRem.enabled !== false,
    leadMinutes: clampInt(rawRem.leadMinutes, 1, 60, 10),
    secondReminderEnabled: Boolean(rawRem.secondReminderEnabled),
    secondLeadMinutes: clampInt(rawRem.secondLeadMinutes, 1, 30, 5),
    includeMorningStudy: rawRem.includeMorningStudy !== false,
    includeEveningStudy: rawRem.includeEveningStudy !== false,
    vibrate: rawRem.vibrate !== false,
    sound: rawRem.sound !== false,
    silentMode: Boolean(rawRem.silentMode),
    showLastProgress: rawRem.showLastProgress !== false
  };

  return {
    version: 1,
    updatedAt: Date.now(),
    term,
    activeBellId,
    weekdayBellMap,
    gradeBellRules,
    bellSchedules,
    courses,
    dayOverrides,
    sessionOverrides,
    reminder
  };
}

function createScheduleStore(filePath) {
  let queue = Promise.resolve();

  async function readAll() {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
      if (err && err.code === 'ENOENT') return {};
      throw err;
    }
  }

  async function writeAll(data) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmp, filePath);
  }

  function mutate(fn) {
    const task = queue.then(fn, fn);
    queue = task.catch(() => {});
    return task;
  }

  async function get(userId) {
    if (!userId) return null;
    const all = await readAll();
    return own(all, userId) ? all[userId] : null;
  }

  async function save(userId, payload) {
    if (!userId) throw fail(401, '未登录');
    const clean = sanitizeSchedule(payload);
    return mutate(async () => {
      const all = await readAll();
      const prevToken = own(all, userId) && typeof all[userId]?.icsToken === 'string' && /^[a-f0-9]{36}$/.test(all[userId].icsToken)
        ? all[userId].icsToken
        : '';
      if (prevToken) clean.icsToken = prevToken;
      Object.defineProperty(all, userId, { value: clean, enumerable: true, configurable: true, writable: true });
      await writeAll(all);
      return clean;
    });
  }

  async function getOrCreateIcsToken(userId, { rotate = false } = {}) {
    if (!userId) throw fail(401, '未登录');
    return mutate(async () => {
      const all = await readAll();
      const existing = own(all, userId) && all[userId] && typeof all[userId] === 'object'
        ? all[userId]
        : sanitizeSchedule({});
      if (!rotate && typeof existing.icsToken === 'string' && /^[a-f0-9]{36}$/.test(existing.icsToken)) {
        return existing.icsToken;
      }
      const nextToken = crypto.randomBytes(18).toString('hex');
      const nextRecord = { ...existing, icsToken: nextToken };
      Object.defineProperty(all, userId, { value: nextRecord, enumerable: true, configurable: true, writable: true });
      await writeAll(all);
      return nextToken;
    });
  }

  async function findByIcsToken(token) {
    const cleanTok = String(token || '').trim().toLowerCase();
    if (!/^[a-f0-9]{36}$/.test(cleanTok)) return null;
    const all = await readAll();
    for (const [uid, rec] of Object.entries(all)) {
      if (rec && typeof rec === 'object' && rec.icsToken === cleanTok) {
        return { userId: uid, schedule: rec };
      }
    }
    return null;
  }

  async function removeOwner(userId) {
    if (!userId) return;
    return mutate(async () => {
      const all = await readAll();
      if (!own(all, userId)) return;
      delete all[userId];
      await writeAll(all);
    });
  }

  /**
   * 汇总该教师每个班级「最近一次播放的课件及页码进度」，供上课前提醒与桌面小工具展示：
   * 「上节进度：《文件名》第 X/Y 页，还剩 Z 页」。
   */
  async function latestProgressByClass(userId, { coursewareStore, classStore }) {
    if (!userId) return { byClassId: {}, byClassName: {}, byNormalizedName: {}, updatedAt: new Date().toISOString() };
    const [items, classes] = await Promise.all([
      coursewareStore.readIndex().catch(() => []),
      classStore.list(userId).catch(() => [])
    ]);

    const classNameById = new Map();
    for (const cls of Array.isArray(classes) ? classes : []) {
      if (cls?.id && cls?.name) classNameById.set(String(cls.id), String(cls.name));
    }

    const bestByClassId = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || (item.userId && !['admin', 'legacy', userId].includes(item.userId))) continue;
      const byClass = item.playbackByClass;
      if (!byClass || !own(byClass, userId)) continue;
      const userClasses = byClass[userId];
      if (!userClasses || typeof userClasses !== 'object') continue;

      const title = cleanStr(item.title || item.fileName || '', 80) || '未命名课件';
      const fileName = cleanStr(item.fileName || item.title || '', 100);
      const itemPageCount = Number(item.pageCount) || Number(item.conversion?.statePages?.length) || 0;

      for (const [cid, prog] of Object.entries(userClasses)) {
        if (!prog || typeof prog !== 'object') continue;
        const page = clampInt(prog.page, 1, 9999, 1);
        const pageCount = Math.max(page, Number(prog.pageCount) || itemPageCount || 0);
        const remaining = pageCount > 0 ? Math.max(0, pageCount - page) : null;
        const updatedAt = typeof prog.updatedAt === 'string' ? prog.updatedAt : '';
        const prev = bestByClassId.get(cid);
        if (prev && prev.updatedAt && updatedAt && prev.updatedAt.localeCompare(updatedAt) > 0) continue;
        if (prev && prev.updatedAt && !updatedAt) continue;

        bestByClassId.set(cid, {
          classId: cid,
          className: classNameById.get(cid) || '',
          coursewareId: String(item.id || ''),
          title,
          fileName,
          page,
          pageCount,
          remaining,
          updatedAt
        });
      }
    }

    const byClassId = {};
    const byClassName = {};
    const byNormalizedName = {};
    for (const [cid, entry] of bestByClassId.entries()) {
      Object.defineProperty(byClassId, cid, { value: entry, enumerable: true, configurable: true, writable: true });
      if (entry.className) {
        Object.defineProperty(byClassName, entry.className, { value: entry, enumerable: true, configurable: true, writable: true });
        const norm = normalizeClassName(entry.className);
        if (norm) {
          Object.defineProperty(byNormalizedName, norm, { value: entry, enumerable: true, configurable: true, writable: true });
        }
      }
    }

    return {
      byClassId,
      byClassName,
      byNormalizedName,
      updatedAt: new Date().toISOString()
    };
  }

  return {
    get,
    save,
    getOrCreateIcsToken,
    findByIcsToken,
    removeOwner,
    latestProgressByClass
  };
}

function parseLocalDateYmd(str) {
  if (!validDate(str)) return null;
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatLocalDateYmd(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getMondayOfDate(date) {
  const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const jsDay = dt.getDay();
  dt.setDate(dt.getDate() + (jsDay === 0 ? -6 : 1 - jsDay));
  return dt;
}

function addDaysLocal(date, n) {
  const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  dt.setDate(dt.getDate() + n);
  return dt;
}

function resolveBellForSessionServer(schedule, effectiveDow, className, subject, { courseBellId = '', dayBellId = '', overrideBellId = '' } = {}) {
  const bells = Array.isArray(schedule.bellSchedules) ? schedule.bellSchedules : [];
  const byId = (id) => (id ? bells.find((b) => b.id === id) || null : null);
  const b1 = byId(overrideBellId); if (b1) return b1;
  const b2 = byId(dayBellId); if (b2) return b2;
  const b3 = byId(courseBellId); if (b3) return b3;
  if (effectiveDow === 6 || effectiveDow === 7) {
    const bw = byId(schedule.weekdayBellMap?.[String(effectiveDow)]);
    if (bw) return bw;
  }
  const target = `${className || ''} ${subject || ''}`;
  for (const rule of schedule.gradeBellRules || []) {
    if (rule?.keyword && target.includes(rule.keyword)) {
      const bg = byId(rule.bellId);
      if (bg) return bg;
    }
  }
  const bd = byId(schedule.weekdayBellMap?.[String(effectiveDow)]);
  if (bd) return bd;
  return byId(schedule.activeBellId) || bells[0] || null;
}

function resolveDayServer(schedule, date) {
  const dateStr = formatLocalDateYmd(date);
  const dow = date.getDay() === 0 ? 7 : date.getDay();
  const termStart = parseLocalDateYmd(schedule.term?.startMonday);
  const weekNumber = termStart
    ? Math.floor(Math.round((getMondayOfDate(date) - getMondayOfDate(termStart)) / 86400000) / 7) + 1
    : 1;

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
    const inTerm = !termStart || (weekNumber >= 1 && weekNumber <= (schedule.term?.totalWeeks || 22));
    if (inTerm) {
      for (const c of schedule.courses || []) {
        if (Number(c.dayOfWeek) !== effectiveDow) continue;
        if (termStart && (weekNumber < Number(c.startWeek || 1) || weekNumber > Number(c.endWeek || 22))) continue;
        if (c.weekType === 'odd' && weekNumber % 2 === 0) continue;
        if (c.weekType === 'even' && weekNumber % 2 !== 0) continue;
        if (cancelByCourseId.has(c.id) || cancelByPeriod.has(Number(c.startPeriod))) continue;

        const mod = modifyByCourseId.get(c.id);
        const startPeriod = Number(mod?.startPeriod || c.startPeriod) || 1;
        const span = Number(mod?.span || c.span) || 1;
        const finalClassName = mod?.className || c.className || '';
        const finalSubject = mod?.subject || c.subject || '';
        const bell = resolveBellForSessionServer(schedule, effectiveDow, finalClassName, finalSubject, {
          courseBellId: c.bellId || '',
          dayBellId,
          overrideBellId: mod?.bellId || ''
        });
        if (!bell || !bell.periods?.length) continue;
        const pMap = new Map(bell.periods.map((p) => [p.index, p]));
        const slotStart = pMap.get(startPeriod) || bell.periods[0];
        const slotEnd = pMap.get(startPeriod + span - 1) || slotStart;
        sessions.push({
          courseId: c.id,
          overrideId: mod?.id || '',
          dateStr,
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
          note: mod?.note || c.note || '',
          badge: mod ? '调' : '',
          sourceHint: mod?.sourceHint || '',
          remindEnabled: mod ? mod.remindEnabled !== false : c.remindEnabled !== false
        });
      }
    }
  }

  for (const add of daySess.filter((s) => s.action === 'add')) {
    const startPeriod = Number(add.startPeriod) || 1;
    const span = Number(add.span) || 1;
    const bell = resolveBellForSessionServer(schedule, effectiveDow, add.className || '', add.subject || '', {
      dayBellId,
      overrideBellId: add.bellId || ''
    });
    if (!bell || !bell.periods?.length) continue;
    const pMap = new Map(bell.periods.map((p) => [p.index, p]));
    const slotStart = pMap.get(startPeriod) || bell.periods[0];
    const slotEnd = pMap.get(startPeriod + span - 1) || slotStart;
    sessions.push({
      courseId: '',
      overrideId: add.id,
      dateStr,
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
      note: add.note || '',
      badge: (add.sourceHint || String(add.type || '').includes('调')) ? '调' : '加',
      sourceHint: add.sourceHint || '',
      remindEnabled: add.remindEnabled !== false
    });
  }

  sessions.sort((a, b) => a.startPeriod - b.startPeriod || a.start.localeCompare(b.start));
  return { dateStr, weekNumber, isHoliday, sessions };
}

function escapeIcsValue(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** 服务端实时生成可被苹果日历自动订阅（webcal:// / https://）的 RFC 5545 .ics 文档 */
function buildIcsFromSchedule(rawSchedule, { today = new Date() } = {}) {
  const schedule = sanitizeSchedule(rawSchedule || {});
  const rem = schedule.reminder;
  const thisMon = getMondayOfDate(today);
  const termStart = parseLocalDateYmd(schedule.term?.startMonday) || thisMon;
  const totalWeeks = clampInt(schedule.term?.totalWeeks, 1, 36, 22);
  let rangeStart = getMondayOfDate(termStart);
  let rangeEnd = addDaysLocal(rangeStart, totalWeeks * 7 - 1);
  // 若有超出学期末尾的临时加课，自动延长导出范围
  for (const so of schedule.sessionOverrides || []) {
    const dt = parseLocalDateYmd(so.date);
    if (dt && dt > rangeEnd) rangeEnd = dt;
    if (dt && dt < rangeStart) rangeStart = dt;
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const dtstamp = `${today.getUTCFullYear()}${pad2(today.getUTCMonth() + 1)}${pad2(today.getUTCDate())}T${pad2(today.getUTCHours())}${pad2(today.getUTCMinutes())}${pad2(today.getUTCSeconds())}Z`;
  const toStamp = (dateStr, hm) => {
    const [h = '08', m = '00'] = String(hm || '08:00').split(':');
    return `${dateStr.replace(/-/g, '')}T${pad2(Number(h) || 0)}${pad2(Number(m) || 0)}00`;
  };

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MyClass//Teacher Timetable Subscription//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsValue(`MyClass 课表（${schedule.term.name}）`)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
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

  const totalDays = Math.min(280, Math.max(1, Math.round((rangeEnd - rangeStart) / 86400000) + 1));
  for (let i = 0; i < totalDays; i += 1) {
    const dt = addDaysLocal(rangeStart, i);
    const day = resolveDayServer(schedule, dt);
    for (const s of day.sessions) {
      const prefix = s.badge === '加' ? '[加课] ' : (s.badge === '调' ? '[调课] ' : '');
      const titleCore = s.className || s.subject || s.type || '课程';
      const subjPart = s.subject && s.subject !== titleCore ? ` · ${s.subject}` : '';
      const periodPart = s.span > 1 ? `${s.periodLabel}等${s.span}节` : s.periodLabel;
      const summary = `${prefix}${titleCore}${subjPart}（${periodPart}）`;
      const desc = [
        day.weekNumber > 0 ? `第 ${day.weekNumber} 周` : '',
        s.bellName ? `作息：${s.bellName}` : '',
        s.type ? `类型：${s.type}` : '',
        s.sourceHint ? `说明：${s.sourceHint}` : '',
        s.note ? `备注：${s.note}` : ''
      ].filter(Boolean).join('\n');
      const safeKey = String(s.courseId || s.overrideId || `p${s.startPeriod}`).replace(/[^a-zA-Z0-9_-]/g, '');
      const uid = `myclass-${day.dateStr}-${safeKey}-${s.startPeriod}@myclass.local`;

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${uid}`);
      lines.push(`DTSTAMP:${dtstamp}`);
      lines.push(`DTSTART;TZID=Asia/Shanghai:${toStamp(day.dateStr, s.start)}`);
      lines.push(`DTEND;TZID=Asia/Shanghai:${toStamp(day.dateStr, s.end)}`);
      lines.push(`SUMMARY:${escapeIcsValue(summary)}`);
      if (s.location) lines.push(`LOCATION:${escapeIcsValue(s.location)}`);
      if (desc) lines.push(`DESCRIPTION:${escapeIcsValue(desc)}`);

      const allowGroup = (s.group !== 'morning_study' || rem.includeMorningStudy)
        && (s.group !== 'evening' || rem.includeEveningStudy);
      if (rem.enabled && s.remindEnabled && allowGroup) {
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`TRIGGER:-PT${Math.max(1, Number(rem.leadMinutes) || 10)}M`);
        lines.push(`DESCRIPTION:${escapeIcsValue(`${rem.leadMinutes}分钟后上课：${titleCore}${s.location ? ` @ ${s.location}` : ''}`)}`);
        lines.push('END:VALARM');

        if (rem.secondReminderEnabled && rem.secondLeadMinutes > 0 && rem.secondLeadMinutes !== rem.leadMinutes) {
          lines.push('BEGIN:VALARM');
          lines.push('ACTION:DISPLAY');
          lines.push(`TRIGGER:-PT${Math.max(1, Number(rem.secondLeadMinutes) || 5)}M`);
          lines.push(`DESCRIPTION:${escapeIcsValue(`${rem.secondLeadMinutes}分钟后上课：${titleCore}${s.location ? ` @ ${s.location}` : ''}`)}`);
          lines.push('END:VALARM');
        }
      }
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = {
  createScheduleStore,
  sanitizeSchedule,
  normalizeClassName,
  parseZhejiangClassSignature,
  matchClassCandidate,
  buildIcsFromSchedule
};
