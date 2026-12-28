// 课件 HTTP 接口（与 Android 端 ExternalFileReceiver / MainActivity 使用同一组接口）。

// iOS 相册/文件选择器偶尔返回没有扩展名的临时文件（例如 name="video"、type="video/quicktime"）。
// 服务端按扩展名识别文件类型，上传前按 MIME 补上后缀，避免被误判为不支持的格式。
const UPLOAD_MIME_EXTENSIONS = Object.freeze({
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/mov': '.mov',
  'video/x-quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'video/m4v': '.m4v',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/mkv': '.mkv',
  'video/3gpp': '.3gp',
  'video/x-msvideo': '.avi',
  'video/avi': '.avi',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf'
});

function normalizedUploadFile(file) {
  const name = String(file?.name || '');
  const stem = name.replace(/\.+$/, '');
  if (!stem || /\.[a-z0-9]{1,8}$/i.test(stem)) return file;
  const type = String(file.type || '').split(';')[0].trim().toLowerCase();
  const extension = UPLOAD_MIME_EXTENSIONS[type];
  if (!extension) return file;
  try {
    return new File([file], `${stem}${extension}`, {
      type: file.type || 'application/octet-stream',
      lastModified: file.lastModified || Date.now()
    });
  } catch {
    return file;
  }
}

export class CoursewareClient {
  constructor({ apiBase, token }) {
    this.apiBase = apiBase; // 例如 http://host/myclass/api
    this.token = token;
  }

  setToken(token) {
    this.token = token;
  }

  async list(classId = '') {
    const query = classId ? `?classId=${encodeURIComponent(classId)}` : '';
    const data = await this.#request(`/courseware${query}`, { method: 'GET' });
    return Array.isArray(data?.items) ? data.items : [];
  }

  /**
   * 上传课件（multipart：file + displayNameBase64 + 可选 pdfPassword）。
   * @param {File} file
   * @param {(percent:number)=>void} onProgress
   * @param {AbortSignal} signal
   * @param {string} [uploadId]
   * @param {{ pdfPassword?: string }} [options]
   */
  upload(file, onProgress, signal, uploadId = '', options = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new Error('__ABORTED__')); return; }
      const uploadFile = normalizedUploadFile(file);
      const form = new FormData();
      form.append('displayNameBase64', toBase64Utf8(uploadFile.name));
      if (options && typeof options.pdfPassword === 'string' && options.pdfPassword) {
        form.append('pdfPassword', options.pdfPassword);
      }
      form.append('file', uploadFile, uploadFile.name);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.apiBase}/courseware`);
      xhr.responseType = 'text';
      if (this.token) xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
      if (uploadId) xhr.setRequestHeader('X-Upload-Id', uploadId);
      xhr.timeout = 30 * 60 * 1000;
      const abort = () => xhr.abort();
      xhr.onloadend = () => signal?.removeEventListener('abort', abort);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && typeof onProgress === 'function') {
          onProgress(event.loaded / event.total);
        }
      };
      // 请求体发完后，客户端已经无法再中止服务端转码；通知界面收起“取消”。
      xhr.upload.onload = () => {
        if (typeof onProgress === 'function') onProgress(1);
      };

      xhr.onload = () => {
        let payload = null;
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {
          payload = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && payload?.url) {
          resolve(payload);
          return;
        }
        const err = new Error(payload?.error || `课件上传失败：HTTP ${xhr.status}`);
        if (payload?.code) err.code = payload.code;
        if (payload?.needsPassword) err.needsPassword = true;
        reject(err);
      };

      xhr.onerror = () => reject(new Error('网络连接中断，请确认手机和服务器网络正常后重试'));
      xhr.onabort = () => reject(new Error('__ABORTED__'));
      xhr.ontimeout = () => reject(new Error('课件上传超时，请重试'));

      if (signal) {
        signal.addEventListener('abort', abort, { once: true });
      }
      xhr.send(form);
    });
  }

  async rename(id, title) {
    return this.#request(`/courseware/${encodeURIComponent(id)}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ title })
    });
  }

  async setPinned(id, pinned) {
    return this.#request(`/courseware/${encodeURIComponent(id)}/pin`, {
      method: 'PUT',
      body: JSON.stringify({ pinned: Boolean(pinned) })
    });
  }

  async saveProgress({ id = '', url = '', page = 1, pageCount = 1, classId = '' } = {}) {
    return this.#request('/courseware/progress', {
      method: 'PUT',
      body: JSON.stringify({ id, url, page, pageCount, classId })
    });
  }

  async remove(id) {
    return this.#request(`/courseware/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async #request(path, { method = 'GET', body = null } = {}) {
    const headers = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== null) headers['Content-Type'] = 'application/json';

    const response = await fetch(`${this.apiBase}${path}`, {
      method,
      headers,
      body: body === null ? undefined : body,
      cache: 'no-store'
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const error = new Error(payload?.error || `请求失败：HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }
}

/** 中文课件名需要 UTF-8 -> base64，服务端用 decodeBase64Utf8 还原 */
function toBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function coursewareFormatLabel(item) {
  if (item?.linkUrl) return '链接';
  if (item?.kind === 'html' || /\.html?(\?|$)/i.test(item?.url || '')) return '网页';
  const source = item?.originalUrl || item?.url || '';
  const ext = String(source).split('?')[0].split('.').pop();
  return ext && ext.length <= 5 ? ext.toUpperCase() : '文件';
}
