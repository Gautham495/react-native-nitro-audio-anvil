<a href="https://gauthamvijay.com">
  <picture>
    <img alt="react-native-nitro-audio-anvil" src="./docs/img/banner.png" />
  </picture>
</a>

# react-native-nitro-audio-anvil

**React Native Nitro Module** for **corruption-proof, long-form microphone recording** — PCM straight through an on-device AAC-LC encoder into ADTS segments and a live HLS manifest, `fsync`ed as it goes. Built for the 60–90 minute recordings that must survive incoming calls, backgrounding, force-quits and dead batteries — and stream live to your object store while they happen.

---

> [!NOTE]
>
> - This library was originally created for my production app, where we record **long conversations — 60 to 90 minutes** — on the phone that is also, well, a phone.
> - We started on `expo-audio`, and it served its purpose: it got us recording in an afternoon, and for short clips it is exactly the right tool. Then a customer took an incoming call 40 minutes into a recording. The encoder was torn down mid-write, the `.m4a` never got its index written, and the file was unrecoverable. Nobody did anything wrong — a container that needs a finalize step is simply the wrong shape for a recording that can be interrupted at any second.
> - **Losing an audio file is worse than most other failures**, because there is no retry. The customer already spoke. The moment is gone. If we lose the bytes, we lose the meeting — and with it any transcript, summary, action item or downstream analysis that depended on it. Everything else in a recording pipeline (transcription, upload, storage) can be retried. The recording itself cannot.
> - Anvil is built with **fault tolerance as the first design constraint, not a nice-to-have**. There is no container index and no finalize step: PCM is encoded frame-by-frame into **ADTS AAC-LC**, whose frames are self-describing — every frame carries its own header. A `.aac` file is a valid, playable file at every instant, not just at `stop()`. Segments are rotated every `segmentDurationMs` and `fsync`ed twice a second. A **live HLS manifest** is rewritten (tmp + rename + directory `fsync`) after every segment, so a call, a crash or a power cut costs you at most half a second of audio — never a file. On next launch, `discoverOrphanedRecordings()` walks the folder, validates every referenced segment as parseable ADTS, salvages any trailing unreferenced segment, and hands back a `RecoveredRecording` you can **resume**, **finalize** or **discard**.
> - Because the format is HLS out of the box, the same segments that survive crashes also **stream live to R2 (or any object store) during recording**. A per-segment sync agent PUTs each `.aac` and rewrites `manifest.m3u8` as it lands; anyone with the manifest URL can play the recording live in `hls.js`, `react-native-video` or AVPlayer while you're still capturing — including while the phone is locked in someone's pocket, which has its own rules (see [Streaming from the background](#-streaming-from-the-background)).
>
> **What you get out of the box:**
>
> - Mono ADTS AAC-LC capture — every segment is a playable file the moment `fsync` returns, no container to finalize
> - Live HLS manifest rewritten after every segment, sealed with `#EXT-X-ENDLIST` on `stop()`
> - **Folder-per-recording** layout under a `recordingId` you own — one folder, one manifest, one clean object-key prefix for uploads
> - Segmentation every `segmentDurationMs` (default 6 s), rotated on pause, interruption and input-device change
> - Native handling of calls, Siri, alarms, media-server reset (iOS), audio-focus loss and capture-silenced (Android)
> - **Auto-resume with exponential backoff** when another app releases the mic — WhatsApp, Voice Memos, Siri, phone calls
> - **Deferred-resume-on-foreground** for the case where the interruption ends while your app is backgrounded (both platforms have known bugs here — Anvil works around them)
> - `PCMChunk` stream (default 100 ms) for streaming speech-to-text, with sequence numbers so gaps are detectable
> - Overlapping `SpeakerWindow` stream (default 1.5 s / 750 ms hop) for speaker labelling or diarization
> - `Anvil.concatenate(dir, recordingId, out)` to stitch segments into one `.aac` without re-encoding (byte-copy of ADTS payloads)
> - `Anvil.discoverOrphanedRecordings(dir)` — folder-level recovery with manifest verification and ADTS frame scanning
> - Resume across a crash: `Anvil.createRecorder({ recordingId, resume: true, ... })` picks up in the same folder, adds `#EXT-X-DISCONTINUITY` on parameter changes
> - `Anvil.retryPendingUploads(dir)` for a second, independent recovery queue: files written locally but never confirmed uploaded via `.uploaded` sentinels
> - Foreground-service notification on Android, `audio` background mode on iOS
>
> **What this library does NOT do** (by design):
>
> - **No transcription, no VAD, no speaker embedding, no summarization.** The `PCMChunk` and `SpeakerWindow` streams hand you the bytes; you pick the model and where it runs (cloud, on-device with ExecuTorch, whatever).
> - **No upload transport.** Anvil emits `addSegmentCompletedListener` and `addManifestUpdatedListener` events with the file paths; you write the HTTP layer. The example's [`hlsSyncAgent.ts`](./example/src/hlsSyncAgent.ts) and [`uploaderBridge.ts`](./example/src/uploaderBridge.ts) are a working reference, and the presigning route is shown [below](#the-backend-route). Anvil owns the disk; JS owns the network.
> - **No playback.** Any HLS player works — the example hands you a link that opens the stream in the `hls.js` web player, and `react-native-video` or AVPlayer take the same manifest URL. Individual `.aac` segments play in VLC, ffmpeg, browsers or anything that speaks `audio/aac`; concatenated archives play everywhere.
>
> If your app needs to record something long, on the same device that can be interrupted at any second, and you cannot afford to lose it — this is the recorder. If you also need to stream it live to an object store while it's happening, this is that too.

---

## 📦 Installation

```bash
yarn add react-native-nitro-audio-anvil react-native-nitro-modules
cd ios && pod install
```

> [!IMPORTANT]
>
> - **iOS**: Fully tested and production-ready ✅
>   - `AVAudioEngine` capture → `AVAudioConverter` PCM→AAC-LC → ADTS wrapping
>   - `AVAudioSession` interruption / route / media-server-reset handling, `.default` mode
>   - CallKit call detection, `audio` background mode
>   - Auto-resume with exponential backoff (200 ms → 400 ms → 800 ms → 1.6 s → 3.2 s) when foreground
>   - See [iOS quirks](./ios-quirks.md) for platform-specific gotchas (background reactivation bug, CarPlay, Bluetooth chaos, AAC-LC bitrate ceiling)
> - **Android**: Fully tested and production-ready ✅
>   - `AudioRecord` on a dedicated audio thread → `MediaCodec` AAC-LC encoder → ADTS wrapping
>   - Microphone foreground service
>   - Audio focus + `isClientSilenced` interruption detection
>   - Auto-resume with exponential backoff (300 ms → 600 ms → 1.2 s → 2.4 s → 4.8 s) when foreground
>   - Requires Android 7.0+ (API 24+)
>   - See [OEM quirks](./oem-quirks.md) for per-brand walkthroughs (Xiaomi, Huawei, Oppo, Vivo, OnePlus, Samsung, and more)
> - Tested on React Native 0.85+ with the New Architecture (required by Nitro Modules). PRs welcome for lower RN versions.
> - Supported OS versions: iOS 15.1+ (iOS 26 and 27 included) and Android 7.0 (API 24) through Android 16 (API 36). Android 17's background audio rules are covered under [Permissions → Android](#android).

### Upgrading to 3.0.0

```bash
yarn add react-native-nitro-audio-anvil@^3.0.0
cd ios && pod install
```

**No JavaScript API changes.** Every method, config field and listener is the same as in 2.x; 3.0.0 is a native release. On Expo, run `npx expo prebuild --clean` after upgrading so the new manifest is merged.

What changed:

- **Android: the library manifest now declares the recording service.** 2.x shipped an empty `AndroidManifest.xml`, so `AnvilRecordingService` was never declared, no microphone foreground service ever started, and Android silenced recording as soon as the phone locked. See [Android](#android) for the manifest.
- **Android: `start()` must be called while the app is in the foreground** (with `keepAwakeInBackground: true`). It now rejects with a clear error instead of starting a recording Android would silence. It also rejects if the service is missing from your merged manifest.
- **Auto-resume after calls works on Android.** The interruption no longer gave up the audio focus that delivers the "ended" signal. Android 10+ also resumes when another app stops using the mic, and Android 12+ when a call hangs up.
- **Native resume on foreground, both platforms.** A recording left interrupted resumes on its own when the app becomes active. The JS `AppState` pattern from 2.x is no longer needed (it still works if you keep it).
- **iOS 27: the new audio-session lifecycle notifications** when built with Xcode 27, the legacy interruption notification otherwise. **iOS 26: high-quality AirPods recording** (`bluetoothHighQualityRecording`, falling back to the hands-free profile).
- **iOS: segments finished after a pause or interruption are protected by a background task**, so a backgrounded app is not suspended halfway through the write.

---

## 🎥 Demo

<table>
  <tr>
    <th align="center">🍏 iOS Demo</th>
    <th align="center">🤖 Android Demo</th>
  </tr>
  <tr>
    <td align="center">
    <img src="./docs/videos/iOS.gif" width="300" alt="Demo GIF" />
    </td>
     <td align="center">
    <img src="./docs/videos/android.gif" width="300" alt="Demo GIF" />
    </td>
  </tr>
</table>

The example app records with Anvil, streams each segment live to Cloudflare R2 via a Worker that mints presigned PUT URLs, and shows a **Listen** section with a link you can copy, share or open: it plays the stream in the [hls.js](https://github.com/video-dev/hls.js) web player while you're still recording.

> [!NOTE]
>
> The example streams to my R2 bucket via a public Worker, and serves the manifest back from `https://hls-streaming.gauthamvijay.com/<recordingId>/manifest.m3u8`, so you can run it end-to-end without setting up any backend. Uploaded recordings are deleted after 3 days.
>
> ```tsx
> const BASE_URL = 'https://api.gauthamvijay.com/r2-uploader';
> const HLS_PUT_URL = `${BASE_URL}/hls-put-url`;
> const HLS_PUBLIC_BASE = 'https://hls-streaming.gauthamvijay.com';
> ```

---

## 📚 Documentation

For long-form microphone recording, the library itself is only half the story. The other half is knowing the platform quirks that affect background audio.

| Doc                                     | When to read                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| [iOS quirks](./ios-quirks.md)           | Before shipping on iOS — background reactivation bug, CarPlay, Bluetooth, bitrate ceiling |
| [OEM quirks](./oem-quirks.md)           | Before shipping on Android — per-brand setup for Xiaomi, Huawei, Oppo, Vivo, and more     |
| [Troubleshooting](./troubleshooting.md) | When something breaks — symptom-first debugging with hypothesis and fix per symptom       |
| [Recovery](./recovery.md)               | Folder-per-recording layout, `discoverOrphanedRecordings`, resume/finalize/discard        |

Every real-world quirk we have hit — background reactivation permanent-fail on iOS, HyperOS killing foreground services, WhatsApp holding the mic HAL, sample rate changes on Bluetooth route, AAC-LC bitrate ceiling at low sample rates — is documented in one of these files. If you hit something not covered, file an issue and it will land here.

---

## 🧠 Overview

| Feature                     | Implementation                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| Format                      | Mono ADTS AAC-LC, self-describing frames, no container index, no finalize step             |
| Layout                      | Folder-per-recording under a caller-owned `recordingId`; one `manifest.m3u8` + `NNNNN.aac` |
| Durability                  | `fsync` every `fsyncIntervalMs` (default 500 ms); manifest rewritten tmp+rename+dir-fsync  |
| Segmentation                | New file every `segmentDurationMs`, on pause, interruption and route change                |
| Live streaming              | HLS out of the box — same segments feed local disk and per-file sync agent to your CDN     |
| Phone calls / Siri / alarms | Segment finalized **before** the OS takes the mic; event emitted                           |
| Auto-resume                 | Exponential backoff retry when the OS releases the mic — foreground-gated                  |
| Bluetooth / headset changes | Route event + segment rotation so no file mixes two input devices                          |
| Background recording        | iOS `audio` background mode / Android microphone foreground service                        |
| Crash & force-quit recovery | `discoverOrphanedRecordings` → `RecoveredRecording[]` with three verbs                     |
| Live PCM stream             | `PCMChunk`s (default 100 ms) for streaming speech-to-text, with sequence numbers           |
| Speaker windows             | Overlapping `SpeakerWindow`s (default 1.5 s / 750 ms hop) for speaker labelling            |
| Stitching                   | `concatenate(dir, id, out)` byte-copies ADTS payloads — no re-encoding, no quality loss    |
| Upload recovery             | Sync agent writes `.uploaded` sentinels; `retryPendingUploads` returns what didn't ship    |
| Storage guard               | Warning event below a configurable free-space threshold                                    |
| Threading                   | One owner thread per recorder, no locks, no JS-thread blocking                             |

---

## 🛡️ Fault tolerance, in detail

Every design decision in Anvil starts from the question "what happens if the process disappears right now?" Here is the answer for each failure mode:

| Failure                                                 | What Anvil does                                                                                                                                                                                                                    | What you get back                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Incoming phone call                                     | iOS `AVAudioSession.interruptionNotification` / Android audio focus loss → current segment is finalized (encoded, `fsync`ed, manifest updated) before the OS takes the mic                                                         | An `interruption` event with a valid `.aac` path, then optional auto-resume |
| Another app takes the mic (WhatsApp, Voice Memos, Siri) | Segment finalized before the OS reassigns the mic; when the other app releases it, native retries with exponential backoff until it succeeds or gives up                                                                           | Recording resumes seamlessly when the other app is done                     |
| Bluetooth headset connect / disconnect                  | Route change → current segment finalized so no file mixes two input devices. On iOS 26+, supported AirPods record at full bandwidth (`bluetoothHighQualityRecording`), falling back to the hands-free profile elsewhere            | A `routeChange` event and a fresh segment for the new device                |
| App backgrounded / screen locked                        | iOS `audio` background mode / Android microphone foreground service keeps the capture running                                                                                                                                      | Recording continues; timer keeps advancing; segments keep landing           |
| Interruption ends while app is backgrounded             | iOS only lets an app (re)start recording in the foreground; Android only without the microphone service. Native emits a "deferred" error and resumes on its own when the app becomes active                                        | Recording resumes the moment the user opens the app                         |
| App force-quit                                          | Whatever was `fsync`ed is on disk. Every ADTS frame that made it is self-describing and playable. Discovery salvages any trailing unreferenced segment.                                                                            | Every segment written, up to the last 500 ms                                |
| Process crash / OOM kill                                | Same as force-quit — nothing to finalize, nothing to lose except the last 500 ms                                                                                                                                                   | Same as above                                                               |
| Device reboot / battery dies                            | Same as force-quit                                                                                                                                                                                                                 | Same as above                                                               |
| Streaming upload fails mid-recording                    | JS-owned sync agent handles retries with its own policy (see [Streaming from the background](#-streaming-from-the-background)). Anvil records success via `.uploaded` sentinels; `retryPendingUploads` returns what didn't confirm | The queue you drain on next launch                                          |
| Free space low                                          | Warning event on `start()` and every rotation, before it becomes an error                                                                                                                                                          | Time to prompt the user or rotate off the device                            |

There is no moov atom, no encoder state, no finalize step to skip. Every ADTS frame is self-describing; the manifest is rewritten atomically; the file on disk is always a valid AAC/HLS artifact, at every instant.

---

## 🔁 Interruption handling, in detail

Real-world microphone interruptions are messier than the OS docs suggest. Anvil handles the full matrix:

**Native side (both platforms):**

- On interruption begin: stop capture, finalize the current segment (under a background-task assertion on iOS, so a backgrounded app is not suspended halfway through the write), and emit an `interruption` event with `phase: 'began'` and a valid `.aac` path for what was recorded up to that moment. The recorder moves to `interrupted`.
- On interruption end with the OS-provided `shouldResume` flag: retry `resume()` with exponential backoff (5 attempts, ~6 seconds in total) until it succeeds.
- Where the end signal comes from:
  - **iOS 27+:** the lifecycle notifications Apple introduced in iOS 27: `didBecomeInactiveNotification` (a system deactivation is the interruption) and `resumptionRecommendationNotification` (`.shouldResume` / `.shouldNotResume`). Used when the app is built with Xcode 27 or later.
  - **iOS 26 and earlier** (or an app built with Xcode 26): the legacy `interruptionNotification` with `shouldResume`, which Apple deprecates from iOS 27. Anvil observes one set or the other, never both.
  - **Android:** audio focus coming back (calls, most voice apps); on Android 10+, the microphone becoming free again when the other app stops recording (voice-note recorders that never took focus); and on Android 12+, the audio mode returning to normal when a phone or VoIP call hangs up (`OnModeChangedListener`), for dialers that never hand focus back.
- **If the app is in the background when the interruption ends**, the resume is deferred: native emits an error with the message `"Auto-resume deferred — bring app to foreground to continue"`. Apple only lets an app start recording while it is in the foreground, and re-activating the session from the background fails (typically with error `560557684`, `'!int'`). On Android this applies only when `keepAwakeInBackground` is off; with the microphone service running, Anvil resumes in the background.
- **Native resume on foreground:** whenever an interruption is pending under `onInterruption: 'resume'`, the app becoming active resumes the recording natively, after a 300 ms settle. This also covers the case Apple documents as possible: an interruption whose "ended" notification never arrives.

**JS side (your app):** nothing is required. The `interruption` and error events are there so the UI can show what happened. If you already wired the older `AppState` pattern below, it keeps working: a second `resume()` after native has already resumed rejects with a `state` error, which you can ignore.

```ts
recorder.addInterruptionListener((e) => {
  if (e.phase === 'began')
    showBanner('Paused by another app; it resumes on its own');
});
recorder.addErrorListener((error) => {
  if (error.message?.includes('Auto-resume deferred')) {
    showBanner('Open the app to continue recording');
  }
});
```

If you call `resume()` yourself, check for `recorder.state === 'interrupted'` (after an interruption) as well as `'paused'` (after your own `pause()`).

**The end result** is that every real-world interruption scenario resolves cleanly:

- Short interruptions (Siri, quick calls): instant auto-resume
- Medium interruptions (WhatsApp voice notes): retry with backoff, resumes within a few seconds
- Long interruptions with your app backgrounded: deferred, resumes natively the moment the user returns to your app
- Uncooperative other apps holding the mic too long: 5 tries with backoff, then another round each time the app becomes active, or the user taps Resume

The example app shows the events in its activity log. See [`example/src/App.tsx`](./example/src/App.tsx).

> [!TIP]
>
> - **iOS-specific quirks** (no reactivation from the background after an interruption, CarPlay routing chaos, media services reset, AAC-LC bitrate ceiling at low sample rates) are documented in [ios-quirks.md](./ios-quirks.md). Read this before shipping on iOS.
> - **Android OEM quirks** (Xiaomi/HyperOS, Huawei, Oppo, Vivo, Realme, OnePlus, Samsung) may still kill your foreground service on screen-off despite everything the library does. This is a device-level setting the user has to change — see [oem-quirks.md](./oem-quirks.md) for a per-brand walkthrough, or link users to [dontkillmyapp.com](https://dontkillmyapp.com/) which stays up to date with each OEM's UI changes.
> - **Something not working?** See [troubleshooting.md](./troubleshooting.md) for symptom-first debugging.

---

## ⚙️ Basic Usage

```ts
import { Anvil, type AnvilRecorder } from 'react-native-nitro-audio-anvil';

if ((await Anvil.requestPermission()) !== 'granted') return;

const recordingId = `rec-${Date.now()}`; // yours to own — meeting id, call id, uuid, anything
// that's a single path segment (no /, \, .., NUL, ≤256 chars)

const recorder: AnvilRecorder = await Anvil.createRecorder({
  outputDirectory: `${documentDirectory}/recordings`, // plain path or file:// URL
  recordingId,
  segmentDurationMs: 6_000,
  fsyncIntervalMs: 500,
  sampleRate: 48000, // mic-native on modern iPhones; skips resampler
  aacBitrate: 96000, // AAC-LC has a per-sample-rate ceiling — see troubleshooting.md
  streamChunkMs: 100,
  speakerWindowMs: 1500,
  speakerWindowHopMs: 750,
  onInterruption: 'resume',
  keepAwakeInBackground: true,
  storageWarningBytes: 200 * 1024 * 1024,
  notification: { title: 'Recording', text: 'Tap to return' },
});

// Stream 1 → your streaming speech-to-text socket (pcm16, mono — raw pre-encode buffer)
const pcm = recorder.addPCMListener((chunk) => socket.send(chunk.buffer));

// Stream 2 → your speaker-embedding model → label who is talking
const speaker = recorder.addSpeakerWindowListener(async (window) => {
  if (window.rms < 0.01) return; // silence
  const label = await labelSpeaker(window.buffer, window.startMs, window.endMs);
});

recorder.addInterruptionListener((e) => {
  // e.phase === 'began': e.segmentPath is already a valid .aac on disk
  // e.phase === 'ended' && !e.shouldResume: call recorder.resume() when you want
});
recorder.addSegmentCompletedListener((segment) => {
  // segment.filePath, segment.filename, segment.index, segment.durationMs, …
  syncAgent.enqueue(segment); // your R2/S3 uploader; the example ships one
});
recorder.addManifestUpdatedListener((manifestPath) => {
  // absolute path of manifest.m3u8 — fires after every atomic manifest rewrite
  syncAgent.enqueueManifest(manifestPath);
});
recorder.addErrorListener((error) => log.error(error.code, error.message));

await recorder.start();
// ...
const segments = await recorder.stop(); // seals manifest.m3u8 with #EXT-X-ENDLIST

pcm.remove();
speaker.remove();
```

The output on disk is exactly:

```
recordings/<recordingId>/
  manifest.m3u8
  00000.aac
  00001.aac
  00002.aac
  ...
```

Play it directly by pointing any HLS player at `manifest.m3u8`. Stream each file to R2 as it lands and point players at the CDN URL instead. Both work off the same bytes.

### One file instead of segments

```ts
const full = await Anvil.concatenate(
  outputDirectory,
  recordingId,
  `${documentDirectory}/recordings/meeting-full.aac`
);
// full.filePath, full.durationMs, full.fileSize
```

Byte-copy of the ADTS payloads — no re-encoding, no quality loss. Runs at flash speed (seconds for a 90-minute recording). The result is a plain `.aac` file every player understands; server-side you can `ffmpeg -c copy` it into `.m4a` or `.mp4` if you need a different container.

### After a crash

```ts
const orphans = await Anvil.discoverOrphanedRecordings(recordingsDir);
// For each RecoveredRecording, give the user one of three verbs:
//   Resume:   Anvil.createRecorder({ recordingId: o.recordingId, resume: true, ... })
//   Finalize: Anvil.concatenate(dir, o.recordingId, outPath)
//   Discard:  Anvil.deleteRecording(dir, o.recordingId)
```

Discovery verifies every referenced segment as parseable ADTS, salvages any unreferenced trailing segment if it parses, drops it if it doesn't, and returns `folderPath`, `manifestPath`, `segments`, `totalDurationMs`, and `wasInterrupted`. See [`recovery.md`](./recovery.md) for the full pattern and [`example/src/RecoveryCard.tsx`](./example/src/RecoveryCard.tsx) for the reference UI.

### Resuming pending uploads

Independent of recorder recovery — if you were streaming segments to R2, some may not have confirmed uploaded:

```ts
const pending = await Anvil.retryPendingUploads(outputDirectory);
for (const p of pending) {
  await putHlsFile(p.recordingId, p.filename, p.filePath);
  if (p.kind === 'segment') {
    await Anvil.markSegmentUploaded(outputDirectory, p.recordingId, p.filename);
  }
}
```

`.uploaded` sentinels next to each `.aac` are the source of truth for what has confirmed shipped. Run this on launch alongside `discoverOrphanedRecordings`. While a recorder is live, use the shorter `recorder.markSegmentUploaded(filename)` instead.

---

## 🎙️ Record → Stream → Play, all live

Anvil produces HLS out of the box, so the "upload after recording" step disappears entirely — segments stream to your CDN as they finalize, and anyone with the manifest URL can play them back live.

There are two requests per file: one to your API for a presigned PUT URL, and the PUT itself. The simplest working version does both when the event fires:

```ts
import ReactNativeBlobUtil from 'react-native-blob-util';

const contentTypeFor = (filename: string) =>
  filename.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'audio/aac';

async function putHlsFile(
  recordingId: string,
  filename: string,
  filePath: string
) {
  const contentType = contentTypeFor(filename);

  const { url } = await fetch(`${BASE_URL}/hls-put-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recordingId, filename, contentType }),
  }).then((r) => r.json());

  // Streams from disk — the audio never crosses the JS heap.
  const response = await ReactNativeBlobUtil.fetch(
    'PUT',
    url,
    { 'Content-Type': contentType }, // must match what the URL was signed with
    ReactNativeBlobUtil.wrap(filePath.replace(/^file:\/\//, ''))
  );
  const status = response.info().status;
  if (status < 200 || status >= 300)
    throw new Error(`PUT ${filename} → ${status}`);
}

// One queue per recording. A player only sees a segment once the manifest that
// references it has landed, so order matters: segment first, then manifest.
let queue = Promise.resolve();
const enqueue = (job: () => Promise<void>) => {
  queue = queue.then(job).catch((e) => console.log('[hls-sync]', e));
};

recorder.addSegmentCompletedListener((segment) => {
  enqueue(async () => {
    await putHlsFile(recordingId, segment.filename, segment.filePath);
    await recorder.markSegmentUploaded(segment.filename);
  });
});

recorder.addManifestUpdatedListener((manifestPath) => {
  enqueue(() => putHlsFile(recordingId, 'manifest.m3u8', manifestPath));
});

const listenUrl = `${HLS_PUBLIC_BASE}/${recordingId}/manifest.m3u8`;
```

`recorder.stop()` emits the last segment and the sealed manifest (`#EXT-X-ENDLIST`) just before it resolves. Remove your listeners after `stop()`, but let the queue finish — otherwise the copy on the bucket looks like a live stream that never ends.

For the archival case — one file at the end — call `Anvil.concatenate` after `stop()` and upload the resulting `.aac` via whatever multipart uploader you already use.

### Listening

Any HLS player takes `listenUrl`. To hand someone a link that plays in a browser with nothing to install, point the hls.js demo page at it:

```ts
const webPlayerUrl = `https://hlsjs.video-dev.org/demo/?src=${encodeURIComponent(listenUrl)}`;
```

A browser player fetches the manifest and segments from a different origin, so the bucket or domain you serve them from needs CORS for `GET` and `HEAD`. On R2:

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"]
  }
]
```

Also make sure your CDN is not caching `manifest.m3u8` while the recording is live; a cached manifest is a stream that appears stuck. Native players (`react-native-video`, AVPlayer) need neither CORS nor the demo page.

### 🌙 Streaming from the background

The version above works with the app open. With the phone locked for an hour it is the first thing to become unreliable, and nothing on disk tells you — the recording is intact, only the listeners fall behind. These are the rules that keep the stream moving.

**1. Sign URLs ahead of time.** Every file costing two round trips means every file depends on your API answering from a backgrounded app, on a cellular radio that has just woken up. But the names are known in advance: segments are `00000.aac`, `00001.aac`, … and the manifest key never changes. Sign a batch up front, keep it in memory, and top it up before it runs out:

```ts
const BATCH = 24; // 24 segments × 6 s ≈ 2.4 minutes of runway
const LOW_WATER = 8;
const segmentName = (i: number) => `${String(i).padStart(5, '0')}.aac`;

class PresignPool {
  private urls = new Map<string, { url: string; expiresAt: number }>();
  private next = 0;
  private refilling: Promise<void> | null = null;

  constructor(private recordingId: string) {}

  /** Call before recorder.start(). Pass the next segment index when resuming. */
  async prime(firstSegmentIndex = 0) {
    this.next = firstSegmentIndex;
    await this.mint(['manifest.m3u8', ...this.take(BATCH)]);
  }

  /** `fresh` skips the pool — use it after a 403. */
  async urlFor(filename: string, fresh = false) {
    const hit = this.urls.get(filename);
    if (fresh || !hit || hit.expiresAt < Date.now() + 60_000)
      await this.mint([filename]);
    this.refillIfLow();
    return this.urls.get(filename)!.url;
  }

  /** Segment URLs are used once. The manifest URL is reused until it expires. */
  done(filename: string) {
    if (filename !== 'manifest.m3u8') this.urls.delete(filename);
  }

  private take(count: number) {
    const names = Array.from({ length: count }, (_, i) =>
      segmentName(this.next + i)
    );
    this.next += count;
    return names;
  }

  private refillIfLow() {
    if (this.refilling || this.urls.size - 1 >= LOW_WATER) return;
    const names = this.take(BATCH);
    this.refilling = this.mint(names)
      .catch(() => {
        this.next -= names.length;
      }) // ask for the same names next time
      .finally(() => {
        this.refilling = null;
      });
  }

  private async mint(filenames: string[]) {
    const { urls, expiresInSeconds } = await fetch(`${BASE_URL}/hls-put-urls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recordingId: this.recordingId, filenames }),
    }).then((r) => r.json());
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    for (const [name, url] of Object.entries<string>(urls))
      this.urls.set(name, { url, expiresAt });
  }
}
```

A segment now needs one request instead of two, and a slow or failed refill has minutes of slack before any listener notices.

**2. PUT from inside your own process.** While Anvil is recording, your app is not suspended — the `audio` background mode (iOS) or the foreground service (Android) keeps it running, JS included. So an ordinary in-process request, like the `ReactNativeBlobUtil.fetch` above, is the right transport for segments. A background `URLSession` is the wrong one here: iOS hands those transfers to a system daemon that schedules them when it sees fit, which suits a large file that must survive your app being killed and does not suit a 50 KB chunk someone is waiting to hear.

| What you are sending                      | Is the app running?                  | Use                                                                                                                                |
| ----------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Live segments and manifest                | Yes — recording keeps it alive       | In-process PUT (`react-native-blob-util`, or any client on a standard session)                                                     |
| The finished archive, or files after stop | Not guaranteed — it may be suspended | A background uploader such as [react-native-nitro-cloud-uploader](https://github.com/Gautham495/react-native-nitro-cloud-uploader) |

Keeping the two paths separate also keeps them from colliding. The manifest is rewritten under the same key after every segment; if each rewrite went through an uploader that tracks uploads by id, the next rewrite would be refused while the previous one was still in flight, and a stuck one would block the id until it finished.

**3. Retry the first failure immediately.** After a quiet stretch, the first request often goes out on a connection the network has already dropped and fails with "the network connection was lost". That is not a reason to wait: retry once straight away, then back off (400 ms, 1.2 s, 3.6 s). On a `403`, the URL has expired or was signed for different headers — ask for a fresh one with `pool.urlFor(filename, true)` rather than retrying the same URL. Other `4xx` responses will not improve with retries.

**4. Send exactly the `Content-Type` that was signed.** It is part of the signature. `audio/aac` for segments, `application/vnd.apple.mpegurl` for the manifest, decided by filename on both the client and the server so the two cannot drift.

**5. Log every hop.** One line each for presign, PUT and sentinel, with the filename, attempt number, status and elapsed time. When a stream stalls on someone's locked phone, those lines are the only evidence of which hop failed.

**6. Test it the way it is used.** Launch from the home screen with no debugger attached (Xcode keeps an app alive that would otherwise be suspended), on cellular, lock the phone, and leave it for longer than your pool lasts. The simulator proves nothing here.

On iOS, also read [Uploading from the lock screen](#uploading-from-the-lock-screen--data-protection): file protection is the other reason a PUT can fail only while locked.

The example app keeps to the simple one-URL-per-file route so the flow is easy to read. Use the pool above for anything that records with the screen off.

### The backend route

One route signs a batch of PUT URLs for a recording. This is the Cloudflare Worker version (Hono + [`aws4fetch`](https://github.com/mhart/aws4fetch)); the single-file `/hls-put-url` route is the same thing for one filename.

```ts
const contentTypeFor = (filename: string) =>
  filename.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'audio/aac';

// One path segment only, so a client cannot write outside its own folder.
const isSafe = (s: string) =>
  typeof s === 'string' &&
  s.length > 0 &&
  s.length <= 256 &&
  s !== '.' &&
  s !== '..' &&
  !/[\/\\\0]/.test(s);

app.post('/hls-put-urls', async (c) => {
  const { recordingId, filenames } = await c.req.json<{
    recordingId: string;
    filenames: string[];
  }>();

  if (!recordingId || !Array.isArray(filenames) || filenames.length === 0) {
    return c.json({ error: 'Missing recordingId or filenames[]' }, 400);
  }
  if (filenames.length > 64 || ![recordingId, ...filenames].every(isSafe)) {
    return c.json({ error: 'Invalid recordingId or filenames' }, 400);
  }

  const aws = new AwsClient({
    accessKeyId: c.env.R2_ACCESS_KEY_ID,
    secretAccessKey: c.env.R2_SECRET_ACCESS_KEY,
    region: 'auto',
    service: 's3',
  });
  const expiresInSeconds = 3600;

  const entries = await Promise.all(
    filenames.map(async (filename) => {
      const target = new URL(
        `${c.env.R2_ENDPOINT}/${c.env.R2_STREAMING_BUCKET}/${recordingId}/${filename}`
      );
      target.searchParams.set('X-Amz-Expires', String(expiresInSeconds));
      const signed = await aws.sign(target.toString(), {
        method: 'PUT',
        headers: { 'Content-Type': contentTypeFor(filename) },
        aws: { signQuery: true },
      });
      return [filename, signed.url] as const;
    })
  );

  return c.json({
    recordingId,
    urls: Object.fromEntries(entries),
    expiresInSeconds,
  });
});
```

Put your own authentication in front of it, and check that the caller owns `recordingId`.

---

## 🔐 Permissions

### iOS — `Info.plist`

```xml
<key>NSMicrophoneUsageDescription</key>
<string>Records your conversations</string>
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>
```

Without `UIBackgroundModes = audio`, iOS suspends your app within 30 seconds of backgrounding and your recording stops. See [iOS quirks](./ios-quirks.md) for the full explanation.

#### Uploading from the lock screen — data protection

Anvil creates every segment, manifest and sentinel with `NSFileProtectionCompleteUntilFirstUserAuthentication`, and sets the same class on the recording folder. This matters the moment you upload while the phone is **locked**: under `NSFileProtectionComplete` / `CompleteUnlessOpen` (what the Data Protection capability gives you by default, or what a folder may inherit) iOS lets Anvil keep _creating_ segments while locked, but a segment that has been closed cannot be opened again until the user unlocks — so your PUT reads an empty body or throws, while the live PCM stream to your STT keeps working because it never touches a file. If your app enables the Data Protection capability, keep `outputDirectory` somewhere Anvil owns (it fixes the class itself) and do not raise the class on those files afterwards.

The same rule applies to whatever uploads the files: `uploadTask(with:fromFile:)` on a background `URLSession` is read by `nsurlsessiond`, a separate process that is also subject to data protection.

### Android

**Declared by the library and merged automatically.** This is the library's own `android/src/main/AndroidManifest.xml` (3.0.0+); you do not copy it into your app:

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

  <uses-permission android:name="android.permission.RECORD_AUDIO" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
  <uses-permission android:name="android.permission.WAKE_LOCK" />
  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

  <application>
    <!--
      Keeps the process alive and the microphone unsilenced while recording in the background.
      Without this declaration startForegroundService() is a silent no-op: no notification, no
      foreground service, and Android silences the AudioRecord as soon as the app leaves the
      screen, which Anvil reports as an interruption.
    -->
    <service
      android:name="com.margelo.nitro.audioanvil.AnvilRecordingService"
      android:exported="false"
      android:foregroundServiceType="microphone" />
  </application>

</manifest>
```

What each entry is for:

- `RECORD_AUDIO` — microphone capture
- `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_MICROPHONE` — background recording (`keepAwakeInBackground: true`)
- `WAKE_LOCK` — keep the CPU awake while recording in the background
- `POST_NOTIFICATIONS` — the foreground-service notification (Android 13+)
- The `AnvilRecordingService` service itself, with `foregroundServiceType="microphone"`

The service is what keeps the microphone working once your app leaves the screen. Since Android 11, a microphone opened by an app with no foreground service is silenced as soon as the app is backgrounded; Anvil sees the silence and reports it as an interruption, so the recording looks like it stopped when the phone locked.

If the service is missing from your **merged** manifest — a manifest merge rule, a `tools:node="remove"`, or Expo's `android.blockedPermissions` stripping `FOREGROUND_SERVICE_MICROPHONE` — `recorder.start()` rejects with `AnvilRecordingService is not declared in the merged AndroidManifest` instead of starting a recording that will be silenced later. Two ways to confirm it is running while you record:

- The "Recording" notification is visible.
- `adb shell dumpsys activity services <your.package> | grep -A3 AnvilRecordingService` shows `isForeground=true`.

> [!NOTE]
>
> Versions before 3.0.0 shipped an empty library manifest, so the service was never declared and background recording on Android stopped at the lock screen. Upgrade to 3.0.0 or later.

**A typical app manifest that works out of the box with Anvil, a player and an uploader:**

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.WAKE_LOCK" />
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" tools:replace="android:maxSdkVersion" />
<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="32" tools:replace="android:maxSdkVersion" />
```

`MODIFY_AUDIO_SETTINGS` is recommended: some OEMs need it for audio-focus and routing calls to behave. The storage permissions are only needed for apps that write outside their sandbox — Anvil writes to whatever directory you give it and needs none of them for the app's own document directory.

**Runtime permission for Android 13+**: request `POST_NOTIFICATIONS` before starting a background recording so the foreground-service notification is visible. Recording works either way; only the notification is hidden if denied.

```ts
import { PermissionsAndroid, Platform } from 'react-native';

if (Platform.OS === 'android' && Platform.Version >= 33) {
  await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
  );
}
```

`keepAwakeInBackground: true` requires `notification` in the config and must be started while the app is in the foreground. `recorder.start()` checks this and rejects with `start() must be called while the app is in the foreground` rather than starting a recording Android would silence. Call it straight from the user's tap: anything awaited first (a network call, a permission prompt that lands after the user switched away) can leave the app in the background by the time it runs. If `start()` fails for any reason after the service was started, Anvil stops the service again, so no notification or wake lock is left behind.

**Android 17 background audio.** Android 17 refuses `requestAudioFocus()` from the background unless the app is running a foreground service, and for apps targeting API 37 that service must have been started while the app was visible. Anvil requests focus on every `start()` and `resume()`. A service started from `start()` as above meets both rules. If focus still fails on Android 17, look for an `AudioHardening` line with your package name in logcat or `adb shell dumpsys audio`: `level: partial` means no foreground service was running, `level: full` means one was running but was started from the background. `adb shell cmd audio set-enable-hardening throw` turns the restrictions on for every app on a test device.

**Aggressive Android OEMs** (Xiaomi/HyperOS, Huawei, Oppo, Vivo, Realme, older OnePlus) may still kill your foreground service on screen-off despite these permissions. See [OEM quirks](./oem-quirks.md) for per-brand user setup steps.

---

## 📡 Events

| Listener                      | When                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `addPCMListener`              | every `streamChunkMs` while recording (raw pre-encode PCM)                                        |
| `addSpeakerWindowListener`    | every `speakerWindowHopMs` once a full window exists                                              |
| `addSegmentCompletedListener` | an ADTS `.aac` file was finalized; contains `filename`, `filePath`, `index`, `durationMs`         |
| `addManifestUpdatedListener`  | `manifest.m3u8` was atomically rewritten (after every segment + on stop); receives its file path  |
| `addInterruptionListener`     | OS took / returned the mic (`call`, `muted`, `route`, `reset`, `focus`, `other`)                  |
| `addRouteChangeListener`      | input device changed; segment rotated when the active input changed                               |
| `addPermissionChangeListener` | mic permission differs from last check (checked on every start/resume)                            |
| `addStorageWarningListener`   | free space below `storageWarningBytes` (checked at start and every rotation)                      |
| `addErrorListener`            | pipeline failure OR deferred-resume signal; recorder moves to `interrupted`, data on disk is safe |

`RecorderState`: `idle → recording ⇄ paused / interrupted → stopped`. `stop()` always resolves with every segment and seals the manifest.

### Timeline

All timestamps (`PCMChunk.timestampMs`, `SpeakerWindow.startMs`, `RecordingSegment.mediaStartMs`) are **media time**: milliseconds of captured audio, which only advance while capturing. That is the timeline a streaming transcription service sees, so joining transcript segments with speaker labels is a plain interval overlap.

**Note on resumed recordings**: after an interruption + auto-resume within the same session, media time resumes from where it left off (the samples pause too). After a crash-recovery `resume: true`, the manifest gets `#EXT-X-DISCONTINUITY` between the old and new segments so HLS players handle the discontinuity correctly. If you're rebuilding a wall-clock timeline for the UI, use `Date.now()` at each turn rather than media time — media time is a captured-audio counter, not a real-world one.

---

## 🧩 Supported Platforms

| Platform             | Status                                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iOS**              | ✅ Fully Supported                                                                                                                                    |
| **Android**          | ✅ Fully Supported                                                                                                                                    |
| **iOS Simulator**    | ⚠️ Partial — records fine but interruption / route / background behaviors don't fire realistically. See [iOS quirks](./ios-quirks.md#simulator-lies). |
| **Android Emulator** | ⚠️ Partial — audio focus events unreliable when other apps take the mic. Test on real device for interruption flows.                                  |

Interruption, route-change and background behaviour cannot be verified on simulators — test on a real device before shipping. On both platforms, the simulator/emulator's virtual audio HAL does not behave like real hardware, so `AUDIOFOCUS_GAIN` (Android) or interruption end notifications (iOS) may not fire when another emulator app releases the mic.

---

## 🔧 Building the library

```sh
yarn install
yarn nitrogen        # generates nitrogen/generated from src/specs/*.nitro.ts
yarn typecheck
```

`nitrogen/generated/` must be committed and shipped in the npm package.

---

## 🤝 Contributing

Contributions are welcome!

- [Development Workflow](CONTRIBUTING.md#development-workflow)
- [Sending a Pull Request](CONTRIBUTING.md#sending-a-pull-request)
- [Code of Conduct](CODE_OF_CONDUCT.md)

---

## 🪪 License

MIT © [**Gautham Vijayan**](https://gauthamvijay.com)

---

Made with ❤️ and [**Nitro Modules**](https://nitro.margelo.com)
