const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('./testSupport');

async function addLink(base, token, title, url) {
  const res = await fetch(`${base}/api/courseware/link`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, url })
  });
  assert.equal(res.status, 200);
  return res.json();
}

test('courseware pin orders pinned items first per teacher and supports unpinning', async t => {
  const shared = {
    id: 'shared-pin-test-1',
    userId: 'admin',
    title: '公共课件',
    fileName: '公共课件',
    linkUrl: 'https://example.com/shared',
    url: 'https://example.com/shared',
    size: 0,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  const server = await startTestServer({
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([shared], null, 2));
    }
  });
  t.after(() => server.close());
  const aliceAuth = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };
  const bobAuth = { Authorization: 'Bearer bob-test-token', 'Content-Type': 'application/json' };

  const first = await addLink(server.base, 'alice-test-token', '课件一', 'https://example.com/1');
  await new Promise(resolve => setTimeout(resolve, 15));
  const second = await addLink(server.base, 'alice-test-token', '课件二', 'https://example.com/2');
  await new Promise(resolve => setTimeout(resolve, 15));
  const third = await addLink(server.base, 'alice-test-token', '课件三', 'https://example.com/3');

  // 未登录 / 参数无效 / 越权校验
  assert.equal((await fetch(`${server.base}/api/courseware/${first.id}/pin`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true })
  })).status, 401);
  assert.equal((await fetch(`${server.base}/api/courseware/${first.id}/pin`, {
    method: 'PUT', headers: aliceAuth, body: JSON.stringify({ pinned: 'yes' })
  })).status, 400);
  assert.equal((await fetch(`${server.base}/api/courseware/${first.id}/pin`, {
    method: 'PUT', headers: bobAuth, body: JSON.stringify({ pinned: true })
  })).status, 404);

  // 置顶最早上传的「课件一」-> 排在列表首位
  const pinFirst = await fetch(`${server.base}/api/courseware/${first.id}/pin`, {
    method: 'PUT', headers: aliceAuth, body: JSON.stringify({ pinned: true })
  });
  assert.equal(pinFirst.status, 200);
  const pinFirstBody = await pinFirst.json();
  assert.equal(pinFirstBody.pinned, true);
  assert.ok(pinFirstBody.pinnedAt);

  // 置顶公共课件 -> 最近置顶的排第一，课件一排第二
  await new Promise(resolve => setTimeout(resolve, 15));
  const pinShared = await fetch(`${server.base}/api/courseware/${shared.id}/pin`, {
    method: 'PUT', headers: aliceAuth, body: JSON.stringify({ pinned: true })
  });
  assert.equal(pinShared.status, 200);

  const aliceList = await (await fetch(`${server.base}/api/courseware`, { headers: aliceAuth })).json();
  assert.deepEqual(aliceList.items.map(item => item.id), [shared.id, first.id, third.id, second.id]);
  assert.equal(aliceList.items[0].pinned, true);
  assert.equal(aliceList.items[1].pinned, true);
  assert.equal(aliceList.items[2].pinned, false);

  // 置顶按教师隔离：bob 看到的公共课件未被置顶
  const bobList = await (await fetch(`${server.base}/api/courseware`, { headers: bobAuth })).json();
  const bobShared = bobList.items.find(item => item.id === shared.id);
  assert.ok(bobShared);
  assert.equal(bobShared.pinned, false);

  // 取消置顶后恢复按创建时间倒序
  const unpinFirst = await fetch(`${server.base}/api/courseware/${first.id}/pin`, {
    method: 'PUT', headers: aliceAuth, body: JSON.stringify({ pinned: false })
  });
  assert.equal(unpinFirst.status, 200);
  assert.equal((await unpinFirst.json()).pinned, false);

  const afterUnpin = await (await fetch(`${server.base}/api/courseware`, { headers: aliceAuth })).json();
  assert.deepEqual(afterUnpin.items.map(item => item.id), [shared.id, third.id, second.id, first.id]);
});
