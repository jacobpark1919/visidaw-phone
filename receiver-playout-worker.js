/* Pace encoded video before decoding, using the sender's 90 kHz RTP clock.
 * This is a bounded transport buffer, not an audio/video synchronization model.
 * Never rewrite frame timestamps, drop delta frames, or change their order.
 */
(function (root) {
  "use strict";
  const delayMs = 400;
  const maximumFrames = 64;
  const maximumBytes = 16 * 1024 * 1024;

  class VideoPlayoutBuffer {
    constructor({ now, schedule, cancel, emit, fail }) {
      Object.assign(this, { now, schedule, cancel, emit, fail });
      this.queue = [];
      this.bytes = 0;
      this.timer = null;
      this.lastTimestamp = null;
      this.sourceElapsedMs = 0;
      this.lastDueMs = 0;
      this.originMs = 0;
      this.stopped = false;
      this.finishing = false;
      this.finished = null;
    }

    push(frame) {
      if (this.stopped || this.finishing) return;
      // Older implementations expose timestamp directly; newer ones use metadata.
      const metadata = typeof frame.getMetadata === "function" ? frame.getMetadata() : {};
      const timestamp = metadata.rtpTimestamp ?? frame.timestamp;
      const bytes = frame.data.byteLength;
      if (!Number.isInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffff) {
        this.abort("Phone video has no usable RTP timestamp.");
        return;
      }
      if (this.lastTimestamp === null) {
        this.originMs = this.now() + delayMs;
      } else {
        // Signed modular difference handles the normal uint32 RTP wrap (~13 h).
        const delta = (timestamp - this.lastTimestamp) | 0;
        // Encoded frames are delivered in decode order. H.264 can briefly move
        // backward in presentation time; keep its decoder dependencies in order.
        if (delta < -90000) {
          this.abort("Phone video clock changed. Reconnect the phone.");
          return;
        }
        this.sourceElapsedMs += delta / 90;
      }
      this.lastTimestamp = timestamp;
      const due = Math.max(this.lastDueMs, this.originMs + this.sourceElapsedMs);
      this.lastDueMs = due;
      if (this.queue.length >= maximumFrames || bytes > maximumBytes - this.bytes
          || due - this.now() > 2000) {
        this.abort("Phone video buffering exceeded its limit. Reconnect the phone.");
        return;
      }
      this.queue.push({ frame, bytes, due });
      this.bytes += bytes;
      if (this.timer === null) this.drain();
    }

    drain() {
      this.timer = null;
      if (this.stopped) return;
      try {
        while (this.queue.length) {
          const next = this.queue[0];
          const wait = next.due - this.now();
          if (wait > 0) {
            this.timer = this.schedule(() => this.drain(), wait);
            return;
          }
          this.queue.shift();
          this.bytes -= next.bytes;
          this.emit(next.frame);
        }
        if (this.finishing) this.finished?.();
      } catch (_) {
        this.abort("Phone video playback worker failed. Reconnect the phone.");
      }
    }

    finish() {
      this.finishing = true;
      if (!this.queue.length || this.stopped) return Promise.resolve();
      return new Promise(resolve => { this.finished = resolve; });
    }

    stop() {
      this.stopped = true;
      if (this.timer !== null) this.cancel(this.timer);
      this.timer = null;
      this.queue = [];
      this.bytes = 0;
      this.finished?.();
    }

    abort(message) {
      if (this.stopped) return;
      this.stop();
      this.fail(message);
    }
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { VideoPlayoutBuffer, delayMs, maximumFrames, maximumBytes };
    return;
  }

  root.onrtctransform = event => {
    let controller;
    let reported = false;
    let playing = false;
    const fail = message => {
      if (reported) return;
      reported = true;
      controller?.error(new Error(message));
      root.postMessage({ type: "error", message });
    };
    const buffer = new VideoPlayoutBuffer({
      now: () => performance.now(),
      schedule: (fn, delay) => setTimeout(fn, delay), cancel: id => clearTimeout(id),
      emit: frame => {
        controller.enqueue(frame);
        if (!playing) {
          playing = true;
          root.postMessage({ type: "playing" });
        }
      }, fail
    });
    const transform = new TransformStream({
      start(value) { controller = value; },
      transform(frame) { buffer.push(frame); },
      flush() { return buffer.finish(); }
    });
    event.transformer.readable.pipeThrough(transform).pipeTo(event.transformer.writable)
      .then(() => buffer.stop(), () => {
        buffer.stop();
        fail("Phone video processing stopped. Reconnect the phone.");
      });
    root.postMessage({ type: "ready" });
  };
})(typeof self !== "undefined" ? self : globalThis);
