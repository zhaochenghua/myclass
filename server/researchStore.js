const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./researchData');

// Entire teacher vault is encrypted, including student research codes and API
// keys. Neither vaults nor the master key belong in web/public or exports.
function createResearchStore(root, { masterKey = process.env.RESEARCH_MASTER_KEY } = {}) {
  let ready, queue = Promise.resolve();
  const removed = new Set();
  const filename = owner => path.join(root, crypto.createHash('sha256').update(owner).digest('hex') + '.json');
  async function key() {
    if (!ready) ready = (async () => {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      if (masterKey) {
        if (!/^[a-fA-F0-9]{64}$/.test(masterKey)) throw new Error('Invalid research master key');
        return Buffer.from(masterKey, 'hex');
      }
      const file = path.join(root, '.master-key');
      try { return Buffer.from((await fs.readFile(file, 'utf8')).trim(), 'hex'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      // Never generate a replacement for a lost key when encrypted data exists.
      if ((await fs.readdir(root)).some(n => n.endsWith('.json'))) throw new Error('Research master key missing');
      const generated = crypto.randomBytes(32);
      try { await fs.writeFile(file, generated.toString('hex'), { flag: 'wx', mode: 0o600 }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; return Buffer.from((await fs.readFile(file, 'utf8')).trim(), 'hex'); }
      return generated;
    })().then(k => { if (k.length !== 32) throw new Error('Invalid research master key'); return k; });
    return ready;
  }
  function ownerCheck(owner) { if (typeof owner !== 'string' || !owner || removed.has(owner)) throw Object.assign(new Error('账户已删除'), { status: 404 }); }
  async function read(owner) {
    ownerCheck(owner); const secret = await key();
    let envelope;
    try { envelope = JSON.parse(await fs.readFile(filename(owner), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return { apiKey: '', studies: [] }; throw e; }
    const decipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(Buffer.from(owner)); decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8'));
  }
  async function write(owner, data) {
    ownerCheck(owner);
    const serialized = JSON.stringify(data);
    if (Buffer.byteLength(serialized) > 16 * 1024 * 1024) throw D.fail('研究档案已达 16 MB，请导出备份并删除不再需要的照片或单元');
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', await key(), iv);
    cipher.setAAD(Buffer.from(owner));
    const content = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
    const file = filename(owner), tmp = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      const h = await fs.open(tmp, 'wx', 0o600);
      try { await h.writeFile(JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: content.toString('base64') })); await h.sync(); }
      finally { await h.close(); }
      await fs.rename(tmp, file);
    } finally { await fs.rm(tmp, { force: true }); }
  }
  function serial(fn) { const result = queue.then(fn); queue = result.catch(() => {}); return result; }
  function find(vault, id) { const s = vault.studies.find(s => s.id === id); if (!s) throw Object.assign(new Error('研究单元不存在'), { status: 404 }); return s; }
  async function mutate(owner, id, revision, fn) {
    return serial(async () => {
      const vault = await read(owner), s = find(vault, id);
      if (!Number.isInteger(revision) || s.revision !== revision) throw Object.assign(new Error('内容已更新，请重新打开研究单元后再操作'), { status: 409 });
      await fn(s); s.revision++; s.updatedAt = new Date().toISOString(); await write(owner, vault); return structuredClone(s);
    });
  }
  return {
    // Research spans school terms; routine idle-account cleanup must not erase
    // a teacher's research vault. Explicit account deletion still removes it.
    hasData: async owner => { try { await fs.access(filename(owner)); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } },
    list: owner => serial(async () => (await read(owner)).studies.map(({ id, title, className, updatedAt, revision }) => ({ id, title, className, updatedAt, revision }))),
    get: (owner, id) => serial(async () => structuredClone(find(await read(owner), id))),
    settings: owner => serial(async () => ({ configured: Boolean((await read(owner)).apiKey), model: 'deepseek-chat' })),
    key: owner => serial(async () => (await read(owner)).apiKey),
    setKey: (owner, apiKey) => serial(async () => {
      if (apiKey !== '' && (typeof apiKey !== 'string' || !/^sk-[A-Za-z0-9_-]{16,200}$/.test(apiKey))) throw D.fail('请输入有效的 DeepSeek API Key');
      const vault = await read(owner); vault.apiKey = apiKey; await write(owner, vault); return { configured: Boolean(apiKey), model: 'deepseek-chat' };
    }),
    create: (owner, body, teachingClass) => serial(async () => {
      const vault = await read(owner); if (vault.studies.length >= 50) throw D.fail('每位教师最多 50 个研究单元');
      const s = { id: crypto.randomUUID(), title: D.text(body.title, '研究单元名称', 100, true), date: D.date(body.date), classId: teachingClass.id, className: teachingClass.name,
        revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), questions: [], plan: '', aiRuns: [], lessons: [], comparison: null };
      vault.studies.unshift(s); await write(owner, vault); return structuredClone(s);
    }),
    mutate,
    remove: (owner, id, revision) => serial(async () => {
      const vault = await read(owner), s = find(vault, id);
      if (s.revision !== revision) throw Object.assign(new Error('内容已更新，请刷新后再删除'), { status: 409 });
      vault.studies = vault.studies.filter(s => s.id !== id); await write(owner, vault); return { ok: true };
    }),
    removeOwner: owner => serial(async () => { removed.add(owner); await fs.rm(filename(owner), { force: true }); })
  };
}
module.exports = { createResearchStore };
