/* 纯 ES5 管理后台启动兼容层（兼容安卓 9 平板 Chrome 74 等老旧 WebView）：
 * 1) 补齐 Chrome 70-92 缺失的运行时 API（Object.hasOwn / replaceAll / replaceChildren / at / structuredClone / randomUUID 等）；
 * 2) 自动探测浏览器是否支持现代语法（?. / ?? / ||=）：
 *    - 现代设备按序加载原版 studentRoster.js / mistakeBook.js / admin.js（零开销）；
 *    - 老旧 WebView 自动降级加载预编译单文件 ./admin.legacy.js（Chrome 70+ 兼容，含全部模块与自动登录逻辑）。
 */
(function () {
  var g = typeof globalThis !== 'undefined' ? globalThis
    : (typeof window !== 'undefined' ? window : this);
  if (typeof globalThis === 'undefined') {
    try { g.globalThis = g; } catch (e) {}
  }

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
      return JSON.parse(JSON.stringify(value));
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

  // 探测是否支持现代语法（?. / ?? / ||=）
  var needLegacy = false;
  try {
    (new Function('var o={a:1}; o.a ||= 2; return (o?.a ?? 0);'))();
  } catch (e) {
    needLegacy = true;
  }

  var cur = document.currentScript;
  function appendScript(src) {
    if (!src) return;
    var s = document.createElement('script');
    s.src = src;
    s.async = false;
    document.body.appendChild(s);
  }

  if (needLegacy || (/[?&]legacy=1(?:&|$)/.test(window.location.search))) {
    g.__myclassLegacyMode = true;
    appendScript((cur && cur.getAttribute('data-legacy-src')) || './admin.legacy.js');
  } else {
    appendScript((cur && cur.getAttribute('data-roster-src')) || './studentRoster.js');
    appendScript((cur && cur.getAttribute('data-mistake-src')) || './mistakeBook.js');
    appendScript((cur && cur.getAttribute('data-admin-src')) || './admin.js');
  }
})();
