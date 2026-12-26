const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { AnnotationStore } = require('./annotationStore');
const { extractPptxVideos } = require('./pptxVideos');
const { extractPptxNotes, MAX_NOTE_CHARS, MAX_SLIDES } = require('./pptxNotes');

const OFFICE = new Set(['.ppt', '.pptx', '.doc', '.docx']);
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.avi', '.webm', '.mkv', '.3gp']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);
const HTML = new Set(['.html', '.htm']);
const EXTENSIONS = ['.pdf', '.zip', '.html', '.htm', ...OFFICE, ...VIDEO, ...IMAGE];
// Upper bound for one teacher's edited notes across a whole deck.
const MAX_NOTE_TOTAL_CHARS = 1024 * 1024;

function storageError(status, message) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}

function normalizeLink(url) {
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : ''; }
  catch { return ''; }
}

// Class IDs are UUIDs. Playback progress is kept per teacher and, when a class
// is selected for the lesson, per class as well. An empty key means "no class"
// and keeps the historical shared progress working unchanged.
const CLASS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
function classKey(value) {
  if (value === undefined || value === null || value === '') return '';
  return typeof value === 'string' && CLASS_ID_PATTERN.test(value) ? value : null;
}
function own(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

// One store per server process. All index mutations (including file publication
// and removal) share this queue; readers see either the old or the new index.
function createCoursewareStore({ root, prefix, convertOfficeToPdf, listLimit = 0, officeProfile = () => '',
  detectMissingFonts = null, fontDetectionVersion = 1 }) {
  root = path.resolve(root);
  const indexPath = path.join(root, 'index.json');
  const objectsRoot = path.join(root, '.objects');
  fs.mkdirSync(objectsRoot, { recursive: true });
  const annotations = new AnnotationStore(path.join(root, '.annotations'));
  // Speaker-note edits are personal: each teacher keeps their own copy of a
  // file's notes, so a shared courseware never leaks one teacher's script into
  // another teacher's classroom. The extracted PPTX notes are the shared base.
  const notesRoot = path.join(root, '.notes');
  let writes = Promise.resolve();
  let initialization;
  const preparations = new Map();
  const embeddedJobs = new Map();
  const baseNoteJobs = new Map();
  const pdfPageCountCache = new Map();

  async function readPdfPageCount(filePath) {
    try {
      const bytes = await fs.promises.readFile(filePath);
      const { PDFDocument } = require('pdf-lib');
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      return doc.getPageCount() || 0;
    } catch {
      return 0;
    }
  }

  async function cachedPdfPageCount(item) {
    if (!item || item.linkUrl) return 0;
    const pathname = new URL(item.url || '', 'http://localhost').pathname;
    if (!pathname.toLowerCase().endsWith('.pdf')) return 0;
    const stored = Number(item.pageCount);
    if (Number.isInteger(stored) && stored > 0) return stored;
    const cacheKey = `${item.id}:${item.pageRevision || item.size || 0}`;
    if (pdfPageCountCache.has(cacheKey)) return pdfPageCountCache.get(cacheKey);
    const count = await readPdfPageCount(path.join(root, `${item.id}.pdf`));
    if (count > 0) {
      pdfPageCountCache.set(cacheKey, count);
      if (pdfPageCountCache.size > 512) pdfPageCountCache.delete(pdfPageCountCache.keys().next().value);
    }
    return count;
  }

  // Only identical objects wait for each other. Conversion must never occupy
  // the global metadata transaction queue (and block unrelated tiny uploads).
  async function withObject(key, operation) {
    const previous = preparations.get(key) || Promise.resolve();
    const pending = previous.catch(() => {}).then(operation);
    preparations.set(key, pending);
    try {
      return await pending;
    } finally {
      if (preparations.get(key) === pending) {
        await mutate(async () => {
          if (preparations.get(key) !== pending) return;
          preparations.delete(key);
          const items = await readIndex();
          if (!items.some(item => item.storageKey === key)) {
            await fs.promises.rm(objectDirectory(key), { recursive: true, force: true });
          }
        });
      }
    }
  }

  function mutate(operation) {
    const result = writes.then(operation);
    writes = result.catch(() => {});
    return result;
  }

  function checkId(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) {
      throw storageError(400, '无效课件编号');
    }
  }

  async function readIndex() {
    if (!initialization) {
      initialization = initializeIndex().catch(error => {
        initialization = undefined;
        throw error;
      });
    }
    await initialization;
    return loadIndex();
  }

  async function loadIndex() {
    const items = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
    if (!Array.isArray(items) || items.some(item => !item || typeof item !== 'object' || !item.id || !item.url)) {
      throw new SyntaxError('Invalid courseware index');
    }
    return items;
  }

  async function initializeIndex() {
    try {
      await loadIndex();
    } catch (error) {
      // A corrupt index must never be replaced with an empty one on upload.
      if (error.code !== 'ENOENT') throw error;
      // Compatibility for installations predating index.json. Once an index
      // exists, unindexed files are NOT reintroduced as publicly shared files.
      const items = [];
      for (const entry of await fs.promises.readdir(root, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.pdf')) continue;
        const id = path.basename(entry.name, '.pdf');
        checkId(id);
        const stat = await fs.promises.stat(path.join(root, entry.name));
        items.push({ id, userId: 'legacy', title: id, fileName: entry.name,
          size: stat.size, createdAt: stat.birthtime.toISOString(), url: urlFor(id, '.pdf') });
      }
      // Persist before publishing any new aliases so concurrent readers cannot
      // mistake the first pending upload for a legacy/shared document.
      await saveIndex(items);
    }
  }

  async function saveIndex(items) {
    const temporary = path.join(root, `.index-${crypto.randomUUID()}.tmp`);
    try {
      const handle = await fs.promises.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(items, null, 2), 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.promises.rename(temporary, indexPath);
    } finally {
      await fs.promises.rm(temporary, { force: true });
    }
  }

  function urlFor(id, ext) {
    return `${prefix}/public/courseware/${id}${ext}`;
  }

  function objectDirectory(key) {
    if (!/^[a-f0-9]{64}\.(pdf|zip|html?|pptx?|docx?|mp4|mov|m4v|avi|webm|mkv|3gp|jpe?g|png|gif|webp|bmp)(\.[a-z0-9-]{1,64})?$/.test(key)) {
      throw new Error('Invalid courseware storage key');
    }
    return path.join(objectsRoot, key.slice(0, 2), key);
  }

  async function hashFile(filename) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
    return hash.digest('hex');
  }

  // Office records keep the original next to the generated PDF; derive its
  // location from the stored record so regeneration also works for legacy
  // entries that predate storage keys.
  function officeExtensionFor(item) {
    if (!item || item.linkUrl) return null;
    for (const value of [item.originalUrl, item.fileName, item.url]) {
      if (typeof value !== 'string' || !value) continue;
      let pathname;
      try { pathname = new URL(value, 'http://localhost').pathname; } catch { pathname = value; }
      const ext = path.extname(pathname).toLowerCase();
      if (OFFICE.has(ext)) return ext;
    }
    return null;
  }

  // Re-scan when font detection has never run or the extraction rules changed.
  function needsFontScan(item) {
    return item.missingFonts === undefined || item.fontDetection !== fontDetectionVersion;
  }

  // The object bundle is authoritative, but an alias may outlive a manually
  // pruned object directory; try both before declaring the original missing.
  async function resolveOriginal(item, ext) {
    checkId(item.id);
    const candidates = [];
    if (item.storageKey) candidates.push(path.join(objectDirectory(item.storageKey), `original${ext}`));
    candidates.push(path.join(root, `${item.id}${ext}`));
    for (const candidate of candidates) {
      if (await fs.promises.access(candidate).then(() => true, () => false)) return candidate;
    }
    return null;
  }

  // Detection is advisory: a font we cannot read must never fail an upload.
  async function detectFontsFor(file, ext) {
    if (!detectMissingFonts || !OFFICE.has(ext)) return [];
    try {
      const missing = await detectMissingFonts(file, ext);
      return Array.isArray(missing) ? missing.filter(name => typeof name === 'string' && name.trim()) : [];
    } catch (error) {
      console.warn('课件字体检测失败:', error.message);
      return [];
    }
  }

  // Convert a source file into a content-addressed bundle. Conversion happens
  // in a staging directory so a crash never publishes a half-written object.
  async function buildBundle(sourceFile, ext, bundle) {
    const staging = await fs.promises.mkdtemp(path.join(objectsRoot, '.pending-'));
    try {
      const stagedOriginal = path.join(staging, `original${ext}`);
      await fs.promises.copyFile(sourceFile, stagedOriginal);
      if (OFFICE.has(ext)) {
        const conversion = await convertOfficeToPdf(stagedOriginal, ext, path.join(staging, 'preview.pdf'), crypto.randomUUID());
        if (conversion) await fs.promises.writeFile(path.join(staging, 'conversion.json'), JSON.stringify(conversion));
        if (ext === '.pptx') {
          try { await extractPptxVideos(stagedOriginal, path.join(staging, 'embedded')); }
          catch (error) {
            await fs.promises.rm(path.join(staging, 'embedded'), { recursive: true, force: true });
            console.warn('PPTX video extraction deferred:', error.message);
          }
          // Notes are small: extract eagerly so the first classroom open does not
          // pay for parsing. A failure is only deferred, never fatal to upload.
          try {
            await fs.promises.writeFile(path.join(staging, 'notes.json'), JSON.stringify(await extractPptxNotes(stagedOriginal)));
          } catch (error) {
            await fs.promises.rm(path.join(staging, 'notes.json'), { force: true });
            console.warn('PPTX notes extraction deferred:', error.message);
          }
        }
      }
      await fs.promises.mkdir(path.dirname(bundle), { recursive: true });
      await fs.promises.rename(staging, bundle);
    } finally {
      await fs.promises.rm(staging, { recursive: true, force: true });
    }
  }

  async function linkFile(source, destination) {
    try {
      await fs.promises.link(source, destination);
    } catch (error) {
      // Some network filesystems do not support hard links. Preserve behavior,
      // but such volumes cannot provide the same disk-space savings.
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) throw error;
      await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
    }
  }

  async function publish(file, originalName, userId, uploadRequestId = '') {
    if (uploadRequestId && !/^[a-zA-Z0-9-]{1,80}$/.test(uploadRequestId)) throw storageError(400, '无效上传编号');
    const ext = path.extname(originalName).toLowerCase();
    if (!EXTENSIONS.includes(ext)) {
      throw storageError(400, '仅支持 PDF、PPT、PPTX、DOC、DOCX、ZIP、HTML、图片、视频文件');
    }
    // Stream hashing keeps memory usage bounded even for multi-GB videos.
    const profile = OFFICE.has(ext) ? officeProfile(ext) : '';
    if (profile && !/^[a-z0-9-]{1,64}$/.test(profile)) throw new Error('Invalid Office conversion profile');
    const storageKey = `${await hashFile(file.path)}${ext}${profile ? `.${profile}` : ''}`;
    return withObject(storageKey, async () => {
      await readIndex();
      const bundle = objectDirectory(storageKey);
      const original = path.join(bundle, `original${ext}`);
      const preview = OFFICE.has(ext) ? path.join(bundle, 'preview.pdf') : original;
      let newBundle = false;
      const aliases = [];
      try {
        try {
          await fs.promises.access(bundle);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await buildBundle(file.path, ext, bundle);
          newBundle = true;
        }
        // Check the original already stored in the bundle, so a deduplicated
        // upload reports the same missing fonts as the first one.
        const missingFonts = await detectFontsFor(original, ext);
        return await mutate(async () => {
        const items = await readIndex();
        const existing = uploadRequestId && items.find(item => item.userId === userId && item.uploadRequestId === uploadRequestId);
        if (existing) {
          if (existing.storageKey !== storageKey) throw storageError(409, '上传编号已用于其他文件');
          return existing;
        }
        const originalStat = await fs.promises.stat(original);
        const previewStat = await fs.promises.stat(preview);
        const id = crypto.randomUUID();
        const outputExt = OFFICE.has(ext) ? '.pdf' : ext;
        const result = { id, userId: userId || 'legacy', title: path.basename(originalName, path.extname(originalName)),
          fileName: originalName, size: previewStat.size, createdAt: new Date().toISOString(),
          url: urlFor(id, outputExt), storageKey };
        if (uploadRequestId) result.uploadRequestId = uploadRequestId;
        if (OFFICE.has(ext)) {
          result.missingFonts = missingFonts;
          result.fontDetection = fontDetectionVersion;
          try { result.conversion = JSON.parse(await fs.promises.readFile(path.join(bundle, 'conversion.json'), 'utf8')); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        const output = path.join(root, `${id}${outputExt}`);
        // Record before copying, so a partial fallback copy is cleaned up too.
        aliases.push(output);
        await linkFile(preview, output);
        if (OFFICE.has(ext)) {
          const originalAlias = path.join(root, `${id}${ext}`);
          aliases.push(originalAlias);
          await linkFile(original, originalAlias);
          result.originalUrl = urlFor(id, ext);
          result.originalSize = originalStat.size;
        } else if (ext === '.pdf') {
          result.originalUrl = result.url;
          result.originalSize = originalStat.size;
          const count = await readPdfPageCount(output);
          if (count > 0) result.pageCount = count;
        } else {
          result.downloadOnly = ext === '.zip';
          if (HTML.has(ext)) {
            // 单文件网页课件：大屏以沙箱 iframe 打开，手机只发控制消息
            result.kind = 'html';
            result.htmlUrl = result.url;
            result.originalUrl = result.url;
            result.originalSize = originalStat.size;
          }
          if (VIDEO.has(ext)) result.videoUrl = result.url;
          if (IMAGE.has(ext)) result.imageUrl = result.url;
        }
        await saveIndex([result, ...items]);
        return result;
        });
      } catch (error) {
        for (const alias of aliases) await fs.promises.rm(alias, { force: true });
        if (newBundle) await fs.promises.rm(bundle, { recursive: true, force: true });
        throw error;
      }
    });
  }

  function pinnedAtFor(item, ownerKey) {
    return ownerKey && own(item.pinnedByUser, ownerKey) && typeof item.pinnedByUser[ownerKey] === 'string'
      ? item.pinnedByUser[ownerKey]
      : '';
  }

  async function list(userId, classId = '') {
    const classIdKey = classKey(classId);
    if (classIdKey === null) throw storageError(400, '无效班级');
    const items = (await readIndex())
      .filter(item => !userId || !item.userId || item.userId === 'admin' || item.userId === 'legacy' || item.userId === userId)
      .sort((a, b) => {
        const aPinned = userId ? pinnedAtFor(a, userId) : '';
        const bPinned = userId ? pinnedAtFor(b, userId) : '';
        if (Boolean(aPinned) !== Boolean(bPinned)) return aPinned ? -1 : 1;
        if (aPinned && bPinned && aPinned !== bPinned) return bPinned.localeCompare(aPinned);
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
    const visible = [];
    const { strokeIds: annotatedIds, imageIds: imagedIds, strokeMtime, imageMtime } = await annotations.existingMeta();
    for (const item of items) {
      if (!item.linkUrl) {
        checkId(item.id);
        const ext = path.extname(new URL(item.url, 'http://localhost').pathname).toLowerCase();
        if (!EXTENSIONS.includes(ext)) continue;
        try {
          await fs.promises.access(path.join(root, `${item.id}${ext}`));
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
      }
      const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = item;
      const ownerKey = userId || item.userId;
      const classProgress = classIdKey && own(playbackByClass, ownerKey) && own(playbackByClass[ownerKey], classIdKey)
        ? playbackByClass[ownerKey][classIdKey]
        : null;
      const progress = classIdKey
        ? classProgress
        : (own(playbackByUser, ownerKey) ? playbackByUser[ownerKey] : null);
      const pinnedAt = userId ? pinnedAtFor(item, userId) : '';
      let annotatedPages = (!item.linkUrl && annotatedIds.has(item.id))
        ? await annotations.annotatedPageCount(item.id).catch(() => 0)
        : 0;
      const hasImages = !item.linkUrl && imagedIds.has(item.id);
      if (annotatedPages === 0 && hasImages) {
        const imgs = await readCoursewareImages(item.id).catch(() => []);
        if (imgs.length) annotatedPages = new Set(imgs.map(img => Number(img.page) || 1)).size;
      }
      const sMtime = !item.linkUrl ? (strokeMtime.get(item.id) || 0) : 0;
      const iMtime = !item.linkUrl ? (imageMtime.get(item.id) || 0) : 0;
      const annotationVersion = (sMtime || iMtime) ? `${sMtime}:${iMtime}` : '';
      const pageCount = await cachedPdfPageCount(item);
      visible.push({
        ...publicItem,
        ...(pageCount > 0 ? { pageCount } : {}),
        playbackProgress: progress || null,
        pinned: Boolean(pinnedAt),
        pinnedAt: pinnedAt || null,
        annotatedPages,
        ...(annotationVersion ? { annotationVersion } : {})
      });
      if (listLimit > 0 && visible.length >= listLimit) break;
    }
    return visible;
  }

  function canEdit(item, userId) {
    return userId === null || !item.userId || item.userId === userId;
  }

  function remember(item) {
    return mutate(async () => {
      const items = await readIndex();
      const existing = item.uploadRequestId && items.find(entry => entry.userId === item.userId && entry.uploadRequestId === item.uploadRequestId);
      if (existing) {
        if (existing.linkUrl !== item.linkUrl) throw storageError(409, '上传编号已用于其他链接');
        return existing;
      }
      // Serialize URL deduplication with publication, including simultaneous phones.
      const link = normalizeLink(item.linkUrl);
      const savedLink = link && items.find(entry => entry.userId === item.userId && normalizeLink(entry.linkUrl) === link);
      if (savedLink) return savedLink;
      await saveIndex([item, ...items.filter(existing => existing.id !== item.id)]);
      return item;
    });
  }

  async function hasLink(userId, url) {
    const link = normalizeLink(url);
    if (!link) throw storageError(400, '仅支持有效的 http/https 链接');
    // Do not use list(): it may be capped by COURSEWARE_LIST_LIMIT.
    return (await readIndex()).some(item => item.userId === userId && normalizeLink(item.linkUrl) === link);
  }

  function remove(id, userId) {
    checkId(id);
    return mutate(async () => {
      const items = await readIndex();
      const item = items.find(entry => entry.id === id);
      if (!item || !canEdit(item, userId)) return false;
      const remaining = items.filter(entry => entry.id !== id);
      // Commit metadata first: a failed index write leaves all files intact.
      // If interrupted afterwards, leftover files stay unlisted, never shared.
      await saveIndex(remaining);
      await annotations.remove(id);
      await fs.promises.rm(coursewareImagesFile(id), { force: true });
      await fs.promises.rm(coursewareImagesDir(id), { recursive: true, force: true });
      await fs.promises.rm(path.join(notesRoot, id), { recursive: true, force: true });
      await fs.promises.rm(path.join(notesRoot, `${id}.base.json`), { force: true });
      // Wait for an in-progress lazy extraction before removing the last copy.
      await embeddedJobs.get(item.storageKey || item.id)?.catch(() => {});
      await fs.promises.rm(path.join(root, '.embedded', id), { recursive: true, force: true });
      await fs.promises.rm(insertedVideosDir(id), { recursive: true, force: true });
      if (!item.linkUrl) {
        for (const ext of EXTENSIONS) await fs.promises.rm(path.join(root, `${id}${ext}`), { force: true });
        if (item.storageKey && !preparations.has(item.storageKey) && !remaining.some(entry => entry.storageKey === item.storageKey)) {
          await fs.promises.rm(objectDirectory(item.storageKey), { recursive: true, force: true });
        }
      }
      return true;
    });
  }

  function rename(id, title, userId) {
    checkId(id);
    return mutate(async () => {
      const items = await readIndex();
      const item = items.find(entry => entry.id === id);
      if (!item || !canEdit(item, userId)) return false;
      item.title = title;
      await saveIndex(items);
      return true;
    });
  }

  function setPinned(id, userId, pinned) {
    checkId(id);
    checkUserId(userId);
    const next = pinned === true;
    return mutate(async () => {
      const items = await readIndex();
      const item = items.find(entry => entry.id === id);
      if (!item) return null;
      const pinnedAt = next ? new Date().toISOString() : null;
      if (next) {
        if (!item.pinnedByUser || typeof item.pinnedByUser !== 'object') item.pinnedByUser = {};
        item.pinnedByUser[userId] = pinnedAt;
      } else if (item.pinnedByUser && own(item.pinnedByUser, userId)) {
        delete item.pinnedByUser[userId];
        if (!Object.keys(item.pinnedByUser).length) delete item.pinnedByUser;
      }
      await saveIndex(items);
      return { id: item.id, pinned: next, pinnedAt };
    });
  }

  // Existing courseware was published before font detection existed. Inspect a
  // bounded batch of Office originals per call; the admin page refreshes the
  // font list, which lets the rest finish on later requests without blocking.
  async function scanMissingFonts(limit = 20) {
    if (!detectMissingFonts) return { scanned: 0, pending: 0 };
    const pendingItems = (await readIndex())
      .filter(item => officeExtensionFor(item) && needsFontScan(item));
    const updates = [];
    for (const item of pendingItems.slice(0, Math.max(0, Math.trunc(limit)))) {
      const ext = officeExtensionFor(item);
      try {
        const source = await resolveOriginal(item, ext);
        // A record whose original is gone cannot be checked or regenerated;
        // record an empty list so it does not consume the scan budget forever.
        const missing = source ? (await detectMissingFonts(source, ext)) || [] : [];
        updates.push({ id: item.id, missing });
      } catch (error) {
        // Keep missingFonts undefined so a later font-page refresh retries a
        // transient read failure instead of silently claiming "nothing missing".
        console.warn('课件字体检测失败:', error.message);
      }
    }
    if (updates.length) {
      await mutate(async () => {
        const items = await readIndex();
        const at = new Date().toISOString();
        for (const update of updates) {
          const current = items.find(entry => entry.id === update.id);
          if (!current || !needsFontScan(current)) continue;
          current.missingFonts = update.missing;
          current.fontDetection = fontDetectionVersion;
          current.fontsScannedAt = at;
        }
        await saveIndex(items);
      });
    }
    const pending = (await readIndex()).filter(item => officeExtensionFor(item) && needsFontScan(item)).length;
    return { scanned: updates.length, pending };
  }

  // Re-convert an Office original after its missing fonts were installed. The
  // public URL and record ID stay stable; only the cached PDF object changes.
  async function regenerate(id) {
    checkId(id);
    const snapshot = await readIndex();
    const item = snapshot.find(entry => entry.id === id);
    if (!item) return null;
    const title = item.title || item.fileName || item.id;
    const ext = officeExtensionFor(item);
    if (!ext) return null;

    const fail = async message => {
      await mutate(async () => {
        const items = await readIndex();
        const current = items.find(entry => entry.id === id);
        if (!current) return;
        current.regenerateError = message;
        current.regenerateErrorAt = new Date().toISOString();
        await saveIndex(items);
      }).catch(() => {});
      return { ok: false, id, title, error: message };
    };

    try {
      const previousKey = item.storageKey || '';
      const source = await resolveOriginal(item, ext);
      if (!source) return fail('原始课件文件不存在，无法重新生成');
      const profile = officeProfile(ext);
      const storageKey = `${await hashFile(source)}${ext}${profile ? `.${profile}` : ''}`;
      const result = await withObject(storageKey, async () => {
        const bundle = objectDirectory(storageKey);
        let newBundle = false;
        try {
          if (previousKey !== storageKey) {
            try {
              await fs.promises.access(bundle);
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              await buildBundle(source, ext, bundle);
              newBundle = true;
            }
          }
          const missingFonts = await detectFontsFor(path.join(bundle, `original${ext}`), ext);
          const preview = path.join(bundle, 'preview.pdf');
          const previewStat = await fs.promises.stat(preview);
          let conversion;
          try { conversion = JSON.parse(await fs.promises.readFile(path.join(bundle, 'conversion.json'), 'utf8')); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          return await mutate(async () => {
            const items = await readIndex();
            const current = items.find(entry => entry.id === id);
            if (!current) throw storageError(404, '课件不存在');
            const alias = path.join(root, `${id}.pdf`);
            const temporary = path.join(root, `.${id}-${crypto.randomUUID()}.pdf`);
            const previousPreview = previousKey ? path.join(objectDirectory(previousKey), 'preview.pdf') : '';
            let replacedAlias = false;
            try {
              await linkFile(preview, temporary);
              await fs.promises.rename(temporary, alias);
              replacedAlias = true;
              current.storageKey = storageKey;
              current.size = previewStat.size;
              current.missingFonts = missingFonts;
              current.fontDetection = fontDetectionVersion;
              current.regeneratedAt = new Date().toISOString();
              if (conversion) current.conversion = conversion;
              else delete current.conversion;
              delete current.regenerateError;
              delete current.regenerateErrorAt;
              await saveIndex(items);
              return { ok: true, id, title: current.title || title, missingFonts, storageKey };
            } catch (error) {
              // The index still points at the old object; put its PDF back.
              if (replacedAlias && previousPreview) {
                const restore = path.join(root, `.${id}-${crypto.randomUUID()}.pdf`);
                try {
                  await linkFile(previousPreview, restore);
                  await fs.promises.rename(restore, alias);
                } catch { /* keep whatever preview is already published */ }
                finally { await fs.promises.rm(restore, { force: true }); }
              }
              throw error;
            } finally {
              await fs.promises.rm(temporary, { force: true });
            }
          });
        } catch (error) {
          if (newBundle) await fs.promises.rm(bundle, { recursive: true, force: true });
          throw error;
        }
      });
      // Only reclaim the superseded object once no record references it.
      if (previousKey && previousKey !== storageKey && !preparations.has(previousKey)) {
        await mutate(async () => {
          const items = await readIndex();
          if (!items.some(entry => entry.storageKey === previousKey)) {
            await fs.promises.rm(objectDirectory(previousKey), { recursive: true, force: true });
          }
        }).catch(error => console.warn('旧课件缓存清理失败:', error.message));
      }
      return result;
    } catch (error) {
      return fail(error.publicMessage || error.message || '重新生成课件失败');
    }
  }

  function savePlayback(userId, url, page, pageCount, classId = '') {
    const classIdKey = classKey(classId);
    if (!userId || classIdKey === null || !Number.isInteger(page) || !Number.isInteger(pageCount) ||
        page < 1 || pageCount < page || pageCount > 100000) return Promise.resolve(false);
    return mutate(async () => {
      const items = await readIndex();
      let pathname;
      try { pathname = new URL(url, 'http://local').pathname; } catch { return false; }
      const item = items.find(entry => entry.url === pathname);
      if (!item || (item.userId && !['admin', 'legacy', userId].includes(item.userId))) return false;
      const progress = { page, pageCount, updatedAt: new Date().toISOString() };
      if (classIdKey) {
        const byClass = { ...(item.playbackByClass || {}) };
        const userClasses = { ...(own(byClass, userId) ? byClass[userId] : {}) };
        const previous = own(userClasses, classIdKey) ? userClasses[classIdKey] : null;
        if (previous?.page === page && previous.pageCount === pageCount) return true;
        Object.defineProperty(userClasses, classIdKey,
          { value: progress, enumerable: true, configurable: true, writable: true });
        Object.defineProperty(byClass, userId,
          { value: userClasses, enumerable: true, configurable: true, writable: true });
        item.playbackByClass = byClass;
      } else {
        const previous = own(item.playbackByUser, userId) ? item.playbackByUser[userId] : null;
        if (previous?.page === page && previous.pageCount === pageCount) return true;
        item.playbackByUser = { ...(item.playbackByUser || {}) };
        Object.defineProperty(item.playbackByUser, userId,
          { value: progress, enumerable: true, configurable: true, writable: true });
      }
      // Keep retries inside the mutation queue: an older retry must never
      // overwrite a more recent page or another teacher's progress.
      for (let attempt = 0; ; attempt++) {
        try { await saveIndex(items); break; }
        catch (error) {
          if (attempt >= 2) throw error;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      }
      return true;
    });
  }

  // A deleted class must not leave progress behind for a class id that will
  // never be selectable again. Only the owning teacher's entries are touched.
  function removeClassPlayback(userId, classId) {
    const classIdKey = classKey(classId);
    if (!userId || !classIdKey) return Promise.resolve(false);
    return mutate(async () => {
      const items = await readIndex();
      let changed = false;
      for (const item of items) {
        if (!own(item.playbackByClass, userId)) continue;
        const userClasses = item.playbackByClass[userId];
        if (!own(userClasses, classIdKey)) continue;
        delete userClasses[classIdKey];
        changed = true;
        if (!Object.keys(userClasses).length) {
          delete item.playbackByClass[userId];
          if (!Object.keys(item.playbackByClass).length) delete item.playbackByClass;
        }
      }
      if (changed) await saveIndex(items);
      return changed;
    });
  }

  async function removeOwner(userId) {
    checkUserId(userId);
    const owned = await mutate(async () => (await readIndex()).filter(item => item.userId === userId));
    for (const item of owned) await remove(item.id, userId);
    await mutate(async () => {
      const items = await readIndex();
      for (const item of items) {
        if (item.playbackByUser) delete item.playbackByUser[userId];
        if (item.playbackByClass) delete item.playbackByClass[userId];
        if (item.pinnedByUser) delete item.pinnedByUser[userId];
        await fs.promises.rm(overridesFile(item.id, userId), { force: true });
      }
      await saveIndex(items);
    });
  }

  // File IDs, not titles or content hashes, own notes. Copies belonging to
  // different teachers therefore never inherit each other's handwriting.
  function fileNotes(userId, url, message, role) {
    return mutate(async () => {
      let pathname;
      try { pathname = new URL(url, 'http://local').pathname; } catch { return null; }
      const item = (await readIndex()).find(entry => entry.url === pathname);
      if (!userId || !item || item.linkUrl || !/\.(pdf|jpe?g|png|gif|webp|bmp)$/i.test(pathname) ||
          (item.userId && !['admin', 'legacy', userId].includes(item.userId))) return null;
      const notes = message ? await annotations.apply(item.id, message, role) : await annotations.load(item.id);
      if (message) return true;
      const pageImages = await readCoursewareImages(item.id);
      return JSON.parse(JSON.stringify({
        strokes: notes.strokes,
        active: [...notes.active.values()],
        ...(Object.values(notes.cleared).some(history => history.length) ? { cleared: notes.cleared } : {}),
        ...(pageImages.length ? { images: pageImages } : {})
      }));
    });
  }

  const INSERTED_VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.wmv', '.avi', '.mpeg', '.mpg', '.3gp']);
  const insertedVideosDir = id => path.join(root, '.inserted-videos', id);
  const insertedVideosFile = id => path.join(insertedVideosDir(id), 'videos.json');

  function slideForPage(item, page) {
    const p = Number(page);
    if (!Number.isInteger(p) || p < 1) return 1;
    const statePages = item?.conversion?.statePages;
    if (Array.isArray(statePages) && statePages.length >= p) {
      const mapped = Number(statePages[p - 1]);
      if (Number.isInteger(mapped) && mapped >= 1) return mapped;
    }
    return p;
  }

  async function readInsertedVideos(id) {
    checkId(id);
    try {
      const raw = JSON.parse(await fs.promises.readFile(insertedVideosFile(id), 'utf8'));
      const list = Array.isArray(raw?.videos) ? raw.videos : [];
      return list.filter(v =>
        v && typeof v === 'object'
        && typeof v.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v.id)
        && typeof v.file === 'string' && /^[a-zA-Z0-9._-]{1,120}$/.test(v.file)
        && Number.isInteger(Number(v.slide)) && Number(v.slide) >= 1
      ).map(v => ({
        id: v.id,
        slide: Number(v.slide),
        file: v.file,
        title: String(v.title || '').trim() || `第 ${Number(v.slide)} 页视频`,
        size: Number(v.size) || 0,
        createdAt: v.createdAt || ''
      }));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      return [];
    }
  }

  async function writeInsertedVideos(id, videos) {
    const dir = insertedVideosDir(id);
    const target = insertedVideosFile(id);
    if (!videos.length) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      return;
    }
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, videos }), { mode: 0o600 });
    await fs.promises.rename(tmp, target);
    const keepFiles = new Set(['videos.json', ...videos.map(v => v.file)]);
    try {
      for (const name of await fs.promises.readdir(dir)) {
        if (!keepFiles.has(name)) await fs.promises.rm(path.join(dir, name), { force: true });
      }
    } catch { /* ignore */ }
  }

  async function remapInsertedVideos(id, slideMapper) {
    const existing = await readInsertedVideos(id);
    if (!existing.length) return;
    const kept = [];
    for (const v of existing) {
      const nextSlide = slideMapper(Number(v.slide) || 1);
      if (!Number.isInteger(nextSlide) || nextSlide < 1) continue;
      kept.push({ ...v, slide: nextSlide });
    }
    await writeInsertedVideos(id, kept);
  }

  async function embeddedVideos(item) {
    if (!item?.id || item.linkUrl) return { directory: '', videos: [] };
    checkId(item.id);
    let pptxDir = '';
    let pptxEntries = [];
    if (item.originalUrl?.endsWith('.pptx')) {
      pptxDir = item.storageKey ? path.join(objectDirectory(item.storageKey), 'embedded') : path.join(root, '.embedded', item.id);
      const key = item.storageKey || item.id;
      let task = embeddedJobs.get(key);
      if (!task) {
        task = (async () => {
          try { return JSON.parse(await fs.promises.readFile(path.join(pptxDir, 'videos.json'), 'utf8')); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          await fs.promises.mkdir(path.dirname(pptxDir), { recursive: true });
          const staging = await fs.promises.mkdtemp(path.join(path.dirname(pptxDir), '.videos-'));
          try {
            const videos = await extractPptxVideos(path.join(root, `${item.id}.pptx`), staging);
            await fs.promises.rename(staging, pptxDir);
            return videos;
          } finally { await fs.promises.rm(staging, { recursive: true, force: true }); }
        })();
        embeddedJobs.set(key, task);
      }
      try {
        const extracted = await task;
        pptxEntries = (Array.isArray(extracted) ? extracted : []).map(video => ({
          ...video,
          source: 'pptx',
          filePath: path.join(pptxDir, video.file)
        }));
      } finally { if (embeddedJobs.get(key) === task) embeddedJobs.delete(key); }
    }
    const insDir = insertedVideosDir(item.id);
    const inserted = await readInsertedVideos(item.id);
    const insertedEntries = inserted.map(video => ({
      ...video,
      source: 'inserted',
      filePath: path.join(insDir, video.file)
    }));
    const combined = [...pptxEntries, ...insertedEntries];
    return {
      directory: pptxDir || insDir,
      videos: combined.map((video, index) => ({
        ...video,
        index,
        url: `${prefix}/public/courseware/${item.id}.video/${index}`
      }))
    };
  }

  async function addInsertedVideo(item, { page = 1, title = '', filePath = '', fileName = '' } = {}) {
    if (!item || item.linkUrl) throw storageError(400, '该课件不支持插入视频');
    const pathname = new URL(item.url, 'http://localhost').pathname;
    if (!pathname.toLowerCase().endsWith('.pdf')) throw storageError(400, '仅 PDF 课件支持插入视频，可先点「插入页」升级为 PDF');
    checkId(item.id);
    const pageNum = Number(page);
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 100000) throw storageError(400, '页码无效');
    if (!filePath) throw storageError(400, '缺少视频文件');
    const stat = await fs.promises.stat(filePath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0) throw storageError(400, '视频文件无效');
    if (stat.size > 1024 ** 3) throw storageError(413, '单个视频文件过大');
    const rawExt = path.extname(String(fileName || filePath || '')).toLowerCase();
    const ext = INSERTED_VIDEO_EXTS.has(rawExt) ? rawExt : '.mp4';
    const slide = slideForPage(item, pageNum);
    const stemTitle = path.basename(String(fileName || ''), path.extname(String(fileName || ''))).trim();
    const cleanTitle = String(title || stemTitle || `第 ${slide} 页微课`)
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 80) || `第 ${slide} 页微课`;

    const added = await mutate(async () => {
      const existing = await readInsertedVideos(item.id);
      if (existing.length >= 100) throw storageError(400, '该课件插入视频数量已达上限');
      const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
      const destFile = `${videoId}${ext}`;
      const dir = insertedVideosDir(item.id);
      await fs.promises.mkdir(dir, { recursive: true });
      const destPath = path.join(dir, destFile);
      await fs.promises.copyFile(filePath, destPath);
      const entry = {
        id: videoId,
        slide,
        file: destFile,
        title: cleanTitle,
        size: stat.size,
        createdAt: new Date().toISOString()
      };
      await writeInsertedVideos(item.id, [...existing, entry]);
      return entry;
    });

    const { videos } = await embeddedVideos(item);
    const publicVideos = videos.map(({ file, filePath: _fp, ...rest }) => rest);
    const publicAdded = publicVideos.find(v => v.id === added.id) || null;
    return { video: publicAdded, videos: publicVideos };
  }

  async function removeInsertedVideo(item, videoId) {
    if (!item?.id || item.linkUrl) throw storageError(400, '该课件不支持视频管理');
    checkId(item.id);
    const cleanId = String(videoId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(cleanId)) throw storageError(400, '视频编号无效');
    const removed = await mutate(async () => {
      const existing = await readInsertedVideos(item.id);
      const next = existing.filter(v => v.id !== cleanId);
      if (next.length === existing.length) throw storageError(404, '未找到该插入视频');
      await writeInsertedVideos(item.id, next);
      return true;
    });
    const { videos } = await embeddedVideos(item);
    const publicVideos = videos.map(({ file, filePath: _fp, ...rest }) => rest);
    return { removed, videos: publicVideos };
  }

  // -- 演讲者备注 ---------------------------------------------------------
  // Notes belong to a slide, not to a PDF page: after animation expansion one
  // slide can own several pages, and every page shows the same note.
  // The PPTX is the shared base; each teacher's edits are stored per user so a
  // shared courseware never hands one teacher's script to another teacher.

  function checkUserId(userId) {
    if (typeof userId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(userId)) throw storageError(400, '无效用户');
    return userId;
  }

  function notesSupported(item) {
    if (!item || item.linkUrl) return false;
    return (typeof item.originalUrl === 'string' && item.originalUrl.endsWith('.pptx'))
      || (typeof item.url === 'string' && /\.pdf(?:[?#]|$)/i.test(item.url));
  }

  function normalizeNotes(value) {
    if (!Array.isArray(value)) return [];
    const notes = [];
    for (const note of value) {
      const slide = Number(note?.slide);
      const text = typeof note?.text === 'string' ? note.text.trim().slice(0, MAX_NOTE_CHARS) : '';
      if (Number.isInteger(slide) && slide >= 1 && slide <= MAX_SLIDES && text) notes.push({ slide, text });
    }
    return notes;
  }

  function overridesFile(id, userId) {
    checkId(id);
    checkUserId(userId);
    return path.join(notesRoot, id, `${userId}.json`);
  }

  async function readOverrides(id, userId) {
    let raw;
    try { raw = await fs.promises.readFile(overridesFile(id, userId), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    const slides = JSON.parse(raw)?.slides;
    if (!slides || typeof slides !== 'object') return {};
    const overrides = {};
    for (const [key, value] of Object.entries(slides)) {
      const slide = Number(key);
      if (Number.isInteger(slide) && slide >= 1 && slide <= MAX_SLIDES && typeof value === 'string') {
        overrides[slide] = value.slice(0, MAX_NOTE_CHARS);
      }
    }
    return overrides;
  }

  async function baseNotes(item) {
    if (typeof item?.originalUrl !== 'string' || !item.originalUrl.endsWith('.pptx')) return [];
    checkId(item.id);
    const bundle = item.storageKey ? objectDirectory(item.storageKey) : null;
    const bundleFile = bundle ? path.join(bundle, 'notes.json') : '';
    const legacyFile = path.join(notesRoot, `${item.id}.base.json`);
    for (const file of [bundleFile, legacyFile]) {
      if (!file) continue;
      try { return normalizeNotes(JSON.parse(await fs.promises.readFile(file, 'utf8'))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // Courseware published before notes existed: extract on first use, exactly
    // like embedded videos, so old files do not require a re-upload.
    const key = item.storageKey || item.id;
    let job = baseNoteJobs.get(key);
    if (!job) {
      job = (async () => {
        const source = await resolveOriginal(item, '.pptx');
        if (!source) return [];
        const notes = normalizeNotes(await extractPptxNotes(source));
        const inBundle = bundle && await fs.promises.access(bundle).then(() => true, () => false);
        const directory = inBundle ? bundle : notesRoot;
        await fs.promises.mkdir(directory, { recursive: true });
        await fs.promises.writeFile(inBundle ? bundleFile : legacyFile, JSON.stringify(notes));
        return notes;
      })();
      baseNoteJobs.set(key, job);
    }
    try { return await job; }
    finally { if (baseNoteJobs.get(key) === job) baseNoteJobs.delete(key); }
  }

  async function notes(item, userId) {
    const merged = new Map((await baseNotes(item)).map(note => [note.slide, note.text]));
    for (const [slide, text] of Object.entries(await readOverrides(item.id, userId))) merged.set(Number(slide), text);
    return [...merged.entries()].filter(([, text]) => text.trim())
      .sort((a, b) => a[0] - b[0]).map(([slide, text]) => ({ slide, text }));
  }

  // An empty text intentionally masks the note baked into the PPTX instead of
  // deleting the override, otherwise "clear" would bring the original back.
  function saveNote(item, userId, slide, text) {
    return Promise.resolve().then(() => {
      checkId(item.id);
      checkUserId(userId);
      if (!Number.isInteger(slide) || slide < 1 || slide > MAX_SLIDES) throw storageError(400, '无效页码');
      if (typeof text !== 'string' || text.length > MAX_NOTE_CHARS) throw storageError(400, '备注过长');
      const value = text.replace(/\r\n?/g, '\n').trim();
      return mutate(async () => {
        const overrides = await readOverrides(item.id, userId);
        overrides[slide] = value;
        let total = 0;
        for (const note of Object.values(overrides)) total += note.length;
        if (total > MAX_NOTE_TOTAL_CHARS) throw storageError(400, '备注总长度超出限制');
        const file = overridesFile(item.id, userId);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        const temporary = `${file}.${crypto.randomUUID()}.tmp`;
        try {
          await fs.promises.writeFile(temporary, JSON.stringify({ version: 1, slides: overrides, updatedAt: new Date().toISOString() }));
          await fs.promises.rename(temporary, file);
        } finally { await fs.promises.rm(temporary, { force: true }); }
        return { slide, text: value };
      });
    });
  }

  // 课件页面插入图片（按课件 + 页码保存归一化坐标，二进制文件落盘供预览与上课大屏读取）
  function coursewareImagesFile(id) {
    checkId(id);
    return path.join(root, '.annotations', `${id}.images.json`);
  }

  function coursewareImagesDir(id) {
    checkId(id);
    return path.join(root, '.annotations', `${id}.imgs`);
  }

  function coursewareImageFile(id, fileName) {
    checkId(id);
    if (typeof fileName !== 'string' || !/^[a-zA-Z0-9_-]{1,80}\.(?:jpg|png|webp)$/.test(fileName)) return null;
    return path.join(coursewareImagesDir(id), fileName);
  }

  async function readCoursewareImages(id) {
    try {
      const raw = JSON.parse(await fs.promises.readFile(coursewareImagesFile(id), 'utf8'));
      const list = Array.isArray(raw?.images) ? raw.images : [];
      return list
        .filter(img => img && typeof img.file === 'string' && /^[a-zA-Z0-9_-]{1,80}\.(?:jpg|png|webp)$/.test(img.file))
        .map(img => ({
          id: String(img.id || img.file),
          page: Number(img.page) || 1,
          x: Number(img.x) || 0,
          y: Number(img.y) || 0,
          w: Number(img.w) || 0.4,
          h: Number(img.h) || 0.4,
          file: img.file,
          url: `${prefix}/public/courseware/${id}.img/${img.file}`
        }));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function saveCoursewareImages(item, page, pageImages) {
    if (!item || item.linkUrl || !/\.(pdf|jpe?g|png|gif|webp|bmp)(?:[?#]|$)/i.test(item.url || '')) {
      throw storageError(400, '该课件不支持插入图片');
    }
    checkId(item.id);
    const pageNum = Number(page);
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 100000) throw storageError(400, '页码无效');
    if (!Array.isArray(pageImages) || pageImages.length > 20) throw storageError(400, '单页图片数量超出限制');
    return mutate(async () => {
      const existing = await readCoursewareImages(item.id);
      const others = existing.filter(img => img.page !== pageNum);
      const existingByFile = new Map(existing.map(img => [img.file, img]));
      const dir = coursewareImagesDir(item.id);
      const nextForPage = [];
      for (const raw of pageImages) {
        const x = Number(raw?.x), y = Number(raw?.y), w = Number(raw?.w), h = Number(raw?.h);
        if (![x, y, w, h].every(Number.isFinite) || w < 0.01 || h < 0.01 || w > 4 || h > 4 || x < -2 || y < -2 || x > 3 || y > 3) {
          throw storageError(400, '图片位置或尺寸无效');
        }
        const safeId = (typeof raw?.id === 'string' ? raw.id.replace(/[^a-zA-Z0-9_-]/g, '') : '').slice(0, 64)
          || `img_${crypto.randomBytes(6).toString('hex')}`;
        let fileName = typeof raw?.file === 'string' && existingByFile.has(raw.file) ? raw.file : '';
        if (!fileName && typeof raw?.url === 'string') {
          const matched = raw.url.match(/\/([a-zA-Z0-9_-]{1,80}\.(?:jpg|png|webp))(?:[?#]|$)/);
          if (matched && existingByFile.has(matched[1])) fileName = matched[1];
        }
        if (typeof raw?.dataUrl === 'string' && raw.dataUrl.length > 0) {
          const m = raw.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
          if (!m || raw.dataUrl.length > 8 * 1024 * 1024) throw storageError(400, '图片格式无效或过大');
          const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
          const buf = Buffer.from(m[2], 'base64');
          if (!buf.length || buf.length > 6 * 1024 * 1024) throw storageError(400, '图片内容过大');
          await fs.promises.mkdir(dir, { recursive: true });
          fileName = `${safeId}_${crypto.randomBytes(3).toString('hex')}.${ext}`;
          await fs.promises.writeFile(path.join(dir, fileName), buf, { mode: 0o600 });
        }
        if (!fileName) throw storageError(400, '缺少图片数据');
        nextForPage.push({
          id: safeId,
          page: pageNum,
          x: Math.round(x * 10000) / 10000,
          y: Math.round(y * 10000) / 10000,
          w: Math.round(w * 10000) / 10000,
          h: Math.round(h * 10000) / 10000,
          file: fileName
        });
      }
      const combined = [
        ...others.map(({ id, page: p, x, y, w, h, file }) => ({ id, page: p, x, y, w, h, file })),
        ...nextForPage
      ];
      if (combined.length > 200) throw storageError(400, '该课件插入图片总数超出限制');
      const target = coursewareImagesFile(item.id);
      if (combined.length === 0) {
        await fs.promises.rm(target, { force: true });
        await fs.promises.rm(dir, { recursive: true, force: true });
      } else {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, images: combined }), { mode: 0o600 });
        await fs.promises.rename(tmp, target);
        const keepFiles = new Set(combined.map(img => img.file));
        try {
          for (const name of await fs.promises.readdir(dir)) {
            if (!keepFiles.has(name)) await fs.promises.rm(path.join(dir, name), { force: true });
          }
        } catch { /* ignore */ }
      }
      return {
        page: pageNum,
        images: nextForPage.map(img => ({ ...img, url: `${prefix}/public/courseware/${item.id}.img/${img.file}` }))
      };
    });
  }

  async function remapCoursewareImages(id, mapper) {
    const existing = await readCoursewareImages(id);
    if (!existing.length) return;
    const kept = [];
    for (const img of existing) {
      const nextPage = mapper(Number(img.page) || 1);
      if (!Number.isInteger(nextPage) || nextPage < 1) continue;
      kept.push({ id: img.id, page: nextPage, x: img.x, y: img.y, w: img.w, h: img.h, file: img.file });
    }
    const target = coursewareImagesFile(id);
    const dir = coursewareImagesDir(id);
    if (!kept.length) {
      await fs.promises.rm(target, { force: true });
      await fs.promises.rm(dir, { recursive: true, force: true });
      return;
    }
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, images: kept }), { mode: 0o600 });
    await fs.promises.rename(tmp, target);
    const keepFiles = new Set(kept.map(i => i.file));
    try {
      for (const name of await fs.promises.readdir(dir)) {
        if (!keepFiles.has(name)) await fs.promises.rm(path.join(dir, name), { force: true });
      }
    } catch { /* ignore */ }
  }

  async function remapNoteOverrides(id, mapper) {
    const dir = path.join(notesRoot, id);
    let files;
    try { files = await fs.promises.readdir(dir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of files) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(dir, name);
      try {
        const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        const slides = raw?.slides;
        if (!slides || typeof slides !== 'object') continue;
        const nextSlides = {};
        for (const [k, v] of Object.entries(slides)) {
          const next = mapper(Number(k));
          if (Number.isInteger(next) && next >= 1) nextSlides[next] = v;
        }
        const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, slides: nextSlides, updatedAt: new Date().toISOString() }));
        await fs.promises.rename(tmp, file);
      } catch { /* ignore individual corrupted note */ }
    }
  }

  function decodeDataUrlImage(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) return null;
    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
    if (!m || dataUrl.length > 14 * 1024 * 1024) throw storageError(400, '页面图片格式无效或过大');
    return Uint8Array.from(Buffer.from(m[2], 'base64'));
  }

  // pdf-lib 的 JpegEmbedder 会直接用 new DataView(imageData.buffer) 忽略 byteOffset，
  // Node.js 小 Buffer 默认从共享 8KB slab 分配（byteOffset > 0）就会报 "SOI not found in JPEG"。
  // 统一转成独立 0 偏移的 Uint8Array，并按实际魔数识别 PNG / JPEG。
  async function embedImageIntoPdf(pdf, rawBuffer) {
    const bytes = rawBuffer instanceof Uint8Array && rawBuffer.byteOffset === 0 && rawBuffer.buffer.byteLength === rawBuffer.byteLength
      ? rawBuffer
      : Uint8Array.from(rawBuffer);
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return pdf.embedPng(bytes);
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      return pdf.embedJpg(bytes);
    }
    throw storageError(400, '页面图片格式暂不支持，请重试');
  }

  function modifyPages(id, ownerUserId, { action, page = 1, firstPageDataUrl = '', blankPageDataUrl = '' } = {}) {
    checkId(id);
    if (!['insert', 'delete', 'replace-bg'].includes(action)) throw storageError(400, '无效页面操作');
    const pageNum = Number(page);
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 100000) throw storageError(400, '页码无效');
    return mutate(async () => {
      const items = await readIndex();
      const index = items.findIndex(entry => entry.id === id);
      if (index === -1) throw storageError(404, '课件不存在');
      const item = items[index];
      if (!canEdit(item, ownerUserId)) throw storageError(403, '只能修改自己上传的课件');
      if (item.linkUrl || item.kind === 'html') throw storageError(400, '该课件不支持增删页面');

      const pathname = new URL(item.url, 'http://localhost').pathname;
      const ext = path.extname(pathname).toLowerCase();
      const { PDFDocument } = require('pdf-lib');

      // 单张图片课件点「插入页」：原图转为第 1 页，后附空白/底纹第 2 页，升级为 2 页 PDF 课件
      if (IMAGE.has(ext)) {
        if (action !== 'insert') throw storageError(400, '至少保留 1 页，无法删除最后一页');
        const pdf = await PDFDocument.create();
        let embedded = null;
        const decoded = decodeDataUrlImage(firstPageDataUrl);
        if (decoded) {
          embedded = await embedImageIntoPdf(pdf, decoded);
        } else {
          const rawBytes = await fs.promises.readFile(path.join(root, `${id}${ext}`));
          embedded = await embedImageIntoPdf(pdf, rawBytes);
        }
        const pageW = 960;
        const pageH = Math.max(240, Math.min(3600, Math.round(pageW * (embedded.height / Math.max(1, embedded.width)))));
        const p1 = pdf.addPage([pageW, pageH]);
        p1.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
        const p2 = pdf.addPage([pageW, pageH]);
        const bgDecoded = decodeDataUrlImage(blankPageDataUrl);
        if (bgDecoded) {
          const bgEmb = await embedImageIntoPdf(pdf, bgDecoded);
          p2.drawImage(bgEmb, { x: 0, y: 0, width: pageW, height: pageH });
        }
        const outBytes = await pdf.save();
        const pdfPath = path.join(root, `${id}.pdf`);
        const tmp = `${pdfPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        await fs.promises.writeFile(tmp, outBytes);
        await fs.promises.rename(tmp, pdfPath);
        await fs.promises.rm(path.join(root, `${id}${ext}`), { force: true });

        const nextUrl = urlFor(id, '.pdf');
        const revision = Date.now();
        const updated = {
          ...item,
          url: nextUrl,
          originalUrl: nextUrl,
          fileName: `${path.basename(item.fileName || item.title || id, path.extname(item.fileName || ''))}.pdf`,
          size: outBytes.length,
          originalSize: outBytes.length,
          pageCount: 2,
          insertedPages: [2],
          pageRevision: revision
        };
        delete updated.imageUrl;
        delete updated.conversion;
        items[index] = updated;
        await saveIndex(items);
        const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = updated;
        return { item: publicItem, converted: true, pageCount: 2, targetPage: 2, revision };
      }

      if (ext !== '.pdf') throw storageError(400, '仅 PDF 或图片课件支持增删页面');

      const pdfPath = path.join(root, `${id}.pdf`);
      const pdfBytes = await fs.promises.readFile(pdfPath);
      const pdf = await PDFDocument.load(pdfBytes);
      const total = pdf.getPageCount();
      if (pageNum > total) throw storageError(400, '页码超出课件总页数');

      // 更换空白/白板页底纹（保持页数、批注、插图与视频完全不变）
      if (action === 'replace-bg') {
        const { width, height } = pdf.getPage(pageNum - 1).getSize();
        pdf.removePage(pageNum - 1);
        const freshPage = pdf.insertPage(pageNum - 1, [width, height]);
        const bgDecoded = decodeDataUrlImage(blankPageDataUrl);
        if (bgDecoded) {
          const bgEmb = await embedImageIntoPdf(pdf, bgDecoded);
          freshPage.drawImage(bgEmb, { x: 0, y: 0, width, height });
        }
        const outBytes = await pdf.save();
        const tmp = `${pdfPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        await fs.promises.writeFile(tmp, outBytes);
        await fs.promises.rename(tmp, pdfPath);
        const revision = Date.now();
        const existingInserted = Array.isArray(item.insertedPages) ? item.insertedPages : [];
        const insertedPages = [...new Set([...existingInserted, pageNum])].sort((a, b) => a - b);
        const updated = {
          ...item,
          size: outBytes.length,
          pageCount: pdf.getPageCount(),
          pageRevision: revision,
          insertedPages
        };
        items[index] = updated;
        await saveIndex(items);
        const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = updated;
        return {
          item: publicItem,
          converted: false,
          pageCount: pdf.getPageCount(),
          targetPage: pageNum,
          revision
        };
      }

      if (action === 'delete' && total <= 1) throw storageError(400, '至少保留 1 页，无法删除最后一页');
      if (action === 'insert' && total >= 500) throw storageError(400, '课件页数已达上限');

      let targetPage = pageNum;
      let mapper;
      if (action === 'insert') {
        const { width, height } = pdf.getPage(pageNum - 1).getSize();
        const addedPage = pdf.insertPage(pageNum, [width, height]);
        const bgDecoded = decodeDataUrlImage(blankPageDataUrl);
        if (bgDecoded) {
          const bgEmb = await embedImageIntoPdf(pdf, bgDecoded);
          addedPage.drawImage(bgEmb, { x: 0, y: 0, width, height });
        }
        targetPage = pageNum + 1;
        mapper = (p) => (p > pageNum ? p + 1 : p);
      } else {
        pdf.removePage(pageNum - 1);
        targetPage = Math.min(pageNum, total - 1);
        mapper = (p) => (p === pageNum ? null : (p > pageNum ? p - 1 : p));
      }

      const outBytes = await pdf.save();
      const tmp = `${pdfPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await fs.promises.writeFile(tmp, outBytes);
      await fs.promises.rename(tmp, pdfPath);

      await annotations.remapPages(id, mapper);
      await remapCoursewareImages(id, mapper);

      let nextConversion = item.conversion;
      let videoSlideMapper = mapper;
      if (Array.isArray(item.conversion?.statePages) && item.conversion.statePages.length === total) {
        const statePages = item.conversion.statePages.slice();
        if (action === 'insert') {
          const curSlide = Number(statePages[pageNum - 1]) || pageNum;
          const insertedSlide = curSlide + 1;
          for (let i = pageNum; i < statePages.length; i += 1) statePages[i] = (Number(statePages[i]) || i + 1) + 1;
          statePages.splice(pageNum, 0, insertedSlide);
          nextConversion = { ...item.conversion, statePages, slideCount: Math.max(...statePages) };
          videoSlideMapper = (s) => (s > curSlide ? s + 1 : s);
        } else {
          statePages.splice(pageNum - 1, 1);
          const unique = [...new Set(statePages)].sort((a, b) => a - b);
          const renumber = new Map(unique.map((s, idx) => [s, idx + 1]));
          const compacted = statePages.map(s => renumber.get(s) || 1);
          nextConversion = { ...item.conversion, statePages: compacted, slideCount: unique.length };
          videoSlideMapper = (s) => renumber.get(s) || null;
        }
      } else {
        await remapNoteOverrides(id, mapper);
      }
      await remapInsertedVideos(id, videoSlideMapper);

      const nextInserted = (Array.isArray(item.insertedPages) ? item.insertedPages : [])
        .map((p) => mapper(Number(p)))
        .filter((p) => Number.isInteger(p) && p >= 1);
      if (action === 'insert') nextInserted.push(targetPage);
      const insertedPages = [...new Set(nextInserted)].sort((a, b) => a - b);

      const revision = Date.now();
      const updated = {
        ...item,
        size: outBytes.length,
        pageCount: pdf.getPageCount(),
        pageRevision: revision,
        ...(insertedPages.length ? { insertedPages } : {}),
        ...(nextConversion ? { conversion: nextConversion } : {})
      };
      if (!insertedPages.length) delete updated.insertedPages;
      items[index] = updated;
      await saveIndex(items);
      const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = updated;
      return {
        item: publicItem,
        converted: false,
        pageCount: pdf.getPageCount(),
        targetPage,
        revision
      };
    });
  }

  async function createPdfFromWhiteboard(userId, { title = '', firstPageDataUrl = '', blankPageDataUrl = '', pageCount = 2, coursewareId = '' } = {}) {
    checkUserId(userId);
    const totalPages = Number(pageCount) === 1 ? 1 : 2;
    const { PDFDocument } = require('pdf-lib');
    const pdf = await PDFDocument.create();
    const pageW = 960;
    const pageH = 540;
    const p1 = pdf.addPage([pageW, pageH]);
    const decoded = decodeDataUrlImage(firstPageDataUrl);
    const bgDecoded = decodeDataUrlImage(blankPageDataUrl);
    const bgEmbedded = bgDecoded ? await embedImageIntoPdf(pdf, bgDecoded) : null;
    if (decoded) {
      const embedded = await embedImageIntoPdf(pdf, decoded);
      const scale = Math.min(pageW / Math.max(1, embedded.width), pageH / Math.max(1, embedded.height));
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      p1.drawImage(embedded, { x: (pageW - drawW) / 2, y: (pageH - drawH) / 2, width: drawW, height: drawH });
    } else if (bgEmbedded) {
      p1.drawImage(bgEmbedded, { x: 0, y: 0, width: pageW, height: pageH });
    }
    if (totalPages === 2) {
      const p2 = pdf.addPage([pageW, pageH]);
      if (bgEmbedded) {
        p2.drawImage(bgEmbedded, { x: 0, y: 0, width: pageW, height: pageH });
      }
    }
    const outBytes = await pdf.save();
    const revision = Date.now();
    const wbInsertedPages = totalPages === 2 ? [1, 2] : [1];

    // 同一次白板会话内重复自动保存或升级为 2 页 PDF 时，原地更新已有课件避免生成重复条目。
    const targetId = String(coursewareId || '').trim();
    if (targetId) {
      checkId(targetId);
      return mutate(async () => {
        const items = await readIndex();
        const index = items.findIndex((it) => it.id === targetId && it.userId === userId);
        if (index < 0) throw storageError(404, '白板课件不存在');
        const item = items[index];
        const pdfPath = path.join(root, `${targetId}.pdf`);
        const tmp = path.join(root, `.wb-upd-${crypto.randomBytes(6).toString('hex')}.tmp`);
        await fs.promises.writeFile(tmp, outBytes);
        await fs.promises.rename(tmp, pdfPath);
        const updated = {
          ...item,
          size: outBytes.length,
          pageCount: totalPages,
          insertedPages: wbInsertedPages,
          pageRevision: revision
        };
        items[index] = updated;
        await saveIndex(items);
        const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = updated;
        return {
          item: publicItem,
          converted: totalPages === 2,
          pageCount: totalPages,
          targetPage: totalPages,
          revision
        };
      });
    }

    const now = new Date();
    const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    const cleanTitle = String(title || '').replace(/[\\/:*?"<>|\r\n]/g, '').trim().slice(0, 60) || `备课白板-${stamp}`;
    const tmp = path.join(os.tmpdir(), `myclass-wb-${crypto.randomBytes(6).toString('hex')}.pdf`);
    try {
      await fs.promises.writeFile(tmp, outBytes);
      const item = await publish({ path: tmp }, `${cleanTitle}.pdf`, userId);
      await mutate(async () => {
        const items = await readIndex();
        const cur = items.find((it) => it.id === item.id);
        if (cur) {
          cur.pageCount = totalPages;
          cur.insertedPages = wbInsertedPages;
          cur.pageRevision = revision;
          await saveIndex(items);
        }
      });
      const { playbackByUser, playbackByClass, pinnedByUser, ...publicItem } = item;
      return {
        item: { ...publicItem, pageCount: totalPages, insertedPages: wbInsertedPages, pageRevision: revision },
        converted: totalPages === 2,
        pageCount: totalPages,
        targetPage: totalPages,
        revision
      };
    } finally {
      await fs.promises.rm(tmp, { force: true });
    }
  }

  function selectExportPages(totalPages, statePages, keepPagesSet) {
    if (!Array.isArray(statePages) || statePages.length !== totalPages) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const groups = [];
    for (let i = 0; i < statePages.length; i += 1) {
      const slide = Number(statePages[i]) || i + 1;
      const page = i + 1;
      const last = groups[groups.length - 1];
      if (last && last.slide === slide) last.pages.push(page);
      else groups.push({ slide, pages: [page] });
    }
    const selected = [];
    for (const group of groups) {
      const finalPage = group.pages[group.pages.length - 1];
      for (const page of group.pages) {
        if (page === finalPage || keepPagesSet.has(page)) {
          selected.push(page);
        }
      }
    }
    return selected.length ? selected : [1];
  }

  function drawNormalizedOnPdfPage(pdfPage, embedded, normX, normY, normW, normH, degrees) {
    const box = pdfPage.getCropBox() || pdfPage.getMediaBox();
    const rot = ((pdfPage.getRotation()?.angle || 0) % 360 + 360) % 360;
    if (rot === 90) {
      pdfPage.drawImage(embedded, {
        x: box.x + (1 - normY) * box.width,
        y: box.y + (1 - normX - normW) * box.height,
        width: normW * box.height,
        height: normH * box.width,
        rotate: degrees(90)
      });
      return;
    }
    if (rot === 180) {
      pdfPage.drawImage(embedded, {
        x: box.x + (1 - normX) * box.width,
        y: box.y + (normY + normH) * box.height,
        width: normW * box.width,
        height: normH * box.height,
        rotate: degrees(180)
      });
      return;
    }
    if (rot === 270) {
      pdfPage.drawImage(embedded, {
        x: box.x + normY * box.width,
        y: box.y + (normX + normW) * box.height,
        width: normW * box.height,
        height: normH * box.width,
        rotate: degrees(270)
      });
      return;
    }
    pdfPage.drawImage(embedded, {
      x: box.x + normX * box.width,
      y: box.y + box.height - (normY + normH) * box.height,
      width: normW * box.width,
      height: normH * box.height
    });
  }

  /**
   * 合成导出带手写批注与页内插图的 PDF：
   * - PPT 动画拆分课件自动精简，仅保留：有批注/插图的页 + 插入的空白页 + 每张幻灯片最后一个动画页；
   * - 未批注页面保持原始矢量清晰度，插图与前端渲染的透明笔迹 PNG 按归一化坐标叠加。
   */
  async function exportAnnotatedPdf(item, { overlays = {} } = {}) {
    if (!item || item.linkUrl) throw storageError(400, '该课件不支持合成导出');
    const pathname = new URL(item.url, 'http://localhost').pathname;
    if (!pathname.toLowerCase().endsWith('.pdf')) throw storageError(400, '仅 PDF 课件支持合成导出');
    checkId(item.id);

    const { PDFDocument, degrees } = require('pdf-lib');
    const srcBytes = await fs.promises.readFile(path.join(root, `${item.id}.pdf`));
    const srcPdf = await PDFDocument.load(srcBytes);
    const totalPages = srcPdf.getPageCount();

    const [notes, pageImages] = await Promise.all([
      annotations.load(item.id),
      readCoursewareImages(item.id)
    ]);

    const keepPages = new Set();
    for (const s of [...notes.strokes, ...notes.active.values()]) {
      const p = Number(s.page) || 1;
      if (p >= 1 && p <= totalPages) keepPages.add(p);
    }
    const imagesByPage = new Map();
    for (const img of pageImages) {
      const p = Number(img.page) || 1;
      if (p >= 1 && p <= totalPages) {
        keepPages.add(p);
        const list = imagesByPage.get(p) || [];
        list.push(img);
        imagesByPage.set(p, list);
      }
    }
    for (const p of (Array.isArray(item.insertedPages) ? item.insertedPages : [])) {
      const num = Number(p);
      if (num >= 1 && num <= totalPages) keepPages.add(num);
    }
    if (overlays && typeof overlays === 'object') {
      for (const key of Object.keys(overlays)) {
        const p = Number(key);
        if (Number.isInteger(p) && p >= 1 && p <= totalPages && overlays[key]) keepPages.add(p);
      }
    }

    const selectedPages = selectExportPages(totalPages, item.conversion?.statePages, keepPages);
    const outPdf = await PDFDocument.create();
    const copied = await outPdf.copyPages(srcPdf, selectedPages.map(p => p - 1));

    for (let i = 0; i < selectedPages.length; i += 1) {
      const origPage = selectedPages[i];
      const pdfPage = outPdf.addPage(copied[i]);

      // 1. 先绘制该页插入的图片（位于手写笔迹下方）
      const imgs = imagesByPage.get(origPage) || [];
      for (const img of imgs) {
        const filePath = coursewareImageFile(item.id, img.file);
        if (!filePath) continue;
        try {
          const raw = await fs.promises.readFile(filePath);
          const embedded = await embedImageIntoPdf(outPdf, raw);
          drawNormalizedOnPdfPage(pdfPage, embedded, img.x, img.y, img.w, img.h, degrees);
        } catch { /* 忽略已损坏的单张插图 */ }
      }

      // 2. 再叠加该页的透明手写笔迹层 PNG
      const overlayDataUrl = overlays && typeof overlays === 'object' ? overlays[String(origPage)] : '';
      if (typeof overlayDataUrl === 'string' && overlayDataUrl) {
        const decoded = decodeDataUrlImage(overlayDataUrl);
        if (decoded) {
          const embeddedInk = await embedImageIntoPdf(outPdf, decoded);
          drawNormalizedOnPdfPage(pdfPage, embeddedInk, 0, 0, 1, 1, degrees);
        }
      }
    }

    const bytes = await outPdf.save();
    return {
      bytes: Buffer.from(bytes),
      pageCount: selectedPages.length,
      totalPages,
      selectedPages
    };
  }

  // 备课白板（按教师隔离保存无限画布笔迹，课前演算不丢失）
  function prepBoardFile(userId) {
    const safe = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!safe) throw storageError(400, '无效用户');
    return path.join(root, '.annotations', `prep-board-${safe}.json`);
  }

  async function prepBoard(userId) {
    try {
      const raw = JSON.parse(await fs.promises.readFile(prepBoardFile(userId), 'utf8'));
      return {
        strokes: Array.isArray(raw?.strokes) ? raw.strokes : [],
        images: Array.isArray(raw?.images) ? raw.images : []
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { strokes: [], images: [] };
      throw error;
    }
  }

  function savePrepBoard(userId, strokes, images = []) {
    if (!Array.isArray(strokes) || strokes.length > 5000) throw storageError(400, '白板笔迹数量超出限制');
    if (images !== undefined && (!Array.isArray(images) || images.length > 24)) {
      throw storageError(400, '白板图片数量超出限制');
    }
    const cleaned = strokes.map(s => {
      if (!s || !Array.isArray(s.points) || s.points.length > 10000) throw storageError(400, '白板笔迹格式无效');
      return {
        id: typeof s.id === 'string' ? s.id.slice(0, 160) : crypto.randomUUID(),
        colorHex: /^#[\da-f]{6}$/i.test(s.colorHex || s.color) ? (s.colorHex || s.color) : '#D00000',
        width: Math.max(1, Math.min(200, Number(s.width) || 4)),
        isEraser: s.isEraser === true,
        lineMode: s.lineMode === true,
        mode: ['solid', 'calligraphy', 'dashed', 'dashdot', 'highlighter'].includes(s.mode) ? s.mode : 'solid',
        points: s.points.map(p => {
          const x = Number(p?.x), y = Number(p?.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw storageError(400, '白板笔迹坐标无效');
          const pt = { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
          const t = Number(p.t);
          if (Number.isFinite(t) && t >= 0) pt.t = Math.min(600000, Math.round(t));
          const pr = Number(p.p);
          if (Number.isFinite(pr) && pr >= 0) pt.p = Math.max(0, Math.min(1, Math.round(pr * 10000) / 10000));
          return pt;
        })
      };
    });
    const cleanedImages = (Array.isArray(images) ? images : []).map(img => {
      const x = Number(img?.x), y = Number(img?.y), w = Number(img?.w), h = Number(img?.h);
      const dataUrl = typeof img?.dataUrl === 'string' ? img.dataUrl : '';
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || w > 30000 || h > 30000) {
        throw storageError(400, '白板图片尺寸无效');
      }
      if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 6 * 1024 * 1024) {
        throw storageError(400, '白板图片格式无效或过大');
      }
      return {
        id: typeof img.id === 'string' ? img.id.slice(0, 120) : crypto.randomUUID(),
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        w: Math.round(w * 100) / 100,
        h: Math.round(h * 100) / 100,
        dataUrl
      };
    });
    const payload = JSON.stringify({ strokes: cleaned, images: cleanedImages });
    if (Buffer.byteLength(payload) > 16 * 1024 * 1024) throw storageError(413, '白板内容过大');
    return mutate(async () => {
      const target = prepBoardFile(userId);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
      await fs.promises.rename(tmp, target);
      return { count: cleaned.length, imageCount: cleanedImages.length };
    });
  }

  return { publish, list, remember, remove, rename, setPinned, readIndex, savePlayback, removeClassPlayback, removeOwner, hasLink, fileNotes,
    saveCoursewareImages, coursewareImageFile, readCoursewareImages, modifyPages, createPdfFromWhiteboard, exportAnnotatedPdf,
    prepBoard, savePrepBoard, embeddedVideos, addInsertedVideo, removeInsertedVideo, notes, saveNote, notesSupported, scanMissingFonts, regenerate };
}

module.exports = { createCoursewareStore };
