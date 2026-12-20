const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { startTestServer } = require('./testSupport');

function findFfmpeg() {
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(__dirname, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    process.platform === 'win32' ? 'C:\\ffmpeg\\bin\\ffmpeg.exe' : 'ffmpeg'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate !== 'ffmpeg' && !fsSync.existsSync(candidate)) continue;
    const result = spawnSync(candidate, ['-version'], { encoding: 'utf8' });
    if (result.status === 0) return candidate;
  }
  return '';
}

async function listFiles(root) {
  const files = [];
  const walk = async (dir, prefix = '') => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative);
      else files.push(relative);
    }
  };
  await walk(root);
  return files;
}

test('uploaded HEVC video is compressed to 1080p H.264 MP4 and the source is deleted', { timeout: 120000 }, async t => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return t.skip('ffmpeg is not installed (set FFMPEG_PATH or place ffmpeg in server/bin)');
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-video-transcode-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const source = path.join(work, 'source.mov');
  try {
    execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=2560x1440:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '2', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source
    ], { stdio: 'pipe' });
  } catch (error) {
    return t.skip(`ffmpeg lacks libx265 test encoder: ${String(error.stderr || error.message).slice(0, 200)}`);
  }
  const sourceBytes = await fs.readFile(source);
  const sourceSize = sourceBytes.length;
  const server = await startTestServer({
    withWeb: false,
    env: { VIDEO_TRANSCODE: 'on', FFMPEG_PATH: ffmpeg }
  });
  t.after(() => server.close());

  const upload = async (filename, bytes, mime) => {
    const body = new FormData();
    body.set('file', new Blob([bytes], { type: mime }), filename);
    body.set('displayNameBase64', Buffer.from(filename).toString('base64'));
    return fetch(`${server.base}/api/courseware`, {
      method: 'POST', headers: { Authorization: 'Bearer alice-test-token' }, body
    });
  };

  const response = await upload('IMG_hevc.MOV', sourceBytes, 'video/quicktime');
  const text = await response.text();
  assert.equal(response.status, 200, text);
  const result = JSON.parse(text);
  assert.equal(result.title, 'IMG_hevc');
  assert.equal(result.fileName, 'IMG_hevc.mp4');
  assert.match(result.url, /\.mp4$/);
  assert.equal(result.videoUrl, result.url);
  assert.ok(result.size > 0 && result.size < sourceSize, `compressed size ${result.size} should be smaller than ${sourceSize}`);

  const storageRoot = path.join(server.directory, 'courseware');
  const output = path.join(storageRoot, path.basename(result.url));
  const stat = await fs.stat(output);
  assert.equal(stat.size, result.size);
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', output], { encoding: 'utf8' });
  const info = probe.stderr || '';
  assert.match(info, /Video: h264/, info.slice(0, 500));
  assert.match(info, /1920x1080/, info.slice(0, 500));
  assert.match(info, /Audio: aac/, info.slice(0, 500));

  // 转换完成后只保留 H.264 MP4：原 HEVC/MOV 不得出现在课件目录、对象池或上传临时目录。
  const storedFiles = await listFiles(storageRoot);
  assert.ok(!storedFiles.some(file => /\.(mov|m4v|avi|webm|mkv|3gp)$/i.test(file)), `source video retained: ${storedFiles.join(', ')}`);
  assert.ok(storedFiles.some(file => file.endsWith('original.mp4')), 'converted MP4 should be stored in the object bundle');
  const tempFiles = await listFiles(path.join(server.directory, 'server', 'tmp', 'courseware'));
  assert.deepEqual(tempFiles, [], 'uploaded source and conversion temp files must be cleaned up');

  const list = await (await fetch(`${server.base}/api/courseware`, {
    headers: { Authorization: 'Bearer alice-test-token' }
  })).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].fileName, 'IMG_hevc.mp4');

  // 非视频/损坏视频不能绕过转码变成坏课件，失败后临时文件也必须清空。
  const broken = await upload('broken.mov', Buffer.from('not a real video'), 'video/quicktime');
  assert.equal(broken.status, 422);
  assert.match((await broken.json()).error, /视频转码失败/);
  assert.deepEqual(await listFiles(path.join(server.directory, 'server', 'tmp', 'courseware')), []);
});
