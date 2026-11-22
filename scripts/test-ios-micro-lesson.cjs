// 微课录制（iPhone 网页版）端到端回归：真实服务器 + 真实浏览器 + 真实 MediaRecorder。
// 隔离数据，不读写正式账号或课件；截图与成片保存在系统临时目录。
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { startTestServer } = require('../server/testSupport');

const FFPROBE = process.env.FFPROBE_PATH || 'C:\\ffmpeg\\bin\\ffprobe.exe';
const FFMPEG = process.env.FFMPEG_PATH || 'C:\\ffmpeg\\bin\\ffmpeg.exe';

/** 现场生成一张 PNG（纯色块 + 边框），用来模拟学生发来的题目照片 */
function buildPngFixture(width, height, background, band) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const onBand = y > height * 0.25 && y < height * 0.32;
      const onBorder = x < 6 || y < 6 || x > width - 7 || y > height - 7;
      const [r, g, b] = onBorder ? band : onBand ? band : background;
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
    }
  }
  const table = (() => {
    const values = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      values[n] = c;
    }
    return values;
  })();
  const crc32 = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // color type: truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/** 现场生成一个 3 页 A4 横版测试 PDF（纯文本 + 一条色块），不依赖仓库里的任何课件 */
function buildPdfFixture(pageCount = 3) {
  const objects = [];
  const kids = [];
  for (let index = 0; index < pageCount; index += 1) {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    kids.push(`${pageId} 0 R`);
    const stream = [
      'BT /F1 36 Tf 60 380 Td (Micro Lesson Page ' + (index + 1) + ') Tj ET',
      '0.8 0.2 0.3 rg 60 240 480 20 re f'
    ].join('\n');
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 450] `
        + `/Resources << /Font << /F1 ${3 + pageCount * 2} 0 R >> >> /Contents ${contentId} 0 R >>`
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    });
  }
  objects.push({ id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' });
  objects.push({
    id: 2,
    body: `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`
  });
  objects.push({
    id: 3 + pageCount * 2,
    body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  });
  objects.sort((a, b) => a.id - b.id);

  let out = '%PDF-1.4\n';
  const offsets = [];
  for (const object of objects) {
    offsets.push(out.length);
    out += `${object.id} 0 obj\n${object.body}\nendobj\n`;
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function seedCourseware(server) {
  const upload = async (buffer, type, name, title) => {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type }), name);
    form.append('title', title);
    const response = await fetch(`${server.base}/api/courseware`, {
      method: 'POST',
      headers: { Authorization: 'Bearer alice-test-token' },
      body: form
    });
    assert.equal(response.status, 200, `fixture upload failed: ${title}`);
    return response.json();
  };
  await upload(buildPdfFixture(), 'application/pdf', '微课测试课件.pdf', '微课测试课件');
  // 两张"学生发来的题目照片"：竖版，用来验证图片模式与旋转
  await upload(buildPngFixture(600, 800, [242, 247, 255], [204, 51, 85]), 'image/png',
    '学生题目A.png', '学生题目A');
  await upload(buildPngFixture(600, 800, [255, 247, 242], [51, 102, 204]), 'image/png',
    '学生题目B.png', '学生题目B');
}

/** 拉服务器课件列表，等到出现满足条件的条目（微课是异步上传的） */
async function waitForCoursewareTitle(server, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`${server.base}/api/courseware`, {
      headers: { Authorization: 'Bearer alice-test-token' }
    });
    if (response.status === 200) {
      const payload = await response.json();
      const items = Array.isArray(payload) ? payload : (payload.items || payload.courseware || []);
      const hit = items.find((item) => predicate(String(item.title || ''), item));
      if (hit) return hit;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

function coursewareIsVideo(item) {
  return /\.(mp4|webm)$/i.test(String(item.url || '')) || /\.(mp4|webm)$/i.test(String(item.fileName || ''));
}

function probe(file) {
  const output = execFileSync(FFPROBE, [
    '-v', 'error',
    '-count_frames',
    '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,nb_read_frames',
    '-of', 'json',
    file
  ], { encoding: 'utf8' });
  const parsed = JSON.parse(output);
  return { streams: parsed.streams || [], format: parsed.format || {}, raw: output };
}

/**
 * 取一帧，返回颜色种类数：白板上写了一笔的成片不能只有一种颜色，
 * 用它来断言"笔迹确实被合成进视频"，而不只是文件能打开。
 */
function frameColorCount(file, atSeconds) {
  const buffer = execFileSync(FFMPEG, [
    '-v', 'error',
    '-ss', String(atSeconds),
    '-i', file,
    '-frames:v', '1',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-'
  ], { maxBuffer: 64 * 1024 * 1024 });
  const colors = new Set();
  for (let i = 0; i + 2 < buffer.length; i += 3 * 97) {
    colors.add((buffer[i] << 16) | (buffer[i + 1] << 8) | buffer[i + 2]);
  }
  return colors.size;
}

async function main() {
  const server = await startTestServer({ withWeb: true });
  const outputDir = path.join(os.tmpdir(), 'myclass-micro-lesson-proof');
  await fs.mkdir(outputDir, { recursive: true });
  let browser;
  try {
    await seedCourseware(server);
    browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required'
      ]
    });
    const context = await browser.newContext({
      viewport: { width: 414, height: 896 },
      hasTouch: true,
      acceptDownloads: true,
      permissions: ['microphone'],
      serviceWorkers: 'block'
    });
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* ignore */ }
      // 浏览器里没有系统分享面板，用桩记录"分享到其他软件"实际交出了哪个文件
      window.__sharedFiles = [];
      try {
        Object.defineProperty(navigator, 'canShare', {
          configurable: true,
          value: ({ files }) => Array.isArray(files) && files.length > 0
        });
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: async (data) => {
            window.__sharedFiles.push(data?.files?.[0]?.name || '');
          }
        });
      } catch { /* 不支持就算了，测试里会看到分享按钮隐藏 */ }
    });
    const errors = [];
    context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));

    // 教室大屏占一个课堂，拿到连接码
    const viewer = await context.newPage();
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => typeof state !== 'undefined' && Boolean(state.roomCode));
    const code = await viewer.evaluate(() => state.roomCode);

    const phone = await context.newPage();
    const dialogs = [];
    phone.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });
    await phone.goto(`${server.base}/ios/`);
    // 关键：录制微课不依赖课堂连接，停在连接页（已登录）就能进
    await phone.waitForFunction(() => !document.getElementById('viewConnect').hidden);

    // 1) 入口在主页「用户管理 → 录制微课」（不需要连接课堂），列表里白板必须排第一
    await phone.locator('#userManageButton').click();
    await phone.waitForFunction(() => !document.getElementById('userMenuDialog').hidden);
    await phone.locator('#userMenuRecord').click();
    await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
    await phone.waitForFunction(() => document.querySelectorAll('#recordListBody .cw-item').length >= 4);
    const titles = await phone.locator('#recordListBody .cw-item-name').allInnerTexts();
    assert.equal(titles[0], '白板', `白板必须排第一，实际：${titles.join(' / ')}`);
    assert.ok(titles.some((title) => title.includes('微课测试课件')), '未列出测试课件');
    assert.ok(titles.some((title) => title.includes('学生题目A')), '未列出图片课件');
    // 缩略图：PDF 和图片都要真的渲染出预览图，而不是只有"PDF / 图片"字样
    await phone.waitForFunction(
      () => Array.from(document.querySelectorAll('#recordListBody .file-thumbnail'))
        .filter((node) => node.querySelector('img')).length >= 2,
      { timeout: 30000 }
    ).catch(() => {
      throw new Error('录制微课列表没有渲染缩略图');
    });
    await phone.screenshot({ path: path.join(outputDir, 'record-list.png') });

    // 缩略图要落 IndexedDB：整页刷新/重开列表都不用重新渲染 PDF
    const savedThumbs = await phone.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open('myclass-thumbs', 1);
      open.onerror = () => resolve(-1);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('thumbs')) { resolve(0); return; }
        const req = db.transaction('thumbs', 'readonly').objectStore('thumbs').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(-1);
      };
    }));
    assert.ok(savedThumbs > 0, `缩略图没有写进 IndexedDB（count=${savedThumbs}）`);

    const openRecordItem = async (title) => {
      await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
      await phone.locator('#recordListBody .cw-item-main').filter({ hasText: title }).first().click();
      await phone.waitForFunction(() => !document.getElementById('viewRecord').hidden);
    };
    const finishAndSave = async (screenshotName) => {
      const waiting = phone.waitForEvent('download', { timeout: 20000 });
      await phone.locator('#recordFinish').click();
      await phone.getByRole('button', { name: '保存微课', exact: true }).click();
      const download = await waiting;
      const file = path.join(outputDir, `${screenshotName}-${download.suggestedFilename()}`);
      await download.saveAs(file);
      await phone.waitForFunction(() => !document.getElementById('recordSavedDialog').hidden);
      await phone.screenshot({ path: path.join(outputDir, `${screenshotName}-saved.png`) });
      return file;
    };

    // 2) 白板：录制中写一笔 → 完成 → 保存完弹窗里可以直接分享
    //    笔迹故意放在"开录之后"画：只有增量合成真的生效，这一段才会进画面
    await openRecordItem('白板');
    await phone.waitForFunction(() => !document.getElementById('recordInfiniteCanvas').hidden);
    const stage = await phone.locator('#recordStage').boundingBox();
    assert.equal(await phone.locator('#recordToggle').innerText(), '开始录制');
    await phone.locator('#recordToggle').click();
    await phone.waitForFunction(() => document.getElementById('recordToggle').textContent === '暂停录制');
    await phone.waitForTimeout(600);
    // Closing a save prompt resumes a running recording; canceling restart
    // preserves a paused recording instead of silently restarting the mic.
    await phone.locator('#recordFinish').click();
    await phone.locator('.app-dialog-close').click();
    await phone.waitForFunction(() => document.getElementById('recordToggle').textContent === '暂停录制');
    await phone.locator('#recordToggle').click();
    await phone.locator('#recordRestart').click();
    await phone.getByRole('button', { name: '保留当前录制', exact: true }).click();
    assert.equal(await phone.locator('#recordToggle').textContent(), '继续录制');
    await phone.locator('#recordToggle').click();
    await phone.mouse.move(stage.x + stage.width * 0.25, stage.y + stage.height * 0.35);
    await phone.mouse.down();
    for (let step = 1; step <= 12; step += 1) {
      await phone.mouse.move(
        stage.x + stage.width * (0.25 + 0.04 * step),
        stage.y + stage.height * (0.35 + 0.025 * step)
      );
    }
    await phone.mouse.up();
    await phone.waitForTimeout(600);
    await phone.screenshot({ path: path.join(outputDir, 'record-whiteboard.png') });
    const whiteboardFile = await finishAndSave('whiteboard');
    const whiteboardProbe = probe(whiteboardFile);
    const whiteboardVideo = whiteboardProbe.streams.find((stream) => stream.codec_type === 'video');
    const whiteboardAudio = whiteboardProbe.streams.find((stream) => stream.codec_type === 'audio');
    assert.ok(whiteboardVideo, '成片里没有视频轨');
    assert.ok(whiteboardAudio, '成片里没有音频轨（麦克风没录进去）');
    assert.ok(Number(whiteboardVideo.nb_read_frames) > 3, `成片帧数太少：${whiteboardVideo.nb_read_frames}`);
    assert.ok(Number(whiteboardProbe.format.duration) > 0.3, '成片时长为 0');
    const whiteboardColors = frameColorCount(whiteboardFile, 0.8);
    assert.ok(whiteboardColors > 2, `白板成片里看不到笔迹（颜色数 ${whiteboardColors}）`);

    // 保存后的小窗里「分享到其他软件」要能把成片交出去
    assert.equal(await phone.locator('#recordShareButton').isVisible(), true, '保存后没有分享按钮');
    await phone.locator('#recordShareButton').click();
    const shared = await phone.evaluate(() => window.__sharedFiles || []);
    assert.equal(shared.length, 1, `分享没有把文件交出去：${JSON.stringify(shared)}`);
    assert.ok(/\.mp4$/.test(shared[0]), `分享的不是 mp4：${shared[0]}`);
    await phone.locator('#recordSavedDone').click();

    // 2.5) 录完会自动传一份到课件列表：列表里出现名字以「微课 白板」开头的视频
    const libraryUpload = await waitForCoursewareTitle(server, (title) => title.startsWith('微课 白板'), 25000);
    assert.ok(libraryUpload, '微课没有自动上传到课件列表');
    assert.ok(coursewareIsVideo(libraryUpload), `上传的微课不是视频：${JSON.stringify(libraryUpload)}`);

    // 3) 课件：翻页 + 笔迹按页保存
    await openRecordItem('微课测试课件');
    await phone.waitForFunction(() => !document.getElementById('recordPageCanvas').hidden, { timeout: 20000 });
    assert.equal((await phone.locator('#recordPageLabel').innerText()).trim(), '第 1 / 3 页');
    await phone.locator('#recordNextPage').click();
    await phone.waitForFunction(() => document.getElementById('recordPageLabel').textContent.includes('第 2 / 3 页'));
    await phone.screenshot({ path: path.join(outputDir, 'record-courseware.png') });
    // 取景 = 整块舞台：先量下舞台比例，成片比例必须与它一致（所见即所录）
    const stageBox = await phone.locator('#recordStage').boundingBox();
    const stageAspect = stageBox.width / stageBox.height;
    await phone.locator('#recordToggle').click();
    await phone.waitForFunction(() => document.getElementById('recordToggle').textContent === '暂停录制');
    await phone.waitForTimeout(800);
    const coursewareFile = await finishAndSave('courseware');
    const coursewareProbe = probe(coursewareFile);
    const coursewareVideo = coursewareProbe.streams.find((stream) => stream.codec_type === 'video');
    assert.ok(coursewareVideo, '课件成片里没有视频轨');
    const ratio = Number(coursewareVideo.width) / Number(coursewareVideo.height);
    assert.ok(
      Math.abs(ratio - stageAspect) / stageAspect < 0.06,
      `课件成片比例应等于舞台比例 ${stageAspect.toFixed(3)}，实际 ${ratio.toFixed(3)}`
    );
    await phone.locator('#recordSavedDone').click();

    // 4) 图片：上一页/下一页在服务器图片之间切换，旋转按钮把照片转正
    await openRecordItem('学生题目A');
    await phone.waitForFunction(() => !document.getElementById('recordImageCanvas').hidden, { timeout: 20000 });
    assert.match((await phone.locator('#recordPageLabel').innerText()).trim(), /第 [12] \/ 2 张/);
    assert.equal((await phone.locator('#recordTitle').innerText()).trim(), '学生题目A');
    const beforeRotate = await phone.evaluate(() => {
      const canvas = document.getElementById('recordImageCanvas');
      return { width: canvas.clientWidth, height: canvas.clientHeight };
    });
    assert.ok(beforeRotate.height > beforeRotate.width, '竖版照片应当按竖版显示');
    await phone.locator('#recordRotateButton').click();
    await phone.waitForFunction(() => {
      const canvas = document.getElementById('recordImageCanvas');
      return canvas.clientWidth > canvas.clientHeight;
    });
    await phone.screenshot({ path: path.join(outputDir, 'record-image-rotated.png') });
    // 切到另一张图片（列表可能是 B 在 A 前面，两边都试）
    const nextEnabled = await phone.locator('#recordNextPage').isEnabled();
    await phone.locator(nextEnabled ? '#recordNextPage' : '#recordPrevPage').click();
    await phone.waitForFunction(() => /第 [12] \/ 2 张/.test(document.getElementById('recordPageLabel').textContent)
      && document.getElementById('recordTitle').textContent !== '学生题目A');
    await phone.locator('#recordToggle').click();
    await phone.waitForFunction(() => document.getElementById('recordToggle').textContent === '暂停录制');
    await phone.waitForTimeout(900);
    const imageFile = await finishAndSave('image');
    const imageProbe = probe(imageFile);
    const imageVideo = imageProbe.streams.find((stream) => stream.codec_type === 'video');
    assert.ok(imageVideo, '图片成片里没有视频轨');
    const imageColors = frameColorCount(imageFile, 0.6);
    assert.ok(imageColors > 2, `图片成片里看不到图片/笔迹（颜色数 ${imageColors}）`);
    await phone.locator('#recordSavedDone').click();

    // 4.5) 已存微课：录过的都留在库里，能播放、转发、删除
    await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
    await phone.locator('#recordListLibrary').click();
    await phone.waitForFunction(() => !document.getElementById('recordLibraryDialog').hidden);
    await phone.waitForFunction(
      () => document.querySelectorAll('#recordLibraryList .record-library-row').length >= 3
    );
    const libraryTitles = await phone.locator('#recordLibraryList .record-library-title').allInnerTexts();
    assert.ok(libraryTitles.some((title) => title.includes('白板')), `库里没有白板微课：${libraryTitles.join(' / ')}`);
    await phone.screenshot({ path: path.join(outputDir, 'record-library.png') });
    // 播放：点标题后视频应当拿到 blob 地址并显示出来
    await phone.locator('#recordLibraryList .record-library-main').first().click();
    await phone.waitForFunction(() => {
      const video = document.getElementById('recordLibraryVideo');
      return !video.hidden && String(video.currentSrc).startsWith('blob:');
    });
    // 转发：分享桩要能收到 mp4
    const beforeLibraryShare = shared.length;
    await phone.locator('#recordLibraryList .record-library-row').first()
      .locator('.tool').filter({ hasText: '转发' }).click();
    await phone.waitForFunction((count) => (window.__sharedFiles || []).length > count, beforeLibraryShare);
    const libraryShared = await phone.evaluate(() => window.__sharedFiles);
    assert.match(libraryShared[libraryShared.length - 1], /\.mp4$/, '库里转发出去的不是 mp4');
    // 删除：必须经过页面内确认框，不再使用无法旋转的浏览器弹窗。
    const beforeDelete = await phone.locator('#recordLibraryList .record-library-row').count();
    await phone.locator('#recordLibraryList .record-library-row').first()
      .locator('.tool').filter({ hasText: '删除' }).click();
    assert.match(await phone.locator('.app-dialog-message').textContent(), /删除后不能恢复/);
    await phone.locator('.app-dialog-confirm').click();
    await phone.waitForFunction(
      (count) => document.querySelectorAll('#recordLibraryList .record-library-row').length === count - 1,
      beforeDelete
    );
    assert.deepEqual(dialogs, [], '手机端不应出现浏览器原生弹窗');
    await phone.locator('#recordLibraryClose').click();
    await phone.waitForFunction(() => document.getElementById('recordLibraryDialog').hidden);

    // 5) 列表里上传课件：传完直接进录制页
    const uploadFile = path.join(outputDir, 'upload-fixture.png');
    await fs.writeFile(uploadFile, buildPngFixture(400, 300, [240, 255, 240], [10, 120, 60]));
    await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
    await phone.setInputFiles('#recordListFileInput', uploadFile);
    await phone.waitForFunction(
      () => !document.getElementById('viewRecord').hidden
        && document.getElementById('recordTitle').textContent.includes('upload-fixture'),
      { timeout: 20000 }
    );
    await phone.waitForFunction(() => !document.getElementById('recordImageCanvas').hidden);
    await phone.screenshot({ path: path.join(outputDir, 'record-uploaded.png') });
    await phone.locator('#recordBack').click();
    await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
    // 列表是异步重新拉的，等它真的出现这条课件
    await phone.waitForFunction(() => Array.from(document.querySelectorAll('#recordListBody .cw-item-name'))
      .some((node) => node.textContent.includes('upload-fixture')), { timeout: 15000 });

    // serviceWorkers: 'block' 会让 navigator.serviceWorker 访问报错，那是测试环境限制，不算页面问题
    const realErrors = errors.filter((message) => !/serviceWorker|Service worker/i.test(message));
    assert.deepEqual(realErrors, [], `页面脚本报错：${realErrors.join(' | ')}`);
    console.log(JSON.stringify({
      ok: true,
      whiteboard: { file: whiteboardFile, video: whiteboardVideo, audio: whiteboardAudio },
      courseware: { file: coursewareFile, video: coursewareVideo },
      dialogs,
      screenshots: outputDir
    }, null, 2));
  } finally {
    await browser?.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
