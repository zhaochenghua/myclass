// 服务端视频统一转码为浏览器通用的 H.264/AAC MP4，最高 1080p。
// 只保留转码结果，不保存上传的原视频；临时文件由上传路由统一清理。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.avi', '.webm', '.mkv', '.3gp']);
const MAX_LONG_EDGE = 1920;
const MAX_SHORT_EDGE = 1080;

function resolveFfmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const names = process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'];
  const candidates = [];
  for (const name of names) candidates.push(path.join(__dirname, 'bin', name));
  if (process.platform === 'win32') {
    candidates.push('C:\\ffmpeg\\bin\\ffmpeg.exe');
  } else {
    candidates.push('/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg');
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* 继续查找 */ }
  }
  return 'ffmpeg';
}

function transcoderError(message, extra = {}) {
  return Object.assign(new Error(message), extra);
}

/**
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {{ffmpegPath?: string, preset?: string, crf?: number, timeoutMs?: number}} options
 * @returns {Promise<{path:string, size:number}>}
 */
function transcodeVideoToMp4(inputPath, outputPath, options = {}) {
  const ffmpeg = options.ffmpegPath || resolveFfmpegPath();
  const preset = options.preset || process.env.VIDEO_TRANSCODE_PRESET || 'veryfast';
  const crf = Number.isFinite(options.crf) ? options.crf : Number(process.env.VIDEO_TRANSCODE_CRF || 25);
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? options.timeoutMs
    : Number(process.env.VIDEO_TRANSCODE_TIMEOUT_MS || 20 * 60 * 1000);
  // 横屏视频限制在 1920x1080 内，竖屏限制在 1080x1920 内；小视频不放大。
  // force_divisible_by=2 保证 H.264/yuv420p 需要的偶数宽高。
  const scale = [
    `scale=w='if(gte(iw,ih),min(iw,${MAX_LONG_EDGE}),min(iw,${MAX_SHORT_EDGE}))'`,
    `h='if(gte(iw,ih),min(ih,${MAX_SHORT_EDGE}),min(ih,${MAX_LONG_EDGE}))'`,
    'force_original_aspect_ratio=decrease',
    'force_divisible_by=2'
  ].join(':');
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', inputPath,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-vf', scale,
    '-c:v', 'libx264', '-preset', preset, '-crf', String(Math.max(0, Math.min(51, crf))),
    '-maxrate', '6M', '-bufsize', '12M', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-movflags', '+faststart',
    outputPath
  ];

  return new Promise((resolve, reject) => {
    let child;
    let stderr = '';
    let settled = false;
    let timer = null;
    const cleanupOutput = () => fs.promises.rm(outputPath, { force: true }).catch(() => {});
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        cleanupOutput().finally(() => reject(error));
      } else {
        resolve(result);
      }
    };
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch (error) {
      finish(transcoderError(`无法启动视频转码：${error.message}`, { code: 'FFMPEG_NOT_FOUND' }));
      return;
    }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-8000);
    });
    child.on('error', (error) => {
      const missing = error.code === 'ENOENT';
      finish(transcoderError(
        missing ? `未找到 ffmpeg（${ffmpeg}），无法转码视频` : `视频转码进程异常：${error.message}`,
        { code: missing ? 'FFMPEG_NOT_FOUND' : error.code || 'FFMPEG_SPAWN_ERROR' }
      ));
    });
    child.on('close', async (code, signal) => {
      if (settled) return;
      if (code !== 0) {
        const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' | ');
        finish(transcoderError(
          `ffmpeg 转码失败（${signal || `code ${code}`}）${detail ? `：${detail}` : ''}`,
          { code: 'FFMPEG_FAILED' }
        ));
        return;
      }
      try {
        const stat = await fs.promises.stat(outputPath);
        if (!stat.size) throw new Error('转码结果为空');
        finish(null, { path: outputPath, size: stat.size });
      } catch (error) {
        finish(transcoderError(`视频转码结果无效：${error.message}`, { code: 'FFMPEG_EMPTY' }));
      }
    });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (child && !settled) child.kill('SIGKILL');
        finish(transcoderError('视频转码超时，请缩短视频后重试', { code: 'FFMPEG_TIMEOUT' }));
      }, timeoutMs);
    }
  });
}

module.exports = {
  VIDEO_EXTENSIONS,
  MAX_LONG_EDGE,
  MAX_SHORT_EDGE,
  resolveFfmpegPath,
  transcodeVideoToMp4
};
