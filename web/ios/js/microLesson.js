// 微课录制（iOS 网页版）
//
// 不是录屏：调用方把「课件页 + 笔迹层」按固定帧率重画到一块合成画布上，
// 这里把画布 captureStream 成视频轨、叠上麦克风音轨，交给系统 MediaRecorder 编码。
// iOS Safari 没有 getDisplayMedia，这也是网页端唯一能"录内容"的路子；
// 好处是工具栏、系统弹窗都不会进画面，和安卓端 MediaCodec 那套口径一致。

import { prepareMicrophoneFullscreen, microphoneFullscreenSettled } from './fullscreen.mjs?v=20261123-micfullscreen';

export const MICRO_LESSON_FPS = 30;
const VIDEO_BITS_PER_SECOND = 1500000;
const MAX_FRAME_EDGE = 1280;

// 优先选 MP4（Safari 与新版 Chromium WebView 均支持，微信/QQ/钉钉转发播放兼容性最好）；回退到 webm。
const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42001E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm'
];

/** 当前浏览器是否具备录制微课所需的全部能力 */
export function microLessonRecordingSupported() {
  const canvasProto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
  return Boolean(
    typeof window.MediaRecorder === 'function' &&
      canvasProto &&
      typeof canvasProto.captureStream === 'function' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

/**
 * 按内容显示区域的宽高比算出录制画布尺寸（长边对齐 1280，宽高取偶数）
 */
export function recordFrameSize(width, height) {
  const safeWidth = Math.max(16, Math.round(width) || 16);
  const safeHeight = Math.max(16, Math.round(height) || 16);
  const longest = Math.max(safeWidth, safeHeight);
  // 手机竖屏的画板只有几百 CSS 像素，直接按 1:1 录会得到很糊的成片；
  // 这里允许放大到长边 1280（课件页本身是 1600px 渲染的，放大不吃画质）。
  const scale = Math.min(3, MAX_FRAME_EDGE / longest);
  return {
    width: Math.max(16, Math.round((safeWidth * scale) / 2) * 2),
    height: Math.max(16, Math.round((safeHeight * scale) / 2) * 2)
  };
}

// ---------------------------------------------------------------- 本地微课库
// 网页端没法往"文件"里追加索引，成片就存在浏览器自己的 IndexedDB 里：
// 「已存微课」打开时直接读库，能播放、删除、转发；下载到"文件"的那份是额外拷贝。

const LIBRARY_DB = 'myclass-micro-lessons';
const LIBRARY_STORE = 'lessons';

function openLibraryDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持本地保存'));
      return;
    }
    const request = indexedDB.open(LIBRARY_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LIBRARY_STORE)) {
        db.createObjectStore(LIBRARY_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地微课库'));
  });
}

async function withLibraryStore(mode, run) {
  const db = await openLibraryDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(LIBRARY_STORE, mode);
      const store = transaction.objectStore(LIBRARY_STORE);
      let result;
      try {
        result = run(store);
      } catch (error) {
        reject(error);
        return;
      }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const microLessonLibrary = {
  supported() {
    return typeof indexedDB !== 'undefined';
  },

  /** 存一条成片（含 blob），列表按时间倒序 */
  async add(entry) {
    await withLibraryStore('readwrite', (store) => store.put(entry));
    return entry;
  },

  async list() {
    const entries = await withLibraryStore('readonly', (store) => requestResult(store.getAll()));
    return (entries || []).slice().sort((a, b) => b.createdAt - a.createdAt);
  },

  async remove(id) {
    await withLibraryStore('readwrite', (store) => store.delete(id));
  }
};

export class MicroLessonRecorder {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.canvas  合成画布（尺寸由调用方定）
   * @param {MediaStream} options.stream  canvas.captureStream 出来的流
   * @param {() => void} options.drawFrame 每帧重画一次合成画布
   * @param {() => boolean} [options.shouldDraw] 返回 false 表示画面没变，可跳过这一帧
   * @param {number} [options.fps]
   */
  constructor({ canvas, stream, drawFrame, shouldDraw, fps = MICRO_LESSON_FPS }) {
    this.canvas = canvas;
    this.stream = stream;
    this.drawFrame = drawFrame;
    this.shouldDraw = shouldDraw || null;
    this.fps = fps;
    this.mediaRecorder = null;
    this.chunks = [];
    this.state = 'idle';
    this.audioEnabled = false;
    this.micStream = null;
    this.timer = 0;
    this.startedAt = 0;
    this.pausedTotalMs = 0;
    this.pausedAt = 0;
    this.onStop = null;
  }

  get recording() {
    return this.state === 'recording';
  }

  get paused() {
    return this.state === 'paused';
  }

  get active() {
    return this.state === 'recording' || this.state === 'paused';
  }

  /** 有效录制时长（不含暂停） */
  get durationMs() {
    if (!this.startedAt) return 0;
    const now = performance.now();
    const paused = this.pausedTotalMs + (this.state === 'paused' ? now - this.pausedAt : 0);
    return Math.max(0, now - this.startedAt - paused);
  }

  get mimeType() {
    return this.mediaRecorder?.mimeType || this.requestedMime || 'video/webm';
  }

  /**
   * 开始录制：先画一帧保证首帧不是空白，再叠麦克风、启动编码。
   * @returns {Promise<boolean>} audioEnabled 是否录到了麦克风
   */
  async start() {
    if (this.mediaRecorder) return this.audioEnabled;
    this.drawFrame?.();
    // 麦克风自己一路：和视频轨合到同一个 MediaStream，MediaRecorder 一并编码
    const wasFullscreen = await prepareMicrophoneFullscreen();
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      for (const track of this.micStream.getAudioTracks()) this.stream.addTrack(track);
      this.audioEnabled = true;
    } catch {
      this.audioEnabled = false;
    } finally {
      microphoneFullscreenSettled(wasFullscreen);
    }
    this.requestedMime = MIME_CANDIDATES.find((type) => {
      try {
        return MediaRecorder.isTypeSupported?.(type) !== false;
      } catch {
        return false;
      }
    }) || '';
    const options = { videoBitsPerSecond: VIDEO_BITS_PER_SECOND };
    if (this.requestedMime) options.mimeType = this.requestedMime;
    this.mediaRecorder = new MediaRecorder(this.stream, options);
    this.chunks = [];
    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };
    this.mediaRecorder.onstop = () => {
      const type = this.mediaRecorder?.mimeType || this.requestedMime || 'video/webm';
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      this.onStop?.({ blob, mimeType: type, durationMs: this.durationMs, audioEnabled: this.audioEnabled });
    };
    this.mediaRecorder.start(1000);
    this.startedAt = performance.now();
    this.pausedTotalMs = 0;
    this.pausedAt = 0;
    this.state = 'recording';
    this.#startFrameLoop();
    return this.audioEnabled;
  }

  pause() {
    if (this.state !== 'recording') return;
    this.state = 'paused';
    this.pausedAt = performance.now();
    this.#stopFrameLoop();
    try {
      this.mediaRecorder?.pause();
    } catch {
      /* 个别浏览器不支持暂停，画面已经停更，影响不大 */
    }
  }

  resume() {
    if (this.state !== 'paused') return;
    this.pausedTotalMs += performance.now() - this.pausedAt;
    this.pausedAt = 0;
    this.state = 'recording';
    try {
      this.mediaRecorder?.resume();
    } catch {
      /* ignore */
    }
    this.#startFrameLoop();
  }

  /**
   * 结束并交付成片。
   * @returns {Promise<{blob: Blob, mimeType: string, durationMs: number, audioEnabled: boolean}|null>}
   */
  stop() {
    const recorder = this.mediaRecorder;
    if (!recorder) return Promise.resolve(null);
    if (this.state === 'paused' && this.pausedAt) {
      this.pausedTotalMs += performance.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.state = 'idle';
    this.#stopFrameLoop();
    const durationMs = this.durationMs;
    const audioEnabled = this.audioEnabled;
    return new Promise((resolve) => {
      this.onStop = (result) => {
        resolve({ ...result, durationMs, audioEnabled });
      };
      try {
        recorder.stop();
      } catch {
        resolve(null);
      }
      this.#releaseTracks();
    });
  }

  /** 丢弃当前录制（重新录制 / 不保存） */
  cancel() {
    if (this.state === 'paused' && this.pausedAt) {
      this.pausedTotalMs += performance.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.state = 'idle';
    this.#stopFrameLoop();
    this.onStop = null;
    try {
      this.mediaRecorder?.stop();
    } catch {
      /* ignore */
    }
    this.mediaRecorder = null;
    this.chunks = [];
    this.#releaseTracks();
  }

  /**
   * 合成帧循环。
   *
   * 有变化时按目标帧率合成，静止时每 400ms 补一帧以降低耗电。
   * 用累计截止时间避免 RAF 的 16.7ms 取整导致 30fps 降成 20fps。
   * 一次慢帧只让出下一个时隙，不得反复沿用它的耗时停更到 400ms。
   */
  #startFrameLoop() {
    this.#stopFrameLoop();
    this.running = true;
    const interval = 1000 / Math.max(1, Math.min(60, this.fps));
    let lastDrawAt = 0;
    let nextFrameAt = 0;
    const tick = (now) => {
      if (!this.running) return;
      this.timer = requestAnimationFrame(tick);
      if (now + 0.5 < nextFrameAt) return;
      const dirty = this.shouldDraw ? this.shouldDraw() : true;
      if (!dirty && now - lastDrawAt < 400) return;
      const started = performance.now();
      this.drawFrame?.();
      const cost = performance.now() - started;
      lastDrawAt = now;
      // Advance past missed slots without a burst of catch-up draws.
      nextFrameAt = nextFrameAt ? nextFrameAt + Math.max(1, Math.floor((now + 0.5 - nextFrameAt) / interval) + 1) * interval : now + interval;
      if (cost > interval * 0.8) nextFrameAt = Math.max(nextFrameAt, now + interval * 2);
    };
    this.timer = requestAnimationFrame(tick);
  }

  #stopFrameLoop() {
    this.running = false;
    if (!this.timer) return;
    cancelAnimationFrame(this.timer);
    this.timer = 0;
  }

  #releaseTracks() {
    try {
      this.mediaRecorder = null;
      for (const track of this.stream.getVideoTracks()) track.stop();
      for (const track of this.stream.getAudioTracks()) track.stop();
      this.micStream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    this.micStream = null;
  }
}
