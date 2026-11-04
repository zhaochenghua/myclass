// Orchestrates the admin font workflow: report which fonts courseware needs but
// the server lacks, then re-convert the affected Office originals after a font
// is installed. Kept separate from server.js so the sequencing (limits, retries
// and serialization) can be tested without LibreOffice or fontconfig.
const { summarizeMissingFonts, needsRegeneration, ownedBy } = require('./missingFonts');

function integer(value, fallback, minimum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(minimum, Math.trunc(number)) : fallback;
}

const PLATFORM_OWNERS = new Map([['admin', '共享课件'], ['legacy', '旧版课件'], ['', '未归属课件']]);

function ownerLabel(id, names) {
  return PLATFORM_OWNERS.get(id) || names.get(id) || '已删除账号';
}

// Merge deleted accounts and other unresolvable owners under one label instead
// of repeating "已删除账号" for every missing id.
function ownerBreakdown(owners, names) {
  const merged = new Map();
  for (const owner of owners || []) {
    const name = ownerLabel(owner.id, names);
    merged.set(name, (merged.get(name) || 0) + owner.coursewareCount);
  }
  return [...merged.entries()]
    .map(([name, coursewareCount]) => ({ name, coursewareCount }))
    .sort((a, b) => b.coursewareCount - a.coursewareCount || a.name.localeCompare(b.name, 'zh-CN'));
}

// Only read the user table when the site-wide prompt actually contains a real
// teacher account; shared/legacy buckets are labelled without it.
async function readOwnerNames(listUsers, summary) {
  const needsUsers = summary.fonts.some(font => font.owners?.some(owner => owner.id && !PLATFORM_OWNERS.has(owner.id)));
  if (!needsUsers) return new Map();
  try {
    const users = await listUsers();
    return new Map((Array.isArray(users) ? users : []).map(user => [user.id, user.username]));
  } catch (error) {
    console.warn('读取用户列表失败，全站缺少字体将不显示账号名:', error.message);
    return new Map();
  }
}

function createFontRegeneration({ fontStore, coursewareStore, limit = 10, scanLimit = 10, listUsers = async () => [] }) {
  const batchLimit = integer(limit, 10, 1);
  const batchScan = integer(scanLimit, 10, 0);
  let queue = Promise.resolve();

  // Missing state and pending work are scoped to the requester's own
  // courseware. Administrators additionally get a site-wide view of every
  // account so they can install a font once for the whole platform.
  async function state(user) {
    const families = await fontStore.knownFamilies();
    if (!families) {
      const empty = { missingFonts: [], missingCourseware: 0, pendingRegeneration: 0, scanPending: 0 };
      return user?.role === 'admin'
        ? { ...empty, allMissingFonts: [], allMissingCourseware: 0, allPendingRegeneration: 0 }
        : empty;
    }
    let scanPending = 0;
    if (batchScan > 0) {
      const scan = await coursewareStore.scanMissingFonts(batchScan)
        .catch(error => {
          console.warn('课件字体检测跳过:', error.message);
          return { scanned: 0, pending: 0 };
        });
      scanPending = Number(scan?.pending) || 0;
    }
    const items = await coursewareStore.readIndex();
    const isAdmin = user?.role === 'admin';
    const summary = summarizeMissingFonts(items, families, { userId: user?.id, isAdmin });
    const result = {
      missingFonts: summary.fonts,
      missingCourseware: summary.coursewareCount,
      pendingRegeneration: items.filter(item => needsRegeneration(item, families) && ownedBy(item, user?.id, isAdmin)).length,
      scanPending
    };
    if (!isAdmin) return result;
    const all = summarizeMissingFonts(items, families, { isAdmin: true, includeAllUsers: true, titleLimit: 0 });
    const names = await readOwnerNames(listUsers, all);
    return {
      ...result,
      allMissingFonts: all.fonts.map(font => ({
        family: font.family,
        coursewareCount: font.coursewareCount,
        owners: ownerBreakdown(font.owners, names)
      })),
      allMissingCourseware: all.coursewareCount,
      allPendingRegeneration: items.filter(item => needsRegeneration(item, families)).length
    };
  }

  async function run({ force = false, user, scope = 'own' } = {}) {
    const families = await fontStore.knownFamilies();
    if (!families) return { supported: false, regenerated: [], failed: [], remaining: 0 };
    const isAdmin = user?.role === 'admin';
    // Teachers may only re-convert their own publications. The site-wide scope
    // is an explicit administrator action and never widens anyone else's.
    const allUsers = scope === 'all' && isAdmin;
    const inScope = item => allUsers || ownedBy(item, user?.id, isAdmin);
    const owned = (await coursewareStore.readIndex())
      .filter(item => inScope(item) && needsRegeneration(item, families));
    // A previous failure is retried only on explicit request, so the automatic
    // pass after an upload cannot hammer the same broken document.
    const targets = (force ? owned : owned.filter(item => !item.regenerateError)).slice(0, batchLimit);
    const regenerated = [];
    const failed = [];
    for (const item of targets) {
      try {
        const result = await coursewareStore.regenerate(item.id);
        if (!result) continue;
        if (result.ok) regenerated.push({ id: result.id, title: result.title, missingFonts: result.missingFonts });
        else failed.push({ id: result.id, title: result.title, error: result.error });
      } catch (error) {
        failed.push({ id: item.id, title: item.title || item.fileName || item.id, error: error.message || '重新生成失败' });
      }
    }
    const remaining = (await coursewareStore.readIndex())
      .filter(item => inScope(item) && needsRegeneration(item, families)).length;
    return { supported: true, regenerated, failed, remaining };
  }

  // Font uploads from two devices must not convert the same courseware twice
  // concurrently; a new call waits for the previous batch to finish.
  function regenerate(options = {}) {
    const task = queue.catch(() => {}).then(() => run(options));
    queue = task;
    return task;
  }

  return { state, regenerate };
}

module.exports = { createFontRegeneration };
