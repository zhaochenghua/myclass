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
    .toLowerCase()
    .replace(/[\s()（）【】\[\]\-－_·•]/g, '')
    .replace(/班$/, '');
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
    dayOverridesByDate.set(date, {
      date,
      type,
      asDayOfWeek: type === 'workday_as' ? clampInt(d.asDayOfWeek, 1, 7, 1) : 0,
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
      Object.defineProperty(all, userId, { value: clean, enumerable: true, configurable: true, writable: true });
      await writeAll(all);
      return clean;
    });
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
    removeOwner,
    latestProgressByClass
  };
}

module.exports = {
  createScheduleStore,
  sanitizeSchedule,
  normalizeClassName
};
