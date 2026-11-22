const crypto = require('node:crypto');

// Temporary accounts are persisted only so a restart can reclaim their files.
// Their credentials are accepted exclusively by the live, room-bound registry.
function createGuestAccounts({ readUsers, writeUsers, removeData }) {
  const sessions = new Map();
  const removals = new Map();
  async function removeUser(id) {
    await removeData(id);
    const users = await readUsers();
    const index = users.findIndex(user => user.id === id && user.temporary);
    if (index !== -1) { users.splice(index, 1); await writeUsers(users); }
  }
  const ready = (async () => {
    for (const user of await readUsers()) if (user.temporary) await removeUser(user.id);
  })();

  function get(token) {
    const session = sessions.get(token);
    return session && !session.revoked ? session.user : null;
  }
  function hold(token) {
    const session = sessions.get(token);
    if (!session || session.revoked) return null;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    session.pending.add(pending);
    return () => { session.pending.delete(pending); release(); };
  }
  function destroy(ids, pending = Promise.resolve()) {
    // Revoke synchronously, before waiting on uploads or persistence.
    const selected = [...sessions.values()].filter(session => ids.includes(session.user.id));
    for (const session of selected) session.revoked = true;
    return Promise.all(selected.map(session => {
      const id = session.user.id;
      if (!removals.has(id)) {
        const removal = (async () => {
          await pending;
          await Promise.all([...session.pending]);
          await removeUser(id);
          sessions.delete(session.user.token);
        })().finally(() => removals.delete(id));
        removals.set(id, removal);
      }
      return removals.get(id);
    }));
  }
  async function create(room) {
    await ready;
    const now = new Date().toISOString();
    const user = { id: crypto.randomUUID(), username: `临时用户_${crypto.randomBytes(5).toString('hex')}`,
      token: crypto.randomBytes(32).toString('hex'), role: 'user', temporary: true,
      roomKey: room.entryKey, createdAt: now, lastLoginAt: now };
    const users = await readUsers();
    users.push(user);
    await writeUsers(users);
    sessions.set(user.token, { user, pending: new Set(), revoked: false });
    return user;
  }
  const isTemporaryId = id => [...sessions.values()].some(session => session.user.id === id);
  return { ready, get, hold, create, destroy, isTemporaryId };
}

module.exports = { createGuestAccounts };
