const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFontStore, normalizeFontStyle } = require('./fontStore');
const { createCoursewareStore } = require('./coursewareStore');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'fonts');
  const file = path.join(directory, 'upload');
  await fs.writeFile(file, Buffer.concat([Buffer.from('00010000', 'hex'), Buffer.alloc(20)]));
  return { directory, root, file };
}

test('font installs validate content, serialize duplicates and preserve revision across restart', async t => {
  const { root, file } = await fixture(t);
  let scans = 0;
  let caches = 0;
  const runner = async (command, args) => {
    if (command === 'fc-scan') { scans++; return '<font><family>Demo &amp; Font,示例字体</family><style>Bold</style></font>'; }
    assert.equal(command, 'fc-cache');
    assert.deepEqual(args, ['-f', root]);
    caches++;
    return '';
  };
  const store = createFontStore({ root, supported: true, runner });
  assert.equal(store.revision(), '');
  const results = await Promise.all([store.install(file, '../name.ttf'), store.install(file, 'same.otf')]);
  // Concurrent installs may reach the serialized queue in either order; only
  // one of them may add a new file and the other must report a duplicate.
  assert.equal(results.filter(result => result.duplicate).length, 1);
  assert.equal(results.filter(result => !result.duplicate).length, 1);
  const first = results.find(result => !result.duplicate);
  assert.equal(first.faces[0].family, 'Demo & Font,示例字体');
  assert.equal(first.faces[0].style, 'Bold');
  assert.equal(scans, 2);
  assert.equal(caches, 2);
  assert.match(store.revision(), /^[a-f0-9]{12}$/);
  const names = await fs.readdir(root);
  assert.equal(names.filter(name => /^[a-f0-9]{64}\./.test(name)).length, 1);
  assert.ok(names.includes('.myclass-fonts.json'));
  const restarted = createFontStore({ root, supported: true, runner });
  await restarted.initialize();
  assert.equal(restarted.revision(), store.revision());
  await assert.rejects(store.install(file, 'fake.exe'), { status: 400 });
  await fs.writeFile(file, 'not a font');
  await assert.rejects(store.install(file, 'fake.ttf'), { status: 400 });
  assert.equal(scans, 2);
});

test('damaged fonts and cache failure never publish an installed font or change revision', async t => {
  const { root, file } = await fixture(t);
  let failScan = true;
  const store = createFontStore({ root, supported: true, runner: async command => {
    if (command === 'fc-scan') {
      if (failScan) throw new Error('damaged');
      return '<font><family>Demo</family><style>Regular</style></font>';
    }
    throw new Error('cache failed');
  } });
  await assert.rejects(store.install(file, 'broken.ttf'), { status: 400 });
  assert.deepEqual(await fs.readdir(root), []);
  failScan = false;
  await assert.rejects(store.install(file, 'valid.ttf'), /cache failed/);
  assert.deepEqual(await fs.readdir(root), []);
  assert.equal(store.revision(), '');
});

test('font styles use one canonical label instead of fontconfig localized aliases', () => {
  assert.equal(normalizeFontStyle('Bold,Negreta,tučné,fed,Fett', '200', '0'), 'Bold');
  assert.equal(normalizeFontStyle('Regular,Normal,obyčejné,Standard', '80', '0'), 'Regular');
  assert.equal(normalizeFontStyle('L,Regular', '50', '0'), 'Light');
  assert.equal(normalizeFontStyle('R,Regular', '80', '0'), 'Regular');
  assert.equal(normalizeFontStyle('Light,Regular', '49.5', '0'), 'Light');
  assert.equal(normalizeFontStyle('SemiCondensed Bold,Bold', '200', '0'), 'SemiCondensed Bold');
  assert.equal(normalizeFontStyle('', '200', '0'), 'Bold');
  assert.equal(normalizeFontStyle('', '80', '0'), 'Regular');
  assert.equal(normalizeFontStyle('Regular', '80', '100'), 'Regular Italic');
  assert.equal(normalizeFontStyle('Italic', '80', '100'), 'Italic');
});

test('font listing groups collection styles, identifies uploads and never exposes filesystem paths', async t => {
  const { root } = await fixture(t);
  const store = createFontStore({ root, supported: true, runner: async () =>
    `<font><file>${root}/a.ttf</file><family>Demo</family><style>Regular</style><weight>80</weight><slant>0</slant></font>` +
    `<font><file>${root}/b.ttf</file><family>Demo</family><style>Bold,Negreta,tučné</style><weight>200</weight><slant>0</slant></font>` +
    '<font><file>/system/fonts/serif.ttc</file><family>Serif</family><style>Regular</style><weight>80</weight><slant>0</slant></font>' +
    '<font><file>/system/fonts/light.ttf</file><family>Serif</family><style>L,Regular</style><weight>50</weight><slant>0</slant></font>' });
  const { items } = await store.list();
  assert.equal(items.length, 2);
  assert.deepEqual(items.find(item => item.source === 'uploaded').styles, ['Bold', 'Regular']);
  assert.deepEqual(items.find(item => item.source === 'system').styles, ['Light', 'Regular']);
  assert.equal(items.find(item => item.source === 'uploaded').fileCount, 2);
  assert.equal(items.find(item => item.source === 'system').fileCount, 2);
  assert.equal(JSON.stringify(items).includes('tučné'), false);
  assert.equal(JSON.stringify(items).includes(root), false);
  const unsupported = createFontStore({ root, supported: false });
  assert.equal((await unsupported.list()).supported, false);
  await assert.rejects(unsupported.install('unused', 'demo.ttf'), { status: 503 });
  await assert.rejects(unsupported.familyFiles('Demo', 'uploaded'), { status: 503 });
});

test('font downloads resolve a listed family to files within the requested origin', async t => {
  const { directory, root } = await fixture(t);
  await fs.mkdir(root, { recursive: true });
  const system = path.join(directory, 'system');
  await fs.mkdir(system, { recursive: true });
  const upload = path.join(root, 'a.ttf');
  const regular = path.join(system, 'regular.otf');
  const bold = path.join(system, 'bold.ttf');
  const collection = path.join(system, 'collection.ttc');
  await Promise.all([upload, regular, bold, collection].map((file, index) =>
    fs.writeFile(file, Buffer.alloc(16 + index, index))));
  const store = createFontStore({ root, supported: true, runner: async () =>
    `<font><file>${upload}</file><family>Demo</family><style>Regular</style></font>` +
    `<font><file>${regular}</file><family>Demo</family><style>Regular</style></font>` +
    `<font><file>${bold}</file><family>Demo</family><style>Bold</style></font>` +
    `<font><file>${collection}</file><family>Serif</family><style>Regular</style></font>` +
    `<font><file>${collection}</file><family>Serif</family><style>Bold</style></font>` });
  const { items } = await store.list();
  assert.equal(items.find(item => item.family === 'Serif').fileCount, 1);

  const uploaded = await store.familyFiles('Demo', 'uploaded');
  assert.deepEqual(uploaded.map(file => file.path), [upload]);
  assert.deepEqual(uploaded[0].styles, ['Regular']);
  assert.equal(uploaded[0].ext, '.ttf');
  assert.equal(uploaded[0].size, 16);

  const installed = await store.familyFiles('Demo', 'system');
  assert.deepEqual(installed.map(file => file.path).sort(), [bold, regular].sort());
  assert.deepEqual(installed.find(file => file.path === bold).styles, ['Bold']);
  assert.equal(installed.find(file => file.path === regular).ext, '.otf');

  // A font collection is one file even though fontconfig reports several faces.
  const serif = await store.familyFiles('Serif', 'system');
  assert.equal(serif.length, 1);
  assert.deepEqual(serif[0].styles, ['Bold', 'Regular']);
  assert.deepEqual(await store.familyFiles('Missing', 'system'), []);
  await assert.rejects(store.familyFiles('Demo', 'elsewhere'), { status: 400 });
  await assert.rejects(store.familyFiles('', 'system'), { status: 400 });
});

test('known font families include fontconfig aliases and refresh after install', async t => {
  const { root, file } = await fixture(t);
  let extra = false;
  const store = createFontStore({ root, supported: true, runner: async command => {
    if (command === 'fc-list') {
      return '<font><file>/system/a.ttf</file><family>Microsoft YaHei,微软雅黑</family><style>Regular</style></font>' +
        (extra ? '<font><file>/system/b.ttf</file><family>@Noto Sans CJK SC</family><style>Regular</style></font>' : '');
    }
    if (command === 'fc-scan') return '<font><family>Demo</family><style>Regular</style></font>';
    return '';
  } });
  let families = await store.knownFamilies();
  assert.equal(families.has('microsoft yahei'), true);
  assert.equal(families.has('微软雅黑'), true);
  assert.equal(families.has('noto sans cjk sc'), false);
  extra = true;
  await store.install(file, 'demo.ttf');
  families = await store.knownFamilies();
  assert.equal(families.has('noto sans cjk sc'), true);
  const unsupported = createFontStore({ root, supported: false });
  assert.equal(await unsupported.knownFamilies(), null);
});

test('uploading a font invalidates Office deduplication for later courseware uploads', async t => {
  const { directory, root, file } = await fixture(t);
  const fonts = createFontStore({ root, supported: true, runner: async command => command === 'fc-scan'
    ? '<font><family>Demo</family><style>Regular</style></font>' : '' });
  let conversions = 0;
  const store = createCoursewareStore({ root: path.join(directory, 'courseware'), prefix: '/myclass',
    officeProfile: () => `expand-animations-v2${fonts.revision() ? `-f${fonts.revision()}` : ''}`,
    convertOfficeToPdf: async (_input, _ext, output) => { conversions++; await fs.writeFile(output, '%PDF-1.4\n'); } });
  const ppt = path.join(directory, 'test.ppt');
  await fs.writeFile(ppt, 'same courseware');
  const first = await store.publish({ path: ppt }, 'test.ppt', 'alice');
  await store.publish({ path: ppt }, 'test.ppt', 'alice');
  assert.equal(conversions, 1);
  await fonts.install(file, 'font.ttf');
  const second = await store.publish({ path: ppt }, 'test.ppt', 'alice');
  assert.equal(conversions, 2);
  assert.notEqual(first.storageKey, second.storageKey);
});
