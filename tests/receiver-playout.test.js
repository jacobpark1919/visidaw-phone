const test = require("node:test");
const assert = require("node:assert/strict");
const { VideoPlayoutBuffer, delayMs, maximumFrames, maximumBytes } = require("../receiver-playout-worker");

function fixture() {
  let now = 0, nextId = 0;
  const timers = new Map(), output = [], errors = [];
  const buffer = new VideoPlayoutBuffer({
    now: () => now,
    schedule(fn, delay) { timers.set(++nextId, { due: now + delay, fn }); return nextId; },
    cancel: id => timers.delete(id),
    emit: frame => output.push({ frame, at: now }),
    fail: message => errors.push(message)
  });
  function advance(to) {
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > to) break;
      now = next[1].due; timers.delete(next[0]); next[1].fn();
    }
    now = to;
  }
  return { buffer, output, errors, timers, advance };
}
const frame = (timestamp, size = 10) => ({ timestamp, data: { byteLength: size } });

test("250 ms network stalls release every original frame on its source cadence", () => {
  const f = fixture(), frames = [];
  for (let i = 0; i < 300; ++i) {
    const captured = i * 1000 / 30;
    const arrival = Math.max(captured, Math.floor(captured / 1000) * 1000 + 250);
    f.advance(arrival);
    frames.push(frame(i * 3000));
    f.buffer.push(frames.at(-1));
    assert.ok(f.buffer.queue.length <= 20);
  }
  f.advance(11000);
  assert.equal(f.output.length, frames.length);
  f.output.forEach((value, i) => {
    assert.equal(value.frame, frames[i], "no cloning, timestamp rewriting or dropping");
    assert.ok(Math.abs(value.at - (250 + delayMs + i * 1000 / 30)) < 1e-7);
  });
  assert.deepEqual(f.errors, []);
  assert.equal(f.buffer.bytes, 0);
});

test("source gaps and variable frame intervals retain their elapsed time", () => {
  const f = fixture();
  for (const time of [0, 33, 70, 1200, 1235]) {
    f.advance(time); f.buffer.push(frame(time * 90));
  }
  f.advance(2000);
  assert.deepEqual(f.output.map(x => x.at), [400, 433, 470, 1600, 1635]);
});

test("RTP wrap and current metadata API preserve frame spacing", () => {
  const f = fixture(), first = 0xfffffff0;
  f.buffer.push(frame(first));
  f.advance(33);
  f.buffer.push({ getMetadata: () => ({ rtpTimestamp: (first + 3000) >>> 0 }), data: { byteLength: 20 } });
  f.advance(500);
  assert.equal(f.output.length, 2);
  assert.ok(Math.abs(f.output[1].at - f.output[0].at - 1000 / 30) < 1e-7);
});

test("memory and frame-count limits fail explicitly without releasing a partial delta-frame sequence", () => {
  for (const kind of ["bytes", "count"]) {
    const f = fixture();
    if (kind === "bytes") {
      f.buffer.push(frame(0, maximumBytes));
      f.buffer.push(frame(1, 1));
    } else {
      for (let i = 0; i <= maximumFrames; ++i) f.buffer.push(frame(0));
    }
    f.advance(5000);
    assert.equal(f.errors.length, 1);
    assert.equal(f.output.length, 0);
    assert.equal(f.buffer.bytes, 0);
    assert.equal(f.timers.size, 0);
  }
});

test("invalid or reversed clocks and implausible future timestamps fail without hanging", () => {
  for (const timestamp of [NaN, -1, 0x100000000, 1, 900000]) {
    const f = fixture();
    f.buffer.push(frame(180000));
    f.buffer.push(frame(timestamp));
    f.advance(20000);
    assert.equal(f.errors.length, 1);
    assert.equal(f.output.length, 0);
  }
});

test("H.264 presentation reordering retains decoder order and original timestamps", () => {
  const f = fixture();
  const frames = [0, 6000, 3000, 9000].map(t => frame(t));
  frames.forEach(value => f.buffer.push(value));
  f.advance(1000);
  assert.deepEqual(f.output.map(x => x.frame), frames);
  assert.deepEqual(f.errors, []);
  assert.equal(f.output[1].at, f.output[2].at);
  assert.equal(f.output[3].at, 500);
});

test("finalization drains queued frames; connection cancellation releases them immediately", async () => {
  const f = fixture();
  f.buffer.push(frame(0));
  let finished = false;
  const completion = f.buffer.finish().then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  f.advance(400); await completion;
  assert.equal(f.output.length, 1);
  assert.equal(finished, true);
  const cancelled = fixture();
  cancelled.buffer.push(frame(0));
  cancelled.buffer.stop(); cancelled.advance(500);
  assert.equal(cancelled.output.length, 0);
  assert.equal(cancelled.buffer.bytes, 0);
});

test("a decoder handoff failure cancels pending work and reports only once", () => {
  const f = fixture();
  f.buffer.emit = () => { throw Error("decoder closed"); };
  f.buffer.push(frame(0)); f.buffer.push(frame(3000));
  f.advance(1000); f.buffer.push(frame(6000));
  assert.equal(f.errors.length, 1);
  assert.equal(f.buffer.bytes, 0);
  assert.equal(f.timers.size, 0);
});
