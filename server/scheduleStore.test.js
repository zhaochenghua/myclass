const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createScheduleStore, normalizeClassName, matchClassCandidate } = require('./scheduleStore');

test('scheduleStore saves, validates, and isolates per-teacher schedules', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-sched-'));
  try {
    const store = createScheduleStore(path.join(dir, 'schedules.json'));
    assert.equal(await store.get('t1'), null);

    const saved = await store.save('t1', {
      term: { name: '2026学年第二学期', startMonday: '2026-02-23', totalWeeks: 22, showWeekendMode: 'auto' },
      activeBellId: 'zj-summer',
      bellSchedules: [{
        id: 'zj-summer',
        name: '浙江高中常规夏令时',
        periods: [
          { index: 1, name: '早自修', group: 'morning_study', start: '07:20', end: '07:50' },
          { index: 2, name: '第1节', group: 'morning', start: '08:00', end: '08:40' }
        ]
      }],
      courses: [{
        id: 'c1',
        classId: 'cls-1',
        className: '高三通选1',
        subject: '通用技术',
        location: '实验室2',
        dayOfWeek: 1,
        startPeriod: 2,
        span: 2,
        weekType: 'odd',
        startWeek: 1,
        endWeek: 18,
        note: '带电路板'
      }],
      dayOverrides: [
        { date: '2026-10-01', type: 'holiday', note: '国庆放假' },
        { date: '2026-10-10', type: 'workday_as', asDayOfWeek: 4, note: '补周四课' }
      ],
      sessionOverrides: [
        { id: 'so1', date: '2026-03-02', action: 'add', className: '高三通选1', subject: '晚自修辅导', startPeriod: 10, span: 1 }
      ],
      reminder: { enabled: true, leadMinutes: 10, secondReminderEnabled: true, secondLeadMinutes: 5 }
    });

    assert.equal(saved.term.startMonday, '2026-02-23');
    assert.equal(saved.courses.length, 1);
    assert.equal(saved.dayOverrides.length, 2);
    assert.equal(saved.sessionOverrides.length, 1);
    assert.equal(await store.get('t2'), null);

    const reloaded = await store.get('t1');
    assert.equal(reloaded.courses[0].className, '高三通选1');
    assert.equal(reloaded.dayOverrides[1].asDayOfWeek, 4);

    await store.removeOwner('t1');
    assert.equal(await store.get('t1'), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('latestProgressByClass picks most recent courseware per class and calculates remaining pages', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-prog-'));
  try {
    const store = createScheduleStore(path.join(dir, 'schedules.json'));
    const mockCoursewareStore = {
      async readIndex() {
        return [
          {
            id: 'cw-old',
            userId: 'u1',
            title: '旧课件',
            fileName: '旧课件.pdf',
            pageCount: 10,
            playbackByClass: {
              u1: {
                'cls-a': { page: 5, pageCount: 10, updatedAt: '2026-12-28T08:00:00.000Z' }
              }
            }
          },
          {
            id: 'cw-new',
            userId: 'u1',
            title: '555芯片综合电路讲评',
            fileName: '555芯片综合电路讲评.pdf',
            pageCount: 22,
            playbackByClass: {
              u1: {
                'cls-a': { page: 14, pageCount: 22, updatedAt: '2026-12-30T09:30:00.000Z' },
                'cls-b': { page: 22, pageCount: 22, updatedAt: '2026-12-30T10:30:00.000Z' }
              },
              u2: {
                'cls-a': { page: 1, pageCount: 22, updatedAt: '2026-12-31T09:30:00.000Z' }
              }
            }
          }
        ];
      }
    };
    const mockClassStore = {
      async list(uid) {
        return uid === 'u1'
          ? [{ id: 'cls-a', name: '高三(1)班' }, { id: 'cls-b', name: '高三通选2' }]
          : [];
      }
    };

    const res = await store.latestProgressByClass('u1', {
      coursewareStore: mockCoursewareStore,
      classStore: mockClassStore
    });
    assert.equal(res.byClassId['cls-a'].title, '555芯片综合电路讲评');
    assert.equal(res.byClassId['cls-a'].page, 14);
    assert.equal(res.byClassId['cls-a'].pageCount, 22);
    assert.equal(res.byClassId['cls-a'].remaining, 8);
    assert.equal(res.byClassName['高三(1)班'].remaining, 8);
    assert.equal(res.byNormalizedName[normalizeClassName('高三1班')].title, '555芯片综合电路讲评');
    assert.equal(res.byClassId['cls-b'].remaining, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Zhejiang high school class name matcher aligns timetable aliases with MyClass/Chenji names', () => {
  const realClasses = [
    { id: 'c1', name: '高二通选1' },
    { id: 'c2', name: '高三通选1' },
    { id: 'c3', name: '高二2804' },
    { id: 'c4', name: '高二2806' },
    { id: 'c5', name: '高二德语班' }
  ];
  assert.equal(matchClassCandidate('高二(4)班', realClasses)?.id, 'c3');
  assert.equal(matchClassCandidate('2806班', realClasses)?.id, 'c4');
  assert.equal(matchClassCandidate('高二6班', realClasses)?.id, 'c4');
  assert.equal(matchClassCandidate('高二2806通学', realClasses)?.id, 'c4');
  assert.equal(matchClassCandidate('高二2804通学', realClasses)?.id, 'c3');
  assert.equal(matchClassCandidate('高二通1', realClasses)?.id, 'c1');
  assert.equal(matchClassCandidate('高二通用1班 (选考)', realClasses)?.id, 'c1');
  assert.equal(matchClassCandidate('高三通选1班 (选考)', realClasses)?.id, 'c2');
  assert.equal(matchClassCandidate('高三通用选考1班', realClasses)?.id, 'c2');
  assert.equal(matchClassCandidate('德语班', realClasses)?.id, 'c5');
  assert.equal(matchClassCandidate('高二2801通学', realClasses), null);
  // Ambiguous without grade when both 高二通选1 and 高三通选1 exist -> null (prompt user to choose!)
  assert.equal(matchClassCandidate('通选1', realClasses), null);
});
