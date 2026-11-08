const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const multer = require('multer');
const { MAX_FONT_BYTES } = require('./fontStore');
const { createZipArchive, contentDisposition, safeFileName } = require('./fontArchive');

const CONTENT_TYPES = new Map([
  ['.ttf', 'font/ttf'], ['.otf', 'font/otf'], ['.ttc', 'font/collection'],
  ['.otc', 'font/collection'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
  ['.pfa', 'application/x-font-type1'], ['.pfb', 'application/x-font-type1'],
  ['.pcf.gz', 'application/gzip']
]);

function queryValue(value) {
  return typeof value === 'string' ? value : '';
}

function mountFontRoutes(app, { prefix, requireAuth, store, tempRoot, missingState, regenerate }) {
  const upload = multer({ dest: tempRoot, limits: { fileSize: MAX_FONT_BYTES, files: 1, fields: 0 } });
  app.get(`${prefix}/api/fonts`, requireAuth, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const list = await store.list(req.user);
      // Missing-font state must never prevent browsing the installed fonts.
      const state = missingState
        ? await missingState(req.user).catch(error => {
          console.warn('缺少字体统计不可用:', error.message);
          return null;
        })
        : null;
      res.json(state ? { ...list, ...state } : list);
    } catch (error) { next(error); }
  });
  // Download one installed family. A single file is sent as-is; multiple faces
  // (Regular/Bold/Italic or a font collection) are packed into a ZIP so the
  // browser does not have to start one download per style. The client sends a
  // family name and origin only, never a path.
  app.get(`${prefix}/api/fonts/download`, requireAuth, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const family = queryValue(req.query.family);
      const source = queryValue(req.query.source);
      const files = await store.familyFiles(family, source);
      if (!files.length) return res.status(404).json({ error: '未找到该字体文件，请刷新字体列表后重试' });
      const base = safeFileName(family);
      if (files.length === 1) {
        const file = files[0];
        res.setHeader('Content-Type', CONTENT_TYPES.get(file.ext) || 'application/octet-stream');
        res.setHeader('Content-Length', String(file.size));
        res.setHeader('Content-Disposition', contentDisposition(`${base}${file.ext}`, `font${file.ext}`));
        const stream = createReadStream(file.path);
        stream.on('error', error => {
          if (res.headersSent) res.destroy(error); else next(error);
        });
        stream.pipe(res);
        return;
      }
      const entries = files.map((file, index) => ({
        path: file.path,
        name: `${base} - ${safeFileName(file.styles[0], `Style ${index + 1}`)}${file.ext}`
      }));
      const archive = await createZipArchive(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(archive.size));
      res.setHeader('Content-Disposition', contentDisposition(`${base}.zip`, 'fonts.zip'));
      archive.stream.on('error', error => {
        if (res.headersSent) res.destroy(error); else next(error);
      });
      archive.stream.pipe(res);
    } catch (error) { next(error); }
  });
  // Administrators may remove any uploaded font; teachers only the families
  // they uploaded themselves. System fonts are protected in the store.
  app.delete(`${prefix}/api/fonts`, requireAuth, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(await store.removeFamily(queryValue(req.query.family), queryValue(req.query.source), req.user));
    } catch (error) { next(error); }
  });
  if (regenerate) {
    // Called by the admin page after a batch of uploads; re-converts the
    // courseware whose missing fonts were just installed.
    app.post(`${prefix}/api/fonts/regenerate`, requireAuth, async (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        // scope=all is the administrator's explicit "fix every account" action;
        // the regeneration service ignores it for ordinary teachers.
        res.json(await regenerate({
          force: req.query.force === '1',
          scope: req.query.scope === 'all' ? 'all' : 'own',
          user: req.user
        }));
      } catch (error) { next(error); }
    });
  }
  app.post(`${prefix}/api/fonts`, requireAuth, (req, res, next) => {
    upload.single('file')(req, res, async error => {
      try {
        if (error) {
          const tooLarge = error.code === 'LIMIT_FILE_SIZE';
          return res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? '单个字体不能超过 64MB' : '每次请求只能上传一个字体文件' });
        }
        if (!req.file) return res.status(400).json({ error: '请选择字体文件' });
        const result = await store.install(req.file.path, req.file.originalname, req.user);
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (error) { next(error); }
      finally { if (req.file) await fs.rm(req.file.path, { force: true }).catch(() => {}); }
    });
  });
}

module.exports = { mountFontRoutes };
