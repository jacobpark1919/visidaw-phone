/* This page has no fetch/upload path. Its CSP also disallows network connections. */
(() => {
  'use strict';
  const save = document.getElementById('save');
  const download = document.getElementById('download');
  const status = document.getElementById('status');
  const params = new URLSearchParams(window.location.hash.slice(1));
  const channel = params.get('channel');
  const parentOrigin = params.get('origin');
  const parent = window.opener;
  let file, objectUrl, readyTimer, timeout;
  function localOrigin(value) {
    try {
      const url = new URL(value);
      const parts = url.hostname.split('.').map(Number);
      return url.origin === value && url.protocol === 'http:' && parts.length === 4 &&
        parts.every(x => Number.isInteger(x) && x >= 0 && x <= 255) &&
        (parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
         (parts[0] === 192 && parts[1] === 168) || url.hostname === '127.0.0.1');
    } catch (_) { return false; }
  }
  if (!parent || !localOrigin(parentOrigin) || !/^[a-f0-9]{32}$/.test(channel || '')) {
    status.textContent = 'Open this page using Download to Photos on your VisiPLUG download page.';
    return;
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (file || event.source !== parent || event.origin !== parentOrigin || !data ||
        data.type !== 'visiplug-photos-file' || data.channel !== channel) return;
    const blob = data.file;
    if (!(blob instanceof Blob) || blob.type !== 'video/mp4' || blob.size <= 0 || blob.size > 512 * 1024 * 1024) {
      status.textContent = 'This video could not be received. Return to the original tab and use Download to Files.';
      return;
    }
    const name = typeof data.name === 'string' ? data.name.replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 180) : 'VisiPLUG.mp4';
    file = new File([blob], /\.mp4$/i.test(name) ? name : name + '.mp4', { type: 'video/mp4' });
    clearInterval(readyTimer);
    clearTimeout(timeout);
    document.getElementById('filename').textContent = file.name;
    document.getElementById('detail').textContent = typeof data.detail === 'string' && data.detail.length < 100
      ? data.detail : 'MP4';
    objectUrl = URL.createObjectURL(file);
    download.href = objectUrl;
    download.download = file.name;
    download.removeAttribute('aria-disabled');
    let supported = false;
    try { supported = window.isSecureContext && !!navigator.share && !!navigator.canShare?.({ files: [file] }); } catch (_) {}
    save.disabled = !supported;
    status.textContent = supported ? 'Ready. Tap Download to Photos to open your phone’s share sheet.'
      : 'This browser cannot share video files. Download to Files, then use Share → Save Video on iPhone.';
    parent.postMessage({ type: 'visiplug-photos-received', channel }, parentOrigin);
  });
  save.addEventListener('click', async () => {
    if (!file || save.disabled) return;
    save.disabled = true;
    try {
      // Call synchronously from the tap. Awaiting a fetch first loses iOS activation.
      await navigator.share({ files: [file] });
      status.textContent = 'Share action completed. If you chose Save Video, find it in Photos.';
    } catch (error) {
      status.textContent = error?.name === 'AbortError' ? 'Cancelled. Your video is still ready to save.'
        : 'Could not open sharing. Try again, or Download to Files and use Share → Save Video.';
    } finally { save.disabled = false; }
  });
  const ready = () => parent.postMessage({ type: 'visiplug-photos-ready', channel }, parentOrigin);
  readyTimer = setInterval(ready, 500);
  timeout = setTimeout(() => {
    clearInterval(readyTimer);
    if (!file) status.textContent = 'No video received. Return to the original tab and tap Download to Photos again. Keep both tabs open.';
  }, 30000);
  ready();
})();
