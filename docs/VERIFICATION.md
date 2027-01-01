# Voxworks Studio verification

## Language Pair in a shared tab

After packing, use separate run names for each campaign. Set `TEST_CHROMIUM` to an installed supported Chromium browser. On Windows the example selects Chrome. These tests use a unique local sample tab, disable audio output, isolate the browser profile and never call a real microphone.

```powershell
$env:TEST_CHROMIUM = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:MODE = 'cpu'
$env:RUN_ID = 'manual-' + (Get-Date -Format yyyyMMddHHmmss)
npm run test:quality:pair
npm run test:quality:pair -- --pages
```

The [test](../tests/accuracy/manual-pair.ts) runs a packed npx installation from a disposable registry or a static subpath after stopping its server and taking the context offline. It alternates two controlled human speech samples over six turns. It checks a fresh manual preference, a second profile, a held key, four F8 switches, one button switch while paused, transcription, sample accounting, timestamps, recurring speaker IDs and saved language runs. Reports in `artifacts/paired/switches/` include the event-to-control, next animation frame, decoder start and first-word times in milliseconds. The frame is a scheduling observation. First words include the source gap. This check is separate from the held-out word error study and genuine Teams or YouTube playback.

**Windows release 0.1.0 · 30 December 2026**

This historical report covers 0.1.0. See the [0.3.0 verification summary](CHANGELOG.md#verification-and-limitations). The [0.2.0 verification record](DIARIZATION.md) covers the separate, unpublished speaker candidate.

## Public npm verification

On 30 December 2026, [voxworks 0.1.0](https://www.npmjs.com/package/voxworks/v/0.1.0) and its six pinned dependencies at 1.0.0 resolved from the public npm registry. The seven archives totalled 157,160,198 bytes. Each installed archive's SHA-512 integrity, source, version and dependency map matched the tested release inventory.

On Windows x64 with Node 25.9.0 and npm 11.21.3, `npx voxworks` ran from an empty directory with a fresh npm cache, empty npm configuration files and lifecycle scripts disabled. Edge opened the dedicated app window after 16.0 seconds on this connection. The default port reused the running Studio host. To isolate the speech test, the installed package then started its own server on a temporary port, with a fresh Voxworks home, a separate Edge profile and npm offline.

All four packs were ready. English live text appeared after 3.0 seconds using prerecorded speech through a virtual microphone. The file test compared one recording per row with its reference. These clips verify functionality and are too small to predict meeting accuracy.

| Speech sample | Word errors | Reference words |
| --- | ---: | ---: |
| Danish | 2 | 23 |
| Swedish | 3 | 12 |
| Norwegian Bokmål | 0 | 22 |
| Norwegian Nynorsk | 1 | 16 |
| Lithuanian | 1 | 14 |
| Finnish | 0 | 12 |
| English | 0 | 16 |

The browser recorded zero HTTP(S) requests outside the test origin. The host restarted with both npm and Studio in offline mode. The doctor command verified the runtime and all packs. The test did not use an enterprise proxy or any actual meeting data.

The remaining sections describe the separate pre-publication tests using a temporary registry and the pinned tinyasr v10 model files. See the [Pages deployment history](https://github.com/ThomasRohde/voxworks/actions/workflows/pages.yml) for public builds.

## See the application

![Light desktop layout on Edge](screenshots/studio.png)

| View | What to inspect |
| --- | --- |
| [First launch](screenshots/built-in.png) · [Live microphone](screenshots/streaming.png) | Prepared local models, recording state, level history and provisional text |
| [Soundcheck](screenshots/soundcheck.png) · [Small screen](screenshots/soundcheck-mobile.png) | Two human readers decoded locally without a microphone or recognition hints |
| [Meeting setup](screenshots/vocab-setup.png) · [Browse terms](screenshots/vocab-browse.png) · [Agenda](screenshots/vocab-agenda.png) | Danish and English business, banking and IT language, plus temporary names |
| [Alternating languages](screenshots/vocab-live.png) · [Narrow](screenshots/vocab-live-mobile.png) | DA and EN controls during a live take |
| [Meeting input](screenshots/meeting-ready.png) · [Mixed live audio](screenshots/meeting-live.png) | Share instructions, audio retention, separate source meters and independent mic mute |
| [Two sources, two languages](screenshots/meeting-bilingual.png) · [Replay](screenshots/meeting-bilingual-review.png) | A Danish microphone fixture and an English shared tab in one recording |
| [Meeting review](screenshots/meeting-review.png) · [Narrow](screenshots/meeting-review-mobile.png) | A fictional banking discussion, two exact selections and one new note |
| [Mødeopsætning](screenshots/rehearsal-setup-da.png) · [Mødegennemgang](screenshots/rehearsal-review-da.png) | The Danish rehearsal in the offline installation with the words “ikke godkendt” preserved |
| [Transcript](screenshots/transcript.png) · [Correction lens](screenshots/lens.png) | Waveform, timed words, personalization and editable text |
| [Interview](screenshots/interview.png) · [Lexicon](screenshots/lexicon.png) | Guided prompts and rule preview |
| [Model status](screenshots/packs.png) · [Copilot proposal](screenshots/copilot-review.png) | Pages readiness and the deterministic review fixture |
| [Dark desktop](screenshots/studio-dark.png) · [Narrow](screenshots/mobile.png) · [High DPI](screenshots/high-dpi.png) | 1920 × 1080, 390 × 844 and 1240 × 780 at scale 1.5 |

The desktop screenshot above is 1366 × 768. These are captures of the production UI with sample content. The narrow screenshot uses a desktop browser viewport. A physical phone and its microphone were outside the test.

## Recognition in Danish and English

The [accuracy study](ACCURACY.md) covers 636 public recordings and 16,624 reference words, including Danish parliamentary proceedings and English company calls. No speaker profile, agenda, bank data, corrections or cloud inference entered the live baseline. Automatic recognition improved on Danish reading and two international calls. English reading and Danish parliamentary speech were unchanged. Selecting English for files produced two extra word errors with the new buffering. Vocabulary tests compare the optional dictionaries separately.

The [presentation guide](DEMO.md) uses the ordinary package archives. In **Soundcheck**, two recorded speakers are processed in real time. The recogniser receives no prompts. The optional **Read aloud** mode compares the volunteer's words with two short prompts. Review matches are excerpts from the document, including the original wording of a proposal or refusal.

The rehearsal test started in a directory with spaces and an empty npm cache with no reachable registry. It first rejected a changed archive digest. Then it installed the seven local archives, transcribed the public sample, checked agenda suggestions and ran the guide's written review example through both interface languages. The new note kept the negation and the decimal amount across a reload. The exercise used no real meeting, microphone or user home.

## Six-language installation checks

The Windows x64 host reported build 10.0.26300, an Intel Core Ultra 9 185H with 22 logical processors, and 33,752,997,888 bytes of RAM. The measured runs used Node 25.9.0, npm 11.21.3 and Edge 159.0.4402.78. No GPU backend or cloud recognizer was used.

The corpus contains [13 licensed recordings](../tests/speech/README.md) with [individual references](../tests/speech/references.json). In the single-threaded Node WASM run, each file was processed in its explicit language and identified separately with tinyLID. Text was normalized to NFC and lowercased by locale. The [scorer](../tests/score.ts) counts insertion, deletion and substitution distance on sequences of Unicode letters, marks or digits. Punctuation and case are excluded, apostrophes separate tokens and spelling differences still count.

| Preference | Clips | Audio seconds | Decode seconds | Word edits / reference tokens | Observed difference |
| --- | ---: | ---: | ---: | ---: | --- |
| Danish | 2 | 16.440 | 9.594 | 3 / 35 | “verber” became “værbere” |
| Swedish | 2 | 18.540 | 10.100 | 3 / 33 | “Månens yta” became “Månans ute” |
| Norwegian Bokmål | 2 | 19.740 | 8.758 | 0 / 34 | Punctuation differed |
| Norwegian Nynorsk | 1 | 5.965 | 3.614 | 1 / 16 | Initial “og” was missing |
| Lithuanian | 2 | 14.400 | 8.619 | 1 / 22 | “sukurtų” became “sukurti” |
| Finnish | 2 | 30.420 | 12.642 | 3 / 34 | “NextGen” split and “ansiosta” became “asiasta” |
| English | 2 | 10.080 | 1.931 | 2 / 31 | “acidic or basic” became “aesthetic, basic” |
| **Total** | **13** | **115.585** | **55.258** | **13 / 205** | **6.34% on these clips** |

The 55.258 seconds cover recognizer start, feed and finish in the single-threaded WebAssembly engine, while two other evaluations ran on this laptop. Real-time factor was 0.478, approximately 2.09 times real time. Loading all four packs in succession added 4.432 seconds. Identification, source conversion, Node startup and browser work are outside that timing. Linear memory at the end of each decoded file ranged from 104.81 to 113.69 MiB. This excludes browser and process memory, retained audio, JavaScript allocation and temporary buffers. Timing varies by machine load. The clips are too few and short to estimate meeting, industry jargon, accent or field accuracy.

**The identifier matched the spoken language on all 13 clips** when both Norwegian forms count as Norwegian. With an English (UK) preference the identifier returned Bokmål for the Nynorsk input and UK English for both US recordings. The Nynorsk transcript in the table used the actual `no-Nynorsk` decoder. Both English preferences use `en`. Standard Auto-detect chooses once per recording. Danish + English checks each completed turn.

Streaming produced provisional, utterance-end and committed events. A separate 26.6 second five-utterance English run with inserted silence yielded a full-context paragraph replacement and 75 words in 23.991 seconds. In the Edge microphone test the source was a WAV supplied to a Chromium virtual input. Pause and resume can cut through a spoken word. This exercise checked controls, cursor safety and the audio path. Its transcript is separate from the file scores.

## Live input checks

- **Speech on the page**. Edge displayed provisional words in the writing area, then committed editable text while the recorder was still active. The microphone fixture exercised a manual edit, caret restoration, pause and immediate release. Each spoken language, including both Norwegian forms, produced provisional and stable words in the virtual microphone checks. First words appeared 2.48–4.59 seconds after pressing Record across the seven manual runs, including their leading silence and model startup. The English sample also ran at one eighth of its original level. This range describes one run on the test computer.
- **Sound without speech**. A 43-second take started with 3.6 seconds of silence and 8.4 seconds of a 400 Hz tone. Auto-detect continued through both and transcribed quiet English over a low hum before Stop. Separate all-silent and tone-only takes stayed empty and produced distinct messages. A short phrase followed by silence also triggered live recognition.
- **Meeting audio**. The Windows host and a local Pages subpath both received audio from an actual Edge tab via the browser chooser API. A disposable headless profile selected a uniquely named fixture tab with a local speech sample. The video track ended before the transcript began. The system-only path requested no microphone and closing the shared tab ended the take. In mixed mode a second, synthetic Web Audio microphone provided a different sentence. Mute, pause and resume, stopping both sources, opt-in WAV download and playback after reload passed. An additional bilingual take captured a Danish microphone fixture and an English shared tab. On both hosts, the English sentence replayed at its own timestamp after reload and was copied alone into a note. There was no live Teams call or Windows desktop loopback test.
- **Failure and storage**. The tests simulated cancelling the chooser, a late result after cancellation, a stream without audio, a denied microphone and a local audio write failure. No silent microphone fallback occurred. A failed write left the older WAV unchanged and exposed the combined WAV for download. A separate accelerated encoding test produced the expected 115,200,044 bytes for an hour of generated sound and preserved the last samples across an append. This test covers encoding and does not measure continuous recognition for an hour.

## Distribution gates

| Release condition | Evidence observed |
| --- | --- |
| Clean acquisition through npm alone | A fresh cache, empty working directory and local read-only registry with no upstream returned exactly seven tarballs. No development packages appeared in the consumer tree. |
| Lifecycle scripts disabled | npm was configured with `ignore-scripts=true`. The clean install, npm execution and offline local-archive installation ran successfully. |
| Actual launcher | The npm-distributed `npx-cli.js` executed `npx voxworks` with zero app arguments in the initial build. The dedicated-window check used a temporary port alongside a running workspace for the meeting release. A separate Edge process had the disposable profile, app-mode URL and Voxworks Studio window title. An initial Dictate document was saved. Closing the window left the host responsive. |
| Immediate recognition | Edge processed one real file per table row through the packed launcher before any model management action. The home model directory started empty. Explicit language and automatic recognition both ran. Soundcheck transcribed a separate Danish and English sample without requesting a microphone. The packed app also displayed provisional and committed English text from the virtual microphone. |
| Network boundary | Browser-context request events recorded zero HTTP(S) requests outside each app origin, including the Pages path prefix. The test registry logged all seven archives. The npm edition made no static model requests. Malformed Host, foreign Origin, preflight, tokenless writes and unsupported paths were denied. |
| Offline restart | After the registry stopped, offline npm restarted the provisioned app. Separately, a new empty-cache installation used just the seven local archives and an unreachable registry. Pages restarted with the server down and browser network disabled, restored its profile, captured live English and transcribed Finnish from a cached shell. |
| Persistent corrections | An explicit global correction changed “dinosaurs” to “DinoLab”. After closing Edge and the host, upgrading, then starting offline, new audio produced “DinoLab” in Edge and the CLI. All six dictionary choices survived the same upgrade. The lens showed the underlying result and supported revert and undo. |
| Same model packages on Pages | A clean installed npm tree and `dist` matched all nine pinned asset hashes. The 40-file static build was exercised under `/teams/voxworks/`. The manifest, standalone start URL and service worker scope passed. Edge returned zero installability errors. |
| Upgrade reuse | A synthetic app-only version 0.1.1 used the same six asset pins. The registry saw only the new launcher tarball on upgrade. Metadata requests still occurred. This experiment used a warm npm cache and the same registry. |
| Package and network inventory | [Sizes and dependencies](DEPLOYMENT.md), [request destinations](PRIVACY.md), [offline procedure](OFFLINE.md) and [publication order](RELEASE.md) accompany the release. |

![Archive transfers on initial provision and a warm-cache update](diagrams/cache.svg)

The six asset archives total 153,446,409 bytes. Exact app size and SHA-512 digests for a given pack run are recorded in `artifacts/release/packages.json`. The complete static deployment measured 156,131,612 bytes. On local loopback the measured Pages shell became service-worker controlled in 1.242 seconds, and **Download all languages** transferred and verified 146,261,556 model bytes in 2.448 seconds. A cold dedicated Edge launch with installation from the local registry took 7.263 seconds in one pre-release run. These figures include local test conditions and are unsuitable for forecasting an enterprise WAN or proxy. The release-specific window and launcher timings are in `artifacts/window-alternate.json` and `artifacts/package-test.json`.

## Other checks

- **Build and storage** — 44 tests passed. A separate clean checkout installed from the lockfile with scripts disabled and reproduced all 40 static files and both launcher scripts byte for byte. Tests cover Unicode rules, conflict priority, single-pass corrections, revision protection, malformed-file recovery, interrupted journal replay, format migration, deletion, subtitles, scope and import examples. They also cover language choices, long or quiet files, vocabulary, exact excerpts, timestamp alignment and agenda parsing.
- **Browser** — the Pages test ran without cross-origin isolation. Same-origin provisioning covered first-use file continuation, microphone inactivity during preparation, cancellation, integrity failure, a deliberate HTTP 403, retry and removal. The launcher used the threaded runtime with three helpers on this machine. A virtual microphone exercised permission denial, pause, edit, resume, stop, immediate track release, a simulated ended event, opt-in audio, offset recovery and deletion.
- **Workspaces** — tested profiles, all eight UI preferences, both Norwegian translation columns, templates, ordered interview progress and resume, debrief, lexicon editing and preview, file cancellation, unsupported input, timed playback, search, replacement, export, reimport and keyboard navigation. Direct installation and removal of a fixture npm extension exercised new manual language registration. No Dutch accuracy claim is made.
- **Accessibility** — axe WCAG 2.0 and 2.1 A/AA rule sets reported zero violations on Dictate, Speech models, Interview, Lexicon, dark Transcribe, the proposal review, meeting setup, vocabulary browser, agenda selection, Soundcheck and Meeting review. Theme changes now switch text and surface colours together. Keyboard checks include commands, Escape, undo/redo and timed words. Automated scans cover only tested states. A full screen reader audit remains outside these results.
- **Provider** — Microsoft Copilot SDK 2.0.16 returned native protocol 4 and runtime 1.0.129 with authentication disabled. An absent SDK, deterministic simulations and error responses exercised denial, cancellation, account or model changes, offline enforcement, selected-text preview, individual changes, structured debrief, rejection, edit, accept, undo and remembering terms. No signed-in request or paid model call was made.
- **Visual documentation** — six editable Saydraw diagrams were rendered and checked in Edge with local embedded Geist fonts. No HTTP request was needed to view the SVGs.

## Reproduce and interpret

Use the [release checklist](RELEASE.md) for exact commands. Test outputs are local reports in `artifacts/`. The main records are `speech.json`, `browser.json`, `microphone.json`, `live.json`, `meeting.json`, `meeting-pages.json`, `international.json`, `international-pages.json`, `meeting-review.json`, `meeting-review-pages.json`, `demo.json`, `diagrams.json`, `accuracy/summary.json`, `package-test.json`, `window.json`, `offline.json`, `rebuild.json`, `provider.json`, `sdk-probe.json` and `names.json`. Test profiles and user homes are disposable. The isolated registry never accepts a publish request.

Network observation covers app-controlled browser requests, the disposable registry and deliberate offline runs. It is not a machine-wide packet capture. The user's enterprise proxy, trusted certificates and identity, physical microphone, device unplugging, a browser-managed installation, live provider, hosted workflow runners and actual public deployment remain unverified. Browser storage eviction is possible. File decoding outside PCM WAV depends on codecs and memory. No account, external model hosting or optional provider is needed for core speech.
