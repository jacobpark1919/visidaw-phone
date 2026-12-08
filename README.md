# VisiDAW phone web

This is the prototype HTTPS phone camera/WebRTC pairing site for VisiDAW.
The production entry point is `https://visidaw-phone.com` (redirects to `www.visidaw-phone.com`).

It is designed for Vercel:

- `index.html` opens the iPhone camera over HTTPS and sends it with WebRTC
- `desktop.html` receives the WebRTC stream and emits ordered protocol-2 recording chunks to VisiDAW
- `recorder-protocol.js` provides shared recording-duration and capture-boundary calculations
- `receiver-playout-worker.js` buffers and paces incoming encoded video before decoding
- `api/signal.js` stores temporary WebRTC offer/answer/ICE signaling messages
- `api/frame.js` is the older JPEG relay fallback/prototype endpoint
- `package.json` installs Vercel's KV client for serverless signaling storage

Vercel is only used for pairing/signaling. The WebRTC media path should connect peer-to-peer when the network allows it.

## Required Storage

For local development, use Node.js 18 or newer and run:

```sh
npm run dev
```

Open `http://localhost:8000/?s=local-test` for the phone page and
`http://localhost:8000/desktop.html?s=local-test` for the receiver. Use matching
explicit session values for each pair. In production, scan VisiDAW's pairing QR
code. Pages without a valid session cannot start a camera or receiver; the APIs
also reject missing/invalid sessions and the retired shared `manual` room.
The local server handles `/api/signal` with temporary in-memory storage, so
it needs no Redis credentials or package installation. Sessions expire after
ten minutes without a signaling write and reset when the server restarts.
The legacy `/api/frame` endpoint is not part of this local server.

A static server such as `python3 -m http.server` only previews the pages;
it cannot handle camera pairing and returns HTTP 501 for signaling POSTs.
The local server binds to your computer's loopback address. To test with an
actual phone, use the HTTPS deployment and its configured storage.
Zoom is available only when the camera/browser exposes an adjustable zoom
range; otherwise the slider remains visible but disabled.

### Hosted storage

Vercel serverless functions do not reliably share in-memory state between requests, so signaling needs Redis/KV storage.

Create a Vercel KV / Upstash Redis database. Vercel may add these environment variables automatically:

```text
KV_REST_API_URL
KV_REST_API_TOKEN
KV_REST_API_READ_ONLY_TOKEN
KV_URL
REDIS_URL
```

The relay uses Vercel's `@vercel/kv` client, which reads the `KV_*` variables automatically.

It also supports the equivalent Upstash names if you add them manually:

```text
UPSTASH_REDIS_REST_URL
UPSTASH_REDIS_REST_TOKEN
```

Without working KV variables, the phone page can open but WebRTC pairing will not complete.

## Deploy

Deploy this folder as the Vercel project root.

### VisiPLUG export save page

`save-video.html`, `save-video.js`, and `save-video.css` provide the HTTPS endpoint
for VisiPLUG's **Download to Photos** flow. Deploy these before installing a plugin build
that uses `/save-video.html`. They do not change camera pairing or signaling.

The plugin's local HTTP page automatically prepares the MP4 into a Blob as it opens. The first Photos tap
opens `https://www.visidaw-phone.com/save-video.html` with a random handoff nonce and
the local page's origin in the fragment. No media URL, transfer token, or video is
sent to the website. The two tabs check each other's exact origin, window identity,
and nonce before passing the Blob using `postMessage`. The HTTPS page then calls
`navigator.share({files: [file]})` directly from a fresh user tap. Keep the opener
relationship: do not add `noopener` or `Cross-Origin-Opener-Policy: same-origin` to
this flow. The page's CSP blocks network connections (`connect-src 'none'`).

This avoids iOS's fullscreen player and does not require an upload. iPhone users
still choose **Save Video** in the native share sheet. Android share targets vary.
Both pages keep Files first and Photos second, reserve status space below the
buttons, and keep both buttons visible while preparing. There is no intermediate
Continue button. Unsupported browsers, failed transfers, or files over 512 MiB retain the Files
download fallback. Internet is needed to load this small page; video transfer stays
local. Tests cover origin/nonce validation, actual-file sharing, cancellation and
unsupported browsers; physical-device acceptance still requires iPhone/Android.

After deployment, you can verify that KV is working by opening:

```text
https://visidaw-phone.com/api/frame?session=test&debug=1
```

It should return JSON with `"ok": true`.

After deployment, the desktop app expects:

```text
https://visidaw-phone.com
```

Before distributing a native build that requires recorder protocol 2, verify in the deployed receiver console:

```js
window.visidawRecorderProtocolVersion
```

It must return `2`. Run the receiver protocol tests with `npm test` before deployment.

The receiver exports `window.visidawStartWebRtcRecording` and
`window.visidawStopWebRtcRecording`, advertises
`window.visidawRecorderProtocolVersion`, and emits `visidawWebRtcVideo` events.
Deploy this receiver together with the matching VisiDAW desktop bridge rename;
older desktop builds using the previous bridge names will not receive its events.
Protocol version 2 and its timing limitations are unchanged by this rename.

If your Vercel URL changes, configure the desktop build with
`-DVISIDAW_PHONE_WEB_BASE_URL=https://your-phone-origin.example`.

## WebRTC Flow

1. In VisiDAW, choose `Phone as Webcam`.
2. VisiDAW embeds `desktop.html?s=<session>&embed=1&auto=1` in its video player.
3. Scan the QR from VisiDAW with the iPhone.
4. Tap `Start Camera`.
5. The embedded receiver starts automatically. When testing the standalone receiver page, click `Start Receiver`.

The QR URL identifies a reusable pairing session. If the phone page closes, scan
the same QR again and tap **Start Camera**. The receiver polls for the new offer,
closes the previous peer, and attaches the new stream without refreshing VisiDAW.
Disconnected video is cleared instead of leaving the last camera frame on screen.
An interrupted recording is finalized from its original stream; reconnecting does
not append a different phone stream to that take or automatically start a new take.

Each phone start has a separate `offerId`. Answers and candidate lists are stored
under that ID, with independent keys for each role. Candidate writes from each
page are serialized, so old in-flight writes cannot replace the current offer or
contaminate a new connection. Temporary signaling still expires after ten minutes;
opening the same URL creates fresh signaling without changing the QR session.
This is scoped to the desktop's current session, not a permanent device identity.

Deploy `index.html`, `desktop.html`, and `api/signal.js` together for reconnect
support. A receiver page already open from an older deployment must be reloaded
once to pick up the fix. Recorder protocol 2 and its timing convention are unchanged.
`npm test` covers repeat reconnects, stale callbacks/answers, delayed signaling writes,
failed handshake retries, and recording ownership. Before release, repeat
close/rescan/start on iPhone Safari and Android Chrome with the native receiver,
including an interrupted recording; mock tests do not qualify those devices.

Embedded mode fills the player, preserves the camera aspect ratio, and hides page
chrome and native video controls. It does not rely on the native readiness bridge
to apply its layout. Camera flips release the current capture device before
opening the other camera and replace the track on the existing WebRTC sender.
Overlapping flips are ignored; a failed switch attempts to restore the previous
camera without replacing the peer connection. Test repeated front/back flips
on iPhone Safari and Android Chrome, including during desktop recording, before
qualifying a deployment; mock tests cannot verify device capture behavior.

The embedded receiver records the remote stream with `MediaRecorder`. It assigns chunk sequence numbers before asynchronous reads, waits for the final `dataavailable` event and all reads, and then sends integrity and duration metadata to the native app for local storage and timeline insertion.

### Bursty phone video

Receivers with `RTCRtpScriptTransform` use a dedicated worker to hold incoming video
for 400 ms and release frames at their original 90 kHz RTP timestamp intervals.
This smooths short delivery stalls before both live preview and MediaRecorder;
it does not rewrite saved timestamps, change the recorder codec, or repair old takes.
The worker retains at most 64 encoded frames / 16 MiB, preserves genuine source
gaps and frame order, and handles RTP timestamp wrap. It is owned by the current
peer/track and terminated on replacement or track end. Loading, clock, queue, or
processing failures stop the affected feed and report an error for an active take;
they cannot silently become a complete recording. Browsers without transform
support retain the existing unbuffered path.

The tradeoff is additional live-preview latency. The buffer starts when the track
arrives, never at Record or Stop, and remains fixed during a take.
Record waits until the buffer has begun releasing video. Protocol 2 and
the native affine synchronization convention are unchanged: existing observed
capture/presentation latency and capture-boundary Stop account for the delayed
video. The requested 400 ms is not used as measured sync evidence. Phone sync
remains heuristic where exact timestamps are unavailable. Stalls exceeding the
buffer, sender/camera stalls, clock changes and decoder overload still require
real-device investigation; this is not a guarantee of uninterrupted recording.

Deploy `desktop.html` and `receiver-playout-worker.js` together. Existing receiver
pages need to reload to pick up the change. `npm test` covers burst pacing, true
gaps, wrap, memory limits, worker failures and connection ownership. Before
production qualification, record moving/count-aloud iPhone and Android takes at
both quality settings; check preview, A/V sync, Stop tails, playback/export,
camera flips, reconnects and a long take. Do not infer device qualification from
the synthetic WebKit test or unit tests.

On macOS, `swift tests/manual/receiver-playout.swift` opens a temporary WebKit
test window, generates moving 1080p video, introduces a 250 ms sender stall each
second, and records ten seconds with and without the real worker. It prints live
frame gaps and writes `baseline.webm` / `buffered.webm` into a fresh temporary
directory for FFprobe inspection. No camera, microphone or hosted signaling is
used. Check the reported received dimensions as WebRTC may adapt resolution.
Capture-latency metadata can be unavailable on synthetic streams; this harness
does not validate native audio/video sync. It is intentionally outside `npm test`.

## Video quality

Updated VisiDAW builds offer a Video Quality selector in the phone video drawer:
**1080p / 30 fps** by default, or **720p / 30 fps**. The phone also starts with an
ideal 1920 x 1080 camera request, capped at 30 fps. Actual dimensions may fall back
according to the phone/browser and network; VisiDAW displays inbound WebRTC
resolution/FPS rather than assuming the requested mode was delivered.

The ordered `visidaw-video-quality` data channel sends setting requests and recording
locks, with request IDs and acknowledgements. It does not carry media or use the
signaling backend for quality settings. Camera changes use `applyConstraints` on the
existing track. The receiver refuses to start video recording during an unresolved
quality change and refuses changes during recording/final chunk reads. Recorder
protocol v2, timestamps and synchronization behavior remain unchanged. Recorder
bitrate targets are 8 Mbps at 1080p and 5 Mbps at 720p; browser encoders may differ.

Deploy `index.html` and `desktop.html` together before distributing the matching
VisiDAW desktop build. Older receivers report quality selection unavailable; older
phone pages lack the control channel and can still record; the unavailable capability is reported after a timeout.
Run `npm test` for deterministic protocol coverage. Real iOS/Android recordings on
macOS and Windows are still required to qualify quality, sustained load and sync.
