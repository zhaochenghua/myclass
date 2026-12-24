/* 纯 ES5 启动兼容层：
 * 1) 为老旧 Android WebView（如安卓 9 自带 Chrome 74）补齐缺失的运行时 API；
 * 2) 自动探测浏览器是否支持现代语法（?. / ?? / ||=）：
 *    - 现代设备直接加载原版 ES 模块 ./js/app.js（零开销）；
 *    - 老旧 WebView 自动降级加载预编译单文件 ./js/app.legacy.js（兼容 Chrome 64+）；
 * 3) 若启动阶段仍发生脚本异常，在检测页显示具体报错与内核版本，避免无提示卡死。
 */
(function () {
  var g = typeof globalThis !== 'undefined' ? globalThis
    : (typeof window !== 'undefined' ? window : this);
  if (typeof globalThis === 'undefined') {
    try { g.globalThis = g; } catch (e) {}
  }

  // 标记 Chrome < 84（flex 容器不支持 gap），启用温和的 margin 间距兜底
  try {
    var ua = (navigator && navigator.userAgent) || '';
    var m = ua.match(/Chrome\/(\d+)/i);
    if (m && parseInt(m[1], 10) < 84 && document.documentElement) {
      document.documentElement.className += (document.documentElement.className ? ' ' : '') + 'legacy-flex-gap';
    }
  } catch (e) {}

  if (!Object.hasOwn) {
    Object.hasOwn = function (obj, prop) {
      return Object.prototype.hasOwnProperty.call(Object(obj), prop);
    };
  }

  if (!Object.fromEntries) {
    Object.fromEntries = function (iterable) {
      var out = {};
      if (!iterable) return out;
      if (Array.isArray(iterable)) {
        for (var i = 0; i < iterable.length; i++) {
          var pair = iterable[i];
          if (pair) out[pair[0]] = pair[1];
        }
        return out;
      }
      if (typeof Symbol !== 'undefined' && iterable[Symbol.iterator]) {
        var it = iterable[Symbol.iterator]();
        var step;
        while (!(step = it.next()).done) {
          if (step.value) out[step.value[0]] = step.value[1];
        }
      }
      return out;
    };
  }

  if (typeof Promise !== 'undefined' && !Promise.allSettled) {
    Promise.allSettled = function (promises) {
      var list = Array.prototype.slice.call(promises || []);
      return Promise.all(list.map(function (p) {
        return Promise.resolve(p).then(
          function (value) { return { status: 'fulfilled', value: value }; },
          function (reason) { return { status: 'rejected', reason: reason }; }
        );
      }));
    };
  }

  if (typeof queueMicrotask !== 'function') {
    g.queueMicrotask = function (cb) {
      Promise.resolve().then(cb).catch(function (err) {
        setTimeout(function () { throw err; }, 0);
      });
    };
  }

  function installAt(proto) {
    if (!proto || typeof proto.at === 'function') return;
    try {
      Object.defineProperty(proto, 'at', {
        configurable: true,
        writable: true,
        value: function at(n) {
          var len = this.length >>> 0;
          var idx = Number(n) || 0;
          idx = idx < 0 ? Math.ceil(idx) : Math.floor(idx);
          if (idx < 0) idx += len;
          if (idx < 0 || idx >= len) return undefined;
          return this[idx];
        }
      });
    } catch (e) {}
  }

  installAt(Array.prototype);
  installAt(String.prototype);
  var typedCtors = [
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
    'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array'
  ];
  for (var ti = 0; ti < typedCtors.length; ti++) {
    if (g[typedCtors[ti]] && g[typedCtors[ti]].prototype) {
      installAt(g[typedCtors[ti]].prototype);
    }
  }

  if (!String.prototype.replaceAll) {
    String.prototype.replaceAll = function (search, replacement) {
      if (search instanceof RegExp) {
        if (!search.global) throw new TypeError('replaceAll requires global RegExp');
        return this.replace(search, replacement);
      }
      var str = String(this);
      var needle = String(search);
      if (typeof replacement === 'function') {
        var escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return str.replace(new RegExp(escaped, 'g'), replacement);
      }
      return str.split(needle).join(String(replacement));
    };
  }

  function installReplaceChildren(proto) {
    if (!proto || typeof proto.replaceChildren === 'function') return;
    try {
      Object.defineProperty(proto, 'replaceChildren', {
        configurable: true,
        writable: true,
        value: function replaceChildren() {
          while (this.firstChild) this.removeChild(this.firstChild);
          for (var i = 0; i < arguments.length; i++) {
            var node = arguments[i];
            if (node === null || node === undefined) continue;
            this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node);
          }
        }
      });
    } catch (e) {}
  }
  if (typeof Element !== 'undefined') installReplaceChildren(Element.prototype);
  if (typeof Document !== 'undefined') installReplaceChildren(Document.prototype);
  if (typeof DocumentFragment !== 'undefined') installReplaceChildren(DocumentFragment.prototype);

  if (typeof Blob !== 'undefined') {
    if (typeof Blob.prototype.arrayBuffer !== 'function') {
      Blob.prototype.arrayBuffer = function () {
        var blob = this;
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = function () { reject(reader.error || new Error('Blob read failed')); };
          reader.readAsArrayBuffer(blob);
        });
      };
    }
    if (typeof Blob.prototype.text !== 'function') {
      Blob.prototype.text = function () {
        var blob = this;
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(String(reader.result || '')); };
          reader.onerror = function () { reject(reader.error || new Error('Blob read failed')); };
          reader.readAsText(blob);
        });
      };
    }
  }

  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = function structuredClonePolyfill(value) {
      var seen = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
      function clone(val) {
        if (val === null || typeof val !== 'object') return val;
        if (seen && seen.has(val)) return seen.get(val);
        if (val instanceof Date) return new Date(val.getTime());
        if (val instanceof RegExp) return new RegExp(val.source, val.flags);
        if (typeof ArrayBuffer !== 'undefined') {
          if (val instanceof ArrayBuffer) return val.slice(0);
          if (ArrayBuffer.isView(val)) {
            if (val instanceof DataView) {
              return new DataView(val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength));
            }
            return new val.constructor(val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength));
          }
        }
        if (Array.isArray(val)) {
          var arr = new Array(val.length);
          if (seen) seen.set(val, arr);
          for (var i = 0; i < val.length; i++) arr[i] = clone(val[i]);
          return arr;
        }
        if (typeof Map !== 'undefined' && val instanceof Map) {
          var map = new Map();
          if (seen) seen.set(val, map);
          val.forEach(function (v, k) { map.set(clone(k), clone(v)); });
          return map;
        }
        if (typeof Set !== 'undefined' && val instanceof Set) {
          var set = new Set();
          if (seen) seen.set(val, set);
          val.forEach(function (v) { set.add(clone(v)); });
          return set;
        }
        var obj = {};
        if (seen) seen.set(val, obj);
        var keys = Object.keys(val);
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          obj[key] = clone(val[key]);
        }
        return obj;
      }
      return clone(value);
    };
  }

  if (g.crypto && typeof g.crypto.randomUUID !== 'function') {
    try {
      g.crypto.randomUUID = function () {
        var bytes = new Uint8Array(16);
        if (g.crypto.getRandomValues) {
          g.crypto.getRandomValues(bytes);
        } else {
          for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = [];
        for (var j = 0; j < 16; j++) {
          hex.push((bytes[j] < 16 ? '0' : '') + bytes[j].toString(16));
        }
        return hex.slice(0, 4).join('') + '-' + hex.slice(4, 6).join('') + '-' +
          hex.slice(6, 8).join('') + '-' + hex.slice(8, 10).join('') + '-' + hex.slice(10, 16).join('');
      };
    } catch (e) {}
  }

  // 启动异常兜底：避免极端老旧环境脚本崩溃后永久静默卡在“正在检测校园投屏服务…”
  function reportBootFailure(detailText) {
    if (g.__myclassApp) return;
    try {
      var msgEl = document.getElementById('networkMessage');
      var detailEl = document.getElementById('networkDetail');
      var retryBtn = document.getElementById('networkRetry');
      var clearBtn = document.getElementById('networkClearCache');
      if (msgEl) msgEl.textContent = '页面启动失败，请点击下方重试或清除缓存';
      if (detailEl) {
        var uaMatch = ((navigator && navigator.userAgent) || '').match(/Chrome\/[\d.]+/i);
        detailEl.textContent = (detailText || '脚本初始化超时') + (uaMatch ? '（内核 ' + uaMatch[0] + '）' : '');
        detailEl.hidden = false;
      }
      if (retryBtn && !retryBtn.__bootBound) {
        retryBtn.__bootBound = true;
        retryBtn.addEventListener('click', function () { window.location.reload(); });
      }
      if (clearBtn && !clearBtn.__bootBound) {
        clearBtn.__bootBound = true;
        clearBtn.addEventListener('click', function () {
          try {
            if (g.MyClassNative && typeof g.MyClassNative.clearWebCache === 'function') {
              g.MyClassNative.clearWebCache();
            }
          } catch (e) {}
          var sep = window.location.href.indexOf('?') >= 0 ? '&' : '?';
          window.location.replace(window.location.href + sep + 'cb=' + Date.now());
        });
      }
    } catch (e) {}
  }

  window.addEventListener('error', function (ev) {
    if (!g.__myclassApp) {
      var msg = (ev && ev.message) || '脚本加载错误';
      reportBootFailure(msg);
    }
  });

  // 探测是否支持现代语法（?. / ?? / ||=）
  var needLegacy = false;
  try {
    (new Function('var o={a:1}; o.a ||= 2; return (o?.a ?? 0);'))();
  } catch (e) {
    needLegacy = true;
  }

  var currentScript = document.currentScript;
  var version = (currentScript && currentScript.getAttribute('data-app-version')) || '20261224-webview74';
  var loader = document.createElement('script');
  if (needLegacy) {
    g.__myclassLegacyMode = true;
    loader.src = './js/app.legacy.js?v=' + encodeURIComponent(version);
  } else {
    loader.type = 'module';
    loader.src = './js/app.js?v=' + encodeURIComponent(version);
  }
  loader.onerror = function () {
    reportBootFailure('无法加载主程序脚本（' + loader.src + '）');
  };
  document.body.appendChild(loader);
})();
