const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const channel = 'a'.repeat(32), origin = 'http://192.168.1.2:5555';
function page({ supported = true, opener = true, hash, error } = {}) {
  const elements = {}, messages = [], shares = [], listeners = {};
  const parent = { postMessage: (...args) => messages.push(args) };
  const element = id => elements[id] ||= { disabled: id === 'save', hidden: false, ariaDisabled: id === 'download',
    removeAttribute: name => { if (name === 'aria-disabled') elements[id].ariaDisabled = false; },
    addEventListener: (_, fn) => { elements[id].click = fn; } };
  const window = { opener: opener ? parent : null, isSecureContext: true,
    location: { hash: hash || '#' + new URLSearchParams({ channel, origin }) },
    addEventListener: (name, fn) => { listeners[name] = fn; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../save-video.js'), 'utf8'), {
    window, document: { getElementById: element }, Blob, File, URL, URLSearchParams,
    navigator: { canShare: () => supported, share: data => { shares.push(data); return error ? Promise.reject(error) : Promise.resolve(); } },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}
  });
  const receive = (overrides = {}) => listeners.message({ source: parent, origin,
    data: { type: 'visiplug-photos-file', channel, name: 'Take.mp4', file: new Blob(['abc'], { type: 'video/mp4' }) }, ...overrides });
  return { elements, messages, shares, parent, receive };
}
test('accepts only the originating tab, origin and nonce; shares the actual MP4 from the tap', async () => {
  const p = page();
  assert.equal(p.messages[0][0].type, 'visiplug-photos-ready');
  p.receive({ source: {} }); p.receive({ origin: 'https://wrong.example' });
  p.receive({ data: { type: 'visiplug-photos-file', channel: 'wrong' } });
  assert.equal(p.elements.save.disabled, true);
  p.receive();
  assert.equal(p.elements.save.disabled, false);
  assert.equal(p.elements.download.hidden, false);
  assert.equal(p.elements.download.ariaDisabled, false);
  const pending = p.elements.save.click();
  assert.equal(p.shares.length, 1, 'share is called before the event handler yields');
  assert.ok(p.shares[0].files[0] instanceof File);
  assert.equal(await p.shares[0].files[0].text(), 'abc');
  await pending;
  assert.equal(p.elements.save.disabled, false);
});
test('cancellation preserves the file and allows another share attempt', async () => {
  const p = page({ error: { name: 'AbortError' } }); p.receive();
  await p.elements.save.click();
  assert.match(p.elements.status.textContent, /Cancelled/);
  assert.equal(p.elements.save.disabled, false);
  await p.elements.save.click(); assert.equal(p.shares.length, 2);
});
test('unsupported sharing provides a file download, never a fullscreen player', () => {
  const p = page({ supported: false }); p.receive();
  assert.equal(p.elements.save.disabled, true);
  assert.equal(p.elements.download.hidden, false);
  assert.equal(p.elements.download.ariaDisabled, false);
  assert.match(p.elements.status.textContent, /cannot share video/);
  const html = fs.readFileSync(path.join(__dirname, '../save-video.html'), 'utf8');
  assert.ok(!html.includes('<video'));
  assert.ok(html.includes("connect-src 'none'"));
});
test('direct visits and nonlocal senders cannot initiate the handoff', () => {
  for (const options of [{ opener: false }, { hash: '#' + new URLSearchParams({ channel, origin: 'https://evil.example' }) }]) {
    const p = page(options);
    assert.equal(p.messages.length, 0);
    assert.match(p.elements.status.textContent, /Open this page using/);
  }
});

test('both download buttons keep the same positions before and after receiving a video', () => {
  const p = page();
  assert.equal(p.elements.download.hidden, false);
  assert.equal(p.elements.download.ariaDisabled, true);
  p.receive();
  assert.equal(p.elements.download.hidden, false);
  const html = fs.readFileSync(path.join(__dirname, '../save-video.html'), 'utf8');
  assert.ok(html.indexOf('id="download"') < html.indexOf('id="save"'));
  assert.ok(html.indexOf('id="save"') < html.indexOf('id="status"'));
});
