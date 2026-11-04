const test = require('node:test');
const assert = require('node:assert/strict');
const { createFontRegeneration } = require('./fontRegeneration');
const { normalizeFontFamily } = require('./fontNames');

function setup({ families = new Set([normalizeFontFamily('Calibri')]), limit = 10, scanLimit = 10 } = {}) {
  const items = [
    { id: 'a', userId: 'alice', title: '语文', missingFonts: ['方正小标宋简体', 'Calibri'] },
    { id: 'b', userId: 'bob', title: '数学', missingFonts: ['方正小标宋简体'] },
    { id: 'c', userId: 'alice', title: '英语', missingFonts: ['Calibri'] },
    { id: 'd', userId: 'alice', title: '无缺失', missingFonts: [] },
    { id: 'e', userId: 'admin', title: '共享课件', missingFonts: ['Shared Font'] },
    { id: 'f', userId: 'root', title: '管理员课件', missingFonts: ['Calibri'] },
    { id: 'g', userId: 'legacy', title: '旧版课件', missingFonts: ['Legacy Font'] }
  ];
  const calls = { scans: [], regenerated: [] };
  const coursewareStore = {
    scanMissingFonts: async scan => { calls.scans.push(scan); return { scanned: 0, pending: 0 }; },
    readIndex: async () => items,
    regenerate: async id => {
      calls.regenerated.push(id);
      const item = items.find(entry => entry.id === id);
      item.missingFonts = [];
      return { ok: true, id, title: item.title, missingFonts: [] };
    }
  };
  const fontStore = { knownFamilies: async () => families };
  const listUsers = async () => [
    { id: 'alice', username: '爱丽丝' },
    { id: 'bob', username: '鲍勃' },
    { id: 'root', username: '管理员' }
  ];
  const service = createFontRegeneration({ fontStore, coursewareStore, limit, scanLimit, listUsers });
  return { items, calls, service, coursewareStore, fontStore };
}

test('missing-font state and pending work are scoped per teacher; admins also see the shared bucket', async () => {
  const { service, calls } = setup();
  const alice = await service.state({ id: 'alice', role: 'user' });
  assert.deepEqual(calls.scans, [10]);
  assert.equal(alice.missingCourseware, 1);
  assert.deepEqual(alice.missingFonts.map(font => font.family), ['方正小标宋简体']);
  assert.equal(alice.pendingRegeneration, 2);
  assert.equal(alice.scanPending, 0);

  const bob = await service.state({ id: 'bob', role: 'user' });
  assert.equal(bob.missingCourseware, 1);
  assert.equal(bob.pendingRegeneration, 0, 'the installed Calibri belongs to another teacher');

  // Admin: own uploads + shared/legacy platform uploads, never Alice/Bob files.
  const admin = await service.state({ id: 'root', role: 'admin' });
  assert.equal(admin.missingCourseware, 2);
  assert.deepEqual(admin.missingFonts.map(font => font.family).sort(), ['Legacy Font', 'Shared Font'].sort());
  assert.equal(admin.pendingRegeneration, 1, 'only the admin-owned document needs regeneration');
});

test('administrators get a site-wide missing-font overview across every account', async () => {
  const { service } = setup();
  const admin = await service.state({ id: 'root', role: 'admin' });
  assert.equal(admin.allMissingCourseware, 4);
  assert.equal(admin.allPendingRegeneration, 3);
  const remaining = Object.fromEntries(admin.allMissingFonts.map(font => [font.family, font]));
  assert.equal(remaining['方正小标宋简体'].coursewareCount, 2);
  assert.deepEqual(Object.fromEntries(remaining['方正小标宋简体'].owners.map(owner => [owner.name, owner.coursewareCount])),
    { 爱丽丝: 1, 鲍勃: 1 });
  assert.deepEqual(remaining['Shared Font'].owners, [{ name: '共享课件', coursewareCount: 1 }]);
  assert.deepEqual(remaining['Legacy Font'].owners, [{ name: '旧版课件', coursewareCount: 1 }]);

  const alice = await service.state({ id: 'alice', role: 'user' });
  assert.equal('allMissingFonts' in alice, false, 'ordinary teachers never receive the site-wide overview');
});

test('administrators can re-generate every account explicitly; teachers cannot widen the scope', async () => {
  const teacher = setup();
  const alice = await teacher.service.regenerate({ scope: 'all', user: { id: 'alice', role: 'user' } });
  assert.deepEqual(alice.regenerated.map(item => item.id), ['a', 'c']);
  assert.deepEqual(teacher.calls.regenerated, ['a', 'c']);

  const admin = setup();
  const all = await admin.service.regenerate({ scope: 'all', user: { id: 'root', role: 'admin' } });
  assert.deepEqual(all.regenerated.map(item => item.id), ['a', 'c', 'f']);
  assert.equal(all.remaining, 0);
  assert.deepEqual(admin.calls.regenerated, ['a', 'c', 'f']);
});

test('unsupported font platforms report nothing and never scan courseware', async () => {
  const { service, calls } = setup({ families: null });
  assert.deepEqual(await service.state({ id: 'alice', role: 'user' }),
    { missingFonts: [], missingCourseware: 0, pendingRegeneration: 0, scanPending: 0 });
  assert.deepEqual(await service.regenerate({ user: { id: 'alice', role: 'user' } }),
    { supported: false, regenerated: [], failed: [], remaining: 0 });
  assert.deepEqual(calls.scans, []);
  assert.deepEqual(calls.regenerated, []);
});

test('unscanned legacy courseware is reported so the font page can continue scanning', async () => {
  const service = createFontRegeneration({
    limit: 5, scanLimit: 5,
    fontStore: { knownFamilies: async () => new Set() },
    coursewareStore: {
      scanMissingFonts: async () => ({ scanned: 5, pending: 7 }),
      readIndex: async () => [],
      regenerate: async () => null
    }
  });
  assert.equal((await service.state({ id: 'alice', role: 'user' })).scanPending, 7);
});

test('regeneration is capped per batch, skips previous failures unless forced and reports remaining work', async () => {
  const { service, calls, items } = setup({ limit: 1 });
  const alice = { id: 'alice', role: 'user' };
  const first = await service.regenerate({ user: alice });
  assert.deepEqual(first.regenerated.map(item => item.id), ['a']);
  assert.equal(first.remaining, 1);
  assert.deepEqual(calls.regenerated, ['a']);

  items[2].regenerateError = '上次失败';
  const skipped = await service.regenerate({ user: alice });
  assert.deepEqual(skipped.regenerated, []);
  assert.equal(skipped.remaining, 1);
  assert.deepEqual(calls.regenerated, ['a']);

  const retried = await service.regenerate({ force: true, user: alice });
  assert.deepEqual(retried.regenerated.map(item => item.id), ['c']);
  assert.equal(retried.remaining, 0);

  // Bob's own document does not need work and Alice's are never touched.
  const bob = await service.regenerate({ user: { id: 'bob', role: 'user' } });
  assert.deepEqual(bob.regenerated, []);
  assert.equal(bob.remaining, 0);
  assert.deepEqual(calls.regenerated, ['a', 'c']);
});

test('concurrent regeneration requests are serialized so one document converts once', async () => {
  const items = [{ id: 'only', userId: 'alice', title: '课件', missingFonts: ['Calibri'] }];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let active = 0;
  let peak = 0;
  const service = createFontRegeneration({
    limit: 10, scanLimit: 0,
    fontStore: { knownFamilies: async () => new Set([normalizeFontFamily('Calibri')]) },
    coursewareStore: {
      scanMissingFonts: async () => ({ scanned: 0, pending: 0 }),
      readIndex: async () => items,
      regenerate: async id => {
        active++;
        peak = Math.max(peak, active);
        await gate;
        active--;
        items[0].missingFonts = [];
        return { ok: true, id, title: '课件', missingFonts: [] };
      }
    }
  });
  const first = service.regenerate({ user: { id: 'alice', role: 'user' } });
  const second = service.regenerate({ user: { id: 'alice', role: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(peak, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.regenerated.length, 1);
  assert.equal(b.regenerated.length, 0);
  assert.equal(b.remaining, 0);
});
