// Pure aggregation helpers for the admin "missing fonts" prompt. Courseware
// records store the families that were absent when their PDF was generated;
// the installed font set only grows, so the prompt is recomputed on every read
// and already-installed fonts disappear without waiting for a regeneration.
const { normalizeFontFamily, isFontReference, isFamilyInstalled } = require('./fontNames');

// Each teacher is responsible for their own uploads. Shared platform uploads
// use the literal 'admin' owner and old installations use 'legacy'/no owner;
// keep those manageable by administrators. The administrator-only site-wide
// view (includeAllUsers) deliberately includes every account without changing
// an ordinary teacher's scope.
function ownedBy(item, userId, isAdmin = false) {
  if (!item || !userId) return false;
  if (item.userId === userId) return true;
  return Boolean(isAdmin) && (!item.userId || item.userId === 'admin' || item.userId === 'legacy');
}

// Shared uploads use the literal 'admin' owner and old installations have no
// owner. The site-wide view labels these platform buckets instead of pretending
// they belong to a teacher account.
function ownerKey(item) {
  if (item.userId === 'admin') return 'admin';
  if (item.userId === 'legacy') return 'legacy';
  return item.userId || '';
}

function stillMissing(item, families) {
  if (!Array.isArray(item.missingFonts) || !families) return [];
  return item.missingFonts.filter(name => isFontReference(name) && !isFamilyInstalled(name, families));
}

// True when at least one font recorded as missing has since been installed, so
// converting the original again can improve the published PDF.
function needsRegeneration(item, families) {
  return Boolean(families) && Array.isArray(item.missingFonts) &&
    item.missingFonts.some(name => isFontReference(name) && isFamilyInstalled(name, families));
}

function summarizeMissingFonts(items, families, { userId, isAdmin = false, titleLimit = 5, includeAllUsers = false } = {}) {
  const grouped = new Map();
  let coursewareCount = 0;
  const allUsers = Boolean(includeAllUsers && isAdmin);
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (!allUsers && !ownedBy(item, userId, isAdmin)) continue;
    const missing = stillMissing(item, families);
    if (!missing.length) continue;
    coursewareCount++;
    const owner = allUsers ? ownerKey(item) : '';
    for (const name of missing) {
      const key = normalizeFontFamily(name);
      if (!grouped.has(key)) {
        grouped.set(key, allUsers
          ? { family: String(name).trim(), coursewareCount: 0, titles: [], owners: new Map() }
          : { family: String(name).trim(), coursewareCount: 0, titles: [] });
      }
      const entry = grouped.get(key);
      entry.coursewareCount++;
      if (titleLimit > 0 && entry.titles.length < titleLimit) entry.titles.push(item.title || item.fileName || item.id);
      if (allUsers) entry.owners.set(owner, (entry.owners.get(owner) || 0) + 1);
    }
  }
  const fonts = [...grouped.values()].map(entry => {
    if (!allUsers) return entry;
    return {
      family: entry.family,
      coursewareCount: entry.coursewareCount,
      titles: entry.titles,
      owners: [...entry.owners.entries()]
        .map(([id, coursewareCount]) => ({ id, coursewareCount }))
        .sort((a, b) => b.coursewareCount - a.coursewareCount)
    };
  }).sort((a, b) =>
    b.coursewareCount - a.coursewareCount || a.family.localeCompare(b.family, 'zh-CN'));
  return { coursewareCount, fonts };
}

module.exports = { summarizeMissingFonts, needsRegeneration, stillMissing, ownedBy };
