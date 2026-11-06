const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const yauzl = require('yauzl');
const { mountFontRoutes } = require('./fontHttp');
const { startTestServer } = require('./testSupport');

function readZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const entries = new Map();
      zip.on('error', reject);
      zip.on('end', () => resolve(entries));
      zip.on('entry', entry => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on('data', chunk => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

test('production font routes require login and are available to ordinary teachers', async t => {
  const server = await startTestServer();
  t.after(server.close);
  assert.equal((await fetch(`${server.base}/api/fonts`)).status, 401);
  assert.equal((await fetch(`${server.base}/api/fonts`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${server.base}/api/fonts/regenerate`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${server.base}/api/fonts/download?family=Demo&source=system`)).status, 401);
  const response = await server.api('/fonts');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(Array.isArray(data.items), true);
  assert.equal(Array.isArray(data.missingFonts), true);
  assert.equal(typeof data.pendingRegeneration, 'number');
});

test('administrators receive the site-wide overview and can request an all-account regeneration', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-admin-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = express();
  let seenScope = '';
  mountFontRoutes(app, {
    prefix: '/myclass', tempRoot: root,
    requireAuth: (req, _res, next) => { req.user = { id: 'root', role: 'admin' }; next(); },
    store: { list: async () => ({ supported: true, maxBytes: 64, items: [] }) },
    missingState: async () => ({
      missingFonts: [], missingCourseware: 0, pendingRegeneration: 0, scanPending: 0,
      allMissingFonts: [{ family: 'Lack', coursewareCount: 2, owners: [{ name: '张三', coursewareCount: 1 }] }],
      allMissingCourseware: 2,
      allPendingRegeneration: 1
    }),
    regenerate: async ({ force, scope, user }) => {
      seenScope = scope;
      assert.equal(user.role, 'admin');
      return { supported: true, regenerated: [], failed: [], remaining: 0, force };
    }
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/myclass/api/fonts`;

  const list = await (await fetch(base)).json();
  assert.equal(list.allMissingFonts[0].family, 'Lack');
  assert.equal(list.allMissingCourseware, 2);
  assert.equal(list.allPendingRegeneration, 1);

  const regen = await fetch(`${base}/regenerate?scope=all&force=1`, { method: 'POST' });
  assert.equal(regen.status, 200);
  assert.equal(seenScope, 'all');
});

test('multipart font upload reports installs/duplicates/errors and always removes temporary files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-http-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let count = 0;
  const app = express();
  mountFontRoutes(app, { prefix: '/myclass', tempRoot: root, requireAuth: (_req, _res, next) => next(), store: {
    install: async (file, name) => {
      assert.equal(await fs.readFile(file, 'utf8'), 'test font');
      if (name.endsWith('.exe')) throw Object.assign(new Error('invalid font'), { status: 400 });
      return { duplicate: count++ > 0, faces: [{ family: 'Demo', style: 'Bold' }] };
    }
  } });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/myclass/api/fonts`;
  const upload = async (name, field = 'file') => {
    const body = new FormData();
    body.append(field, new Blob(['test font']), name);
    return fetch(url, { method: 'POST', body });
  };
  const first = await upload('demo.ttf');
  assert.equal(first.status, 201);
  assert.equal((await first.json()).duplicate, false);
  assert.equal((await upload('demo.ttf')).status, 200);
  assert.equal((await upload('bad.exe')).status, 400);
  assert.equal((await upload('demo.ttf', 'unexpected')).status, 400);
  assert.equal((await fetch(url, { method: 'POST' })).status, 400);
  // The response may arrive just before the handler's finally finishes.
  for (let retry = 0; retry < 20 && (await fs.readdir(root)).length; retry++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(await fs.readdir(root), []);
});

test('font downloads stream a single file or ZIP multiple faces with safe names', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-download-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const single = path.join(root, 'single.ttf');
  const regular = path.join(root, 'regular.ttf');
  const bold = path.join(root, 'bold.otf');
  await fs.writeFile(single, 'single-font');
  await fs.writeFile(regular, 'regular-font');
  await fs.writeFile(bold, 'bold-font');
  const family = '思源黑体 CN';
  const app = express();
  mountFontRoutes(app, {
    prefix: '/myclass', tempRoot: root,
    requireAuth: (_req, _res, next) => next(),
    store: {
      familyFiles: async (name, source) => {
        if (source !== 'uploaded') return [];
        if (name === family) return [
          { path: regular, ext: '.ttf', size: 12, styles: ['Regular'] },
          { path: bold, ext: '.otf', size: 9, styles: ['Bold'] }
        ];
        if (name === 'Single') return [{ path: single, ext: '.ttf', size: 11, styles: ['Regular'] }];
        return [];
      }
    }
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/myclass/api/fonts/download`;

  const one = await fetch(`${base}?${new URLSearchParams({ family: 'Single', source: 'uploaded' })}`);
  assert.equal(one.status, 200);
  assert.equal(one.headers.get('cache-control'), 'no-store');
  assert.equal(one.headers.get('content-type'), 'font/ttf');
  assert.equal(one.headers.get('content-length'), '11');
  assert.match(one.headers.get('content-disposition'), /filename="font\.ttf"/);
  assert.equal(decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(one.headers.get('content-disposition'))[1]), 'Single.ttf');
  assert.equal(await one.text(), 'single-font');

  const many = await fetch(`${base}?${new URLSearchParams({ family, source: 'uploaded' })}`);
  assert.equal(many.status, 200);
  assert.equal(many.headers.get('content-type'), 'application/zip');
  const encodedName = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(many.headers.get('content-disposition'))[1]);
  assert.equal(encodedName, `${family}.zip`);
  const archive = Buffer.from(await many.arrayBuffer());
  assert.equal(Number(many.headers.get('content-length')), archive.length);
  const entries = await readZip(archive);
  assert.deepEqual([...entries.keys()].sort(), [`${family} - Bold.otf`, `${family} - Regular.ttf`].sort());
  assert.equal(entries.get(`${family} - Regular.ttf`).toString(), 'regular-font');
  assert.equal(entries.get(`${family} - Bold.otf`).toString(), 'bold-font');

  const missing = await fetch(`${base}?${new URLSearchParams({ family: 'Missing', source: 'uploaded' })}`);
  assert.equal(missing.status, 404);
  assert.match((await missing.json()).error, /未找到/);
});

test('missing-font state is merged into the list and regeneration is exposed as a separate action', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-state-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = express();
  let regenerated = 0;
  let broken = false;
  mountFontRoutes(app, {
    prefix: '/myclass', tempRoot: root,
    requireAuth: (req, _res, next) => { req.user = { id: 'alice', role: 'user' }; next(); },
    store: { list: async () => ({ supported: true, maxBytes: 64, items: [{ family: 'Demo', styles: ['Regular'], source: 'system' }] }) },
    missingState: async user => {
      if (broken) throw new Error('fontconfig unavailable');
      return { missingFonts: [{ family: 'Lack', coursewareCount: 1, titles: ['课件'] }], missingCourseware: 1, pendingRegeneration: 1, checkedUser: user.id };
    },
    regenerate: async ({ force, user }) => {
      regenerated++;
      assert.equal(user.id, 'alice');
      return { supported: true, regenerated: [{ id: 'a', title: '课件' }], failed: [], remaining: 0, force };
    }
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/myclass/api/fonts`;

  const list = await (await fetch(base)).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.missingFonts[0].family, 'Lack');
  assert.equal(list.pendingRegeneration, 1);
  assert.equal(list.checkedUser, 'alice');

  const regen = await fetch(`${base}/regenerate?force=1`, { method: 'POST' });
  assert.equal(regen.status, 200);
  assert.equal(regen.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await regen.json(), {
    supported: true, regenerated: [{ id: 'a', title: '课件' }], failed: [], remaining: 0, force: true
  });
  assert.equal(regenerated, 1);

  broken = true;
  const partial = await fetch(base);
  assert.equal(partial.status, 200);
  assert.equal((await partial.json()).items[0].family, 'Demo');
});
