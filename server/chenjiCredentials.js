const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// 每个 MyClass 教师账号单独保存自己的晨计账号密码，AES-256-GCM 加密落盘。
// 密钥优先使用 CHENJI_CREDENTIAL_KEY，否则由 AUTH_SECRET 派生；文件按用户哈希隔离。
function createChenjiCredentialStore({ root, secret } = {}) {
  if (!root) throw new Error('createChenjiCredentialStore requires root');
  if (!secret) throw new Error('createChenjiCredentialStore requires secret');
  const directory = path.resolve(root);
  const key = crypto.createHash('sha256').update(String(secret)).digest();
  let initialized;

  function ensure() {
    if (!initialized) initialized = fs.mkdir(directory, { recursive: true, mode: 0o700 });
    return initialized;
  }

  function fileFor(owner) {
    if (typeof owner !== 'string' || !owner || owner.length > 200) throw Object.assign(new Error('无效用户'), { status: 400 });
    return path.join(directory, crypto.createHash('sha256').update(owner).digest('hex') + '.json');
  }

  function validate(account, password) {
    if (typeof account !== 'string' || typeof password !== 'string') return null;
    const cleanAccount = account.trim();
    if (!cleanAccount || cleanAccount.length > 100 || /[\x00-\x1f\x7f]/.test(cleanAccount)) return null;
    if (!password || password.length > 200 || /[\x00-\x1f\x7f]/.test(password)) return null;
    return { account: cleanAccount, password };
  }

  async function read(owner) {
    const file = fileFor(owner);
    let raw;
    try {
      await ensure();
      raw = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      return null;
    }
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(raw.iv, 'base64'));
      decipher.setAAD(Buffer.from(owner));
      decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(raw.data, 'base64')), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain);
      return validate(parsed.account, parsed.password);
    } catch {
      return null;
    }
  }

  async function save(owner, credentials) {
    const clean = validate(credentials?.account, credentials?.password);
    if (!clean) throw Object.assign(new Error('晨计账号或密码格式无效'), { status: 400 });
    await ensure();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(owner));
    const data = Buffer.concat([cipher.update(JSON.stringify(clean), 'utf8'), cipher.final()]);
    const file = fileFor(owner);
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      const handle = await fs.open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({
          v: 1,
          iv: iv.toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
          data: data.toString('base64')
        }), 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
    return { account: clean.account };
  }

  async function remove(owner) {
    await fs.rm(fileFor(owner), { force: true });
  }

  return { read, save, remove };
}

module.exports = { createChenjiCredentialStore };
