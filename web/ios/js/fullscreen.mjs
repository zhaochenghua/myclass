export const nativeFullscreen = () => document.fullscreenElement || document.webkitFullscreenElement;
export const fullscreenRequest = () => document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;

// Older WebKit methods return void before the transition finishes. Observe the
// actual state, and always settle even when permission UI swallows an event.
export function changeNativeFullscreen(enter) {
  const method = enter ? fullscreenRequest() : document.exitFullscreen || document.webkitExitFullscreen;
  if (!method) return Promise.reject(new Error('Fullscreen unavailable'));
  return new Promise((resolve, reject) => {
    let done = false;
    const events = ['fullscreenchange', 'webkitfullscreenchange'];
    const errors = ['fullscreenerror', 'webkitfullscreenerror'];
    const finish = error => {
      if (done) return;
      done = true; clearTimeout(timeout); clearInterval(poll);
      events.forEach(name => document.removeEventListener(name, check));
      errors.forEach(name => document.removeEventListener(name, fail));
      error ? reject(error) : resolve();
    };
    const check = () => { if (!!nativeFullscreen() === enter) finish(); };
    const fail = () => finish(new Error('Fullscreen rejected'));
    const timeout = setTimeout(() => finish(new Error('Fullscreen timed out')), 1800);
    const poll = setInterval(check, 50);
    events.forEach(name => document.addEventListener(name, check));
    errors.forEach(name => document.addEventListener(name, fail));
    // Invoke synchronously inside the user's click, preserving user activation.
    try { Promise.resolve(method.call(enter ? document.documentElement : document)).then(check, finish); }
    catch (error) { finish(error); }
  });
}

export async function prepareMicrophoneFullscreen() {
  const wasFullscreen = !!nativeFullscreen();
  if (!wasFullscreen) return false;
  // An already-granted microphone normally needs no permission sheet.
  try {
    if ((await navigator.permissions?.query({ name: 'microphone' }))?.state === 'granted') return true;
  } catch { /* iOS versions without microphone permission queries. */ }
  // Close native fullscreen deliberately before iOS opens its permission sheet.
  // Re-entry must come from a fresh click after the sheet, not an async callback.
  try { await changeNativeFullscreen(false); } catch { /* Microphone must still work. */ }
  return wasFullscreen;
}

export function microphoneFullscreenSettled(wasFullscreen) {
  window.dispatchEvent(new CustomEvent('appmediapermissionchange', { detail: { wasFullscreen } }));
}
