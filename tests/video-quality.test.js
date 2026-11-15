const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function page(filename) {
  const events = [], sent = [], timers = new Map(), elements = new Map();
  let nextTimer = 0;
  const channel = { label: "visidaw-video-quality", readyState: "open",
    send(value) { sent.push(JSON.parse(value)); }, close() {} };
  const peer = { createDataChannel() { return channel; },
    getStats: async () => new Map([[1, { type: "inbound-rtp", kind: "video",
      frameWidth: 720, frameHeight: 1280, framesPerSecond: 29.8 }]]) };
  const window = { location: { search: "?s=quality-test" }, cancelAnimationFrame() {},
    __JUCE__: { backend: { emitEvent(name, event) { events.push({ name, ...event }); } } } };
  const context = vm.createContext({ window, URLSearchParams, peerFixture: peer, channelFixture: channel,
    performance: { now: () => 1000 }, MediaStream: class {},
    setTimeout(fn) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, {});
      return elements.get(id);
    } } });
  const html = fs.readFileSync(path.join(__dirname, "..", filename), "utf8");
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  const run = (code) => vm.runInContext(code, context);
  return { window, run, context, peer, channel, sent, events, timers };
}

function phone() {
  const p = page("index.html");
  p.context.track = { getSettings: () => ({}), applyConstraints: async () => {} };
  p.run("peer = peerFixture; activeVideoTrack = track; attachQualityChannel(peer);");
  p.command = (value) => p.channel.onmessage({ data: JSON.stringify(value) });
  return p;
}
function receiver() {
  const r = page("desktop.html");
  r.run("connection = { peer: peerFixture, stream: {} }; remoteStream = connection.stream; peer = peerFixture;");
  r.connect = () => r.run("attachQualityChannel(connection, channelFixture)");
  r.reply = (value) => r.channel.onmessage({ data: JSON.stringify(value) });
  return r;
}
const request = (height = 720, requestId = "q1") => ({ type: "visidaw-quality-request", height, requestId });
const result = (requestId = "q1", success = true) => ({ type: "visidaw-quality-result", requestId, success });

test("phone defaults to 1080p30 and changes quality on the existing track without restarting capture", async () => {
  const p = phone();
  assert.equal(p.run("buildVideoConstraints().width.ideal"), 1920);
  assert.equal(p.run("buildVideoConstraints().height.ideal"), 1080);
  assert.equal(p.run("buildVideoConstraints().frameRate.max"), 30);
  let constraints;
  p.context.track.applyConstraints = async (value) => { constraints = value; };
  await p.command(request());
  assert.equal(constraints.width.ideal, 1280);
  assert.equal(constraints.height.ideal, 720);
  assert.equal(p.sent.at(-1).success, true);
  assert.equal(p.run("activeVideoTrack === track"), true);
});

test("phone rejects invalid commands, locked recording and overlapping camera operations", async () => {
  const p = phone();
  let changes = 0;
  p.context.track.applyConstraints = async () => { changes++; };
  await p.command(null);
  await p.command([]);
  await p.command(request(2160));
  assert.equal(p.sent.length, 0);
  await p.command({ type: "visidaw-quality-lock", locked: true });
  await p.command(request());
  assert.equal(p.sent.at(-1).success, false);
  await p.command({ type: "visidaw-quality-lock", locked: false });
  p.run("cameraSwitchInProgress = true");
  await p.command(request());
  assert.equal(p.sent.at(-1).success, false);
  assert.equal(changes, 0);
});

test("failed constraints retain the requested mode and stale completions cannot acknowledge a replacement peer", async () => {
  const p = phone();
  p.context.track.applyConstraints = async () => { throw Error("unsupported"); };
  await p.command(request());
  assert.equal(p.run("requestedVideoHeight"), 1080);
  assert.equal(p.sent.at(-1).success, false);
  let finish;
  p.context.track.applyConstraints = () => new Promise(resolve => { finish = resolve; });
  const pending = p.command(request());
  p.run("peer = {}");
  finish();
  await pending;
  assert.equal(p.sent.length, 1);
});

test("receiver retains the latest selection before pairing, applies it on connect and ignores stale acknowledgements", () => {
  const r = receiver();
  r.window.visidawSetVideoQuality(1080, "old");
  r.window.visidawSetVideoQuality(720, "q1");
  r.connect();
  assert.deepEqual(r.sent.at(-1), request());
  r.reply(result("old"));
  assert.equal(r.run("qualityPending"), true);
  r.reply(result());
  assert.equal(r.run("qualityPending"), false);
  assert.equal(r.events.at(-1).status, "ready");
});

test("receiver prevents starting a take during an in-flight quality change, including after timeout", () => {
  const r = receiver();
  r.connect();
  r.window.visidawSetVideoQuality(1080, "q1");
  r.window.visidawStartWebRtcRecording(12);
  assert.match(r.events.at(-1).message, /quality to finish/);
  [...r.timers.values()].at(-1)();
  assert.equal(r.run("qualityPending"), true);
  r.window.visidawStartWebRtcRecording(13);
  assert.match(r.events.at(-1).message, /quality to finish/);
});

test("receiver refuses changes through recording/finalization and admits an unsupported older phone after timeout", () => {
  const r = receiver();
  r.window.visidawSetVideoQualityLocked(true);
  r.window.visidawSetVideoQuality(720, "q1");
  assert.equal(r.events.at(-1).status, "error");
  assert.equal(r.run("requestedVideoHeight"), 1080);
  r.window.visidawSetVideoQualityLocked(false);
  r.window.visidawSetVideoQuality(1080, "q2");
  [...r.timers.values()].at(-1)();
  assert.equal(r.run("qualityPending"), false);
  assert.equal(r.events.at(-1).status, "unsupported");
  r.run("pendingChunkReads = 1");
  r.window.visidawSetVideoQuality(720, "q3");
  assert.equal(r.events.at(-1).status, "error");
});

test("received quality uses inbound stats, handles portrait, distinguishes unknown FPS and stops on disconnect", async () => {
  const r = receiver();
  r.connect();
  r.window.visidawSetVideoQuality(1080, "q1");
  r.reply(result());
  await r.run("reportReceivedQuality()");
  assert.equal(r.events.at(-1).width, 720);
  assert.equal(r.events.at(-1).height, 1280);
  assert.equal(r.events.at(-1).fps, 29.8);
  r.peer.getStats = async () => new Map([[1, { type: "inbound-rtp", kind: "video", frameWidth: 1080, frameHeight: 1920 }]]);
  await r.run("reportReceivedQuality()");
  assert.equal(r.events.at(-1).fps, undefined);
  const count = r.events.length;
  r.run("remoteStream = null");
  await r.run("reportReceivedQuality()");
  assert.equal(r.events.length, count);
});

test("end-to-end quality acknowledgement preserves recorder protocol and reports lower received resolution", async () => {
  const p = phone(), r = receiver();
  r.channel.send = value => { p.command(JSON.parse(value)); };
  p.channel.send = value => r.reply(JSON.parse(value));
  r.connect();
  r.window.visidawSetVideoQuality(1080, "q1");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.run("qualityPending"), false);
  await r.run("reportReceivedQuality()");
  assert.equal(r.events.at(-1).height, 1280);
  assert.equal(r.window.visidawRecorderProtocolVersion, 2);
});

test("zoom retains the chosen dimensions and 30fps ceiling", async () => {
  const p = phone();
  let applied;
  p.context.track.applyConstraints = async constraints => { applied = constraints; };
  p.run("requestedVideoHeight = 720; pendingZoom = 2");
  await p.run("applyZoom()");
  assert.equal(applied.height.ideal, 720);
  assert.equal(applied.width.ideal, 1280);
  assert.equal(applied.frameRate.max, 30);
  assert.equal(applied.advanced[0].zoom, 2);
});

test("losing the control channel during a camera mutation cannot unlock recording or admit another mutation", () => {
  const r = receiver();
  r.connect();
  r.window.visidawSetVideoQuality(720, "q1");
  r.channel.readyState = "closed";
  r.channel.onclose();
  assert.equal(r.run("qualityPending"), true);
  r.window.visidawSetVideoQuality(1080, "q2");
  assert.equal(r.run("requestedVideoHeight"), 720);
  r.window.visidawStartWebRtcRecording(14);
  assert.match(r.events.at(-1).message, /quality to finish/);
});

test("an already-open channel followed by its open event sends only one camera mutation", () => {
  const r = receiver();
  r.window.visidawSetVideoQuality(1080, "q1");
  r.connect();
  r.channel.onopen();
  assert.equal(r.sent.filter(command => command.type === "visidaw-quality-request").length, 1);
  assert.equal(r.run("qualityPending"), true);
});
