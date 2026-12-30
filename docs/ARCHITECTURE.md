# Architecture

## What runs where

![Shared assets feed a loopback host and a static Pages deployment](diagrams/distribution.svg)

Both editions compile the React and TypeScript application once. Vite uses a relative base. Node bundles the launcher and a separate one-shot provider host with esbuild. The launcher inserts a loopback marker in the HTML response. A static deployment has no local API. The browser never starts or imports the native Copilot SDK.

| Responsibility | Source | Design decision |
| --- | --- | --- |
| Languages and assets | `shared/languages.ts`, `shared/assets.json` | Exact package versions, compressed sizes and SHA-256 pin the binary contract. The registry maps display locales to tinyasr codes. |
| npm resolution | `shared/packages.ts`, `scripts/assets.mjs`, `cli/models.ts` | Resolve from the app's dependency tree. Verify regular files, name, version, byte count and hash. No search of the launch directory. |
| Static deployment | `scripts/build.mjs`, `scripts/service-worker.js` | Extract verified bytes. Keep weights out of the default shell. Precache workers, runtime, fonts, icons and UI. |
| HTTP boundary | `cli/index.ts`, `cli/server.ts`, `cli/platform.ts` | One IPv4 loopback listener. Stable port, app window, fallback URL, narrow token-guarded API. |
| Recognition | `shared/asr.ts`, `src/speech/`, `public/recorder.js` | Real tinyasr v10 and tinyLID WebAssembly. Web Audio capture, dedicated worker and optional threaded runtime. |
| Data | `shared/schema.ts`, `cli/home.ts`, `src/platform/` | Common schema with independent filesystem and IndexedDB implementations. A portable JSON archive bridges them. |
| Editing | `src/store.ts`, `src/editing.ts`, `shared/corrections.ts`, `shared/review.ts` | Serialized saves, text undo, scoped rules, retained provenance and explicit review. |
| Meeting tools | `shared/catalogue.ts`, `shared/agenda.ts`, `shared/meeting.ts` | Profile dictionaries, temporary hints and user-selected excerpts. No service or account required. |
| Optional assistance | `cli/provider.ts`, `cli/provider-host.ts`, `cli/isolation.ts` | An explicit text-only provider request runs in a separate process. See [provider controls](COPILOT.md). |

## From speech to prose

![Audio enters the local speech worker. The editor applies personal rules, protects edits and saves recordings only if selected.](diagrams/speech.svg)

The input selector is session-only. Microphone mode requests only the chosen mic. System audio uses a user-initiated `getDisplayMedia` chooser and immediately stops the video track. A share without sound is rejected before asking for a microphone. Combined mode mixes the two audio sources in one AudioContext, with half gain on each input and separate level meters. Only the mix goes through recognition. There is no speaker attribution or connection to Teams APIs. A browser sharing stop or device loss releases both sources and drains the current take.

1. Web Audio requests permission only from a recording action. Capture uses the browser's native audio clock. The AudioWorklet mixes to mono through its input node, filters before downsampling and sends 40 ms packets at 16 kHz. The meter and optional recording use those samples directly. A separate recognizer path lifts very quiet signals up to 16×, with peak limiting and a slow return to higher gain. Pause flushes the current packet and clears filter history. Stop closes hardware tracks before draining the recognizer. An ended track finishes the current take with a warning.
2. Picking a language starts its recognizer immediately. Standard live Auto-detect chooses once per recording. It checks for a signal after 2.4 seconds and retries an inconclusive result at 1.6 second intervals. `LanguageGate` accepts a first candidate at a score of 0.70, a repeated candidate, a changed candidate at 0.90, or the third consecutive non-empty probe. An empty result resets that sequence. Stop allows a final forced probe. The rolling buffer retains ten seconds. Older samples count toward playback timestamps. See [measurements](ACCURACY.md) for the accuracy and start-time trade-off.
3. The worker verifies compressed inputs, inflates them in memory and loads a pack on first use. Silero VAD, tinypar, language ID and loaded recognition models are reused within a job. The portable single-thread WASM build works on ordinary Pages hosting. When the local host supplies COOP and COEP, an isolated browser can share WASM memory with up to three helper workers. Thread setup failure falls back to one worker. Neither path requires WebGPU.
4. The editor places provisional words directly after stable text in a separate display layer. A dotted underline marks words that can change. They count toward the live total while staying out of the editable value, saved document, exports and undo history. Full-context decoding uses beam width four. Stable words enter the document during capture. For longer speech tinypar can emit a complete paragraph replacement on finish. Only an unedited machine suffix can be rewritten. An intervening manual edit keeps the live text while the lens retains the refined machine output. The editor also restores the caret across asynchronous commits.
5. The local rule engine applies approved substitutions to the original input in one pass. Independently, opted-in preferred terms may be sent to tinyasr's local context API. Compare the original recognition, corrected text, current edits and retained proposed version through **Correction lens**.
6. For an existing recording, matching model words retain their times. New or replaced text uses an approximate source anchor. Retention beginning partway through a document records the saved audio's offset. Unrecorded words have no playback.
7. With retention enabled, `WaveRecording` writes 16-bit integers into a four-second buffer, creates immutable Blob parts and reduces its waveform to at most 2,400 peaks. On Stop, a new header and any contiguous older Voxworks WAV payload precede those parts. This keeps the encoded take until save and avoids a second full decoded copy. One hour is 115,200,044 bytes. A failed audio write exposes a session-only WAV for manual download.

## Danish and English meetings

![Terms and audio go to the local decoder. The note taker can replay audio and save exact excerpts separately.](diagrams/meeting.svg)

**Dictate → Meeting setup** enables an optional pair of languages. `LiveTurns` restricts tinyLID to Danish and English. It waits for the recognizer to commit with no open draft before checking the next turn. A predicted end of speech alone can be premature. A sample cursor carries the correct time into the next utterance. Both models can remain in one worker for the take. Manual DA and EN locks finish a turn, preserve buffered speech and override identification until Auto is chosen. The control affects subsequent speech. It cannot retroactively repair a wrong choice. The app does not split simultaneous speakers or infer identities.

The six dictionary switches refer to bundled vocabulary. Personal spellings take priority. A selected agenda term applies to just the next take. The [format notes](FORMATS.md) describe the decoder budget. Soundcheck uses the same worker, turn handling and clocked 40 ms frames, with an empty hint set and no document destination. Its public PCM clip is part of the shell. Read aloud uses the selected mic, stops after at most 45 seconds and compares words only after recognition.

Meeting review splits the displayed transcript into sentences, applies local Danish and English search patterns and copies selected sentences in source order. The filter names describe cues. They never certify a decision. A bounded word alignment supplies playback only for an unbroken sequence of matching normalized tokens. Edits can therefore remove the replay control. Source audio must be present. The new note contains the selected text and available timestamps. No audio or hidden original transcript is copied into that note.

## Files and memory

`shared/audio.ts` reads uncompressed RIFF/WAVE PCM (8, 16, 24 or 32 bit) and 32-bit float, including common extensible headers. It reads a 64 KiB header window, mixes 1–16 channels and converts 8–192 kHz sample rates into two-second 16 kHz mono windows. The Node CLI uses a file-backed Blob. `shared/recognition.ts` groups reads into bounded 24-second blocks to supply the full-context decoder with lookahead. Extremely quiet blocks above the silence floor and below a 0.002 peak can receive up to 16× gain on the recognizer copy. Auto scans beyond a silent opening until it can choose one language, then transcribes from the original start.

Other media use the browser's `decodeAudioData`. Try MP3, AAC/M4A, Ogg, FLAC, WebM or a video containing an audio track supported by that browser. Codec and container support varies. This path decodes the whole input, caps the compressed file at 256 MiB and can require substantially more memory. Convert very long recordings to PCM WAV first. A browser able to play a file can still lack a matching decoder for Web Audio.

Waveform storage has a bounded number of peaks. Text, word timestamps and opt-in encoded audio grow with duration. Browser playback uses object URLs. After a reload, reconnect the original file with matching name and duration. File matching uses name and duration alone. Speaker diarization and simultaneous language separation are outside this release.

## Updates and failure boundaries

The shell version is a digest of its assets and the service worker source. Installation succeeds only when the full shell is cached. Existing windows keep their worker until they close. Activation retires only older caches for this scope. The service worker never caches API responses or speech packs. Pages reads the shell from Cache Storage. The launcher checks its loopback server first so the first window after an npm upgrade receives the corresponding application and engine. Pages keeps verified packs in IndexedDB and checks them on startup and before use. Static compressed model paths deliberately end in `.bin` to prevent hosting layers from treating gzip as a transport encoding.

The Node home and browser store use revision checks to avoid silent last-writer-wins updates. In a conflict, export the in-memory work before reloading. See [data formats](FORMATS.md) for recovery details.

## Drawings

The editable [distribution](diagrams/distribution.dd), [speech](diagrams/speech.dd), [meeting](diagrams/meeting.dd), [accuracy](diagrams/accuracy.dd), [Copilot](diagrams/copilot.dd) and [npm cache](diagrams/cache.dd) sources are Saydraw text. Run `npm run diagrams` after editing them. The generator is pinned to [Saydraw](https://github.com/ThomasRohde/saydraw) 1.3.3 as a development tool. SVG output embeds the fonts, uses the Studio paper and ink palette and needs no external requests. Review the rendered result alongside the source change.
