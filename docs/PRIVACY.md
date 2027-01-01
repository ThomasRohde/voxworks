# Speech, privacy and data ownership

## What the app keeps

**Speech recognition is local.** The app runs tinyasr on this device. Language identification with tinyLID is optional in 0.3.0. Manual language selection and Language Pair skip it. The separate Soundcheck demo uses it when you choose to run the demo. It does not call Web Speech, cloud transcription or an external model runtime. There is no app analytics collector, advertising SDK, tracking pixel or remote font.

The language shortcut is a key handler in the focused Studio page. It does not listen to Teams, other apps or other tabs. Pair preference and the last side are stored in the active profile. Language changes are saved with the document on the sample timeline. They do not enroll voices.

The browser may enumerate available inputs. A user action is required to request microphone access. **Room audio** asks the browser to disable noise suppression, echo cancellation and automatic gain control. This can pick up other people and nearby speakers. **Voice focus** requests those filters for the current session. Device processing varies. Neither option isolates an individual speaker.

Pause suspends capture into the recognizer while the tracks stay open. Stop releases all inputs before waiting for final words. Provisional text, PCM and model memory belong to the current session. With retention off, the app writes no captured audio to storage. A selected file remains a browser File for playback in this session. Its name, duration, transcript and timestamps can be saved.

| Data | Launcher | Static PWA |
| --- | --- | --- |
| Documents, original words, edits and timestamps | `documents/library.json` | IndexedDB studio snapshot |
| Settings, profiles, rules, templates and history | Versioned JSON in the home | Same studio snapshot |
| Optional recordings | `recordings/<uuid>.wav` | IndexedDB audio store |
| Model files | npm dependency tree | Verified compressed bytes in IndexedDB |
| Offline app shell | Browser Cache Storage plus local server | Browser Cache Storage |
| Optional provider | Remembered account label and model ID in settings | Unavailable |

**Settings → Save documents locally** defaults on. Turn it off to remove stored documents, their document-only rules and recordings after confirmation. The current text remains editable until reload. **Keep recordings** defaults off. Turning it off deletes associated saved recordings after confirmation and preserves the text. Removing a document also removes its associated recordings. A voice file is never silently added to a JSON export. Explicitly download a WAV if you want to keep it.

**Lexicon** only saves an approved correction. Deleting a rule leaves a reversible history entry until you clear history. Settings, general vocabulary and profiles persist even if you disable document retention. The service uses a previous version for recovery. A malformed file can leave a separate damaged copy for manual recovery. Interrupted writes, administrator backups, managed browser sync, crash dumps, OS paging and exported files require normal endpoint controls. Deleting app data cannot guarantee forensic erasure. Data files and browser storage are readable under the local account. Apply your organization's disk encryption, access controls and retention rules. Use an approved non-synced path for sensitive work.

## Rechecking local speech in 0.3.0

- **Live** has no extra review window. **Balanced** and **Precision** keep up to 12 or 20 seconds of audio in a rolling review buffer. A selected passage can briefly have a second in-memory copy in a cancellable local worker. The review buffer is cleared on pause, termination, timeout or replacement by a new turn. Normal capture and transcription queues drain separately. This does not turn on recording retention.
- **Accuracy Lens** can retain original and alternate words, their times, selected languages, review flags and earlier wording for undo. Someone with access to a saved project or its full JSON export can read earlier wording. Correcting a transcript does not redact the original. For a limited disclosure, create a separate text export and inspect it before sharing.
- **Listen again locally** reads a short passage only when the source is available. The file stays local. A preview is temporary until its reading is selected and saved. The built-in examples use modified copies of the bundled public samples and never request the microphone.
- **Agenda files** are read as plain text in the browser. Review the suggestions locally. Selected terms are temporary, but their appearance in a transcript follows the document's retention policy. A rule with a nearby-word condition stores that condition. Exporting a portable 0.2 copy deliberately omits those rules and their history.
- Local retries, alternate readings and diagnostics never invoke Copilot. The optional provider still requires explicit review and approval. See [provider controls](COPILOT.md).

## Optional speaker labels

**Speakers** starts off. Enable it before a recording or import. The setting persists. Studio computes short-lived voice features on the device and discards the speaker bank when the worker ends. No cross-meeting enrolment or directory lookup occurs. A new take starts fresh even in an existing document. Names entered by hand, anonymous labels, times, lane, uncertainty and overlap can accompany the document. These labels and even a transcript without names can be sensitive. Use session-only documents for material you should not keep.

Only user-selected text goes to an explicitly enabled provider. Do not copy attributed passages to a service without approval.

Local performance checks use generated tones and noise. Auto evaluates the current device inside the browser. Settings shows the most recent check, including the adapter vendor and architecture if the browser supplies them. The app keeps this information in memory, excludes it from documents and sends no benchmarks. CPU only skips GPU setup. Administrative policy can limit either capture or hardware acceleration.

Multiple voices can share one source. Speaker labels are fallible. Simultaneous voices share one transcript. Check the original audio, if available, and confirm names, commitments and owners before sharing. A recording indicator inside Voxworks cannot notify people in other apps.

## Meeting preparation and review

- **Soundcheck** uses either the bundled exercise or an explicit mic test. The app discards the result when you leave it and never records a document or a WAV for that test. The sample plays through the selected system output. Use headphones near a live meeting.
- **Pick from agenda** parses text in this browser. The app omits common call links and passcodes from suggestions, but this is not a redaction tool. Paste only approved content. Closing the picker discards the pasted text. Selected hints are session-only. They clear after use, a profile or active document change, or a reload. Terms that the engine writes into a transcript follow its usual retention and export rules.
- **Dictionaries** save enabled topics on the active profile. Custom spelling rules, their usage and any edits you decide to remember can persist. The app has no directory, Outlook or Teams integration.
- **Meeting review** runs locally. A match for a decision can include a denial. Check the actual wording, numbers and speaker context. Play a matched excerpt only where permitted. Creating a note copies your selected text and matching timestamps into a separate document with the usual retention setting. Deleting the source leaves independently created notes intact.
- **Rehearsal** stores documents in the `rehearsal` subdirectory of the Voxworks home. It can reopen earlier test notes. Keep the projector on fictional or approved material.

## Meeting audio

Follow your organisation’s rules and get permission from the people involved before transcribing or recording. Voxworks operates independently of Teams. It cannot notify attendees, see attendance or follow the Teams mute button.

| Input under the recorder | What reaches Voxworks |
| --- | --- |
| Microphone | Only the chosen microphone. Room audio is the initial mode. |
| System audio | The sound shared in the browser chooser. No microphone request. A Teams tab with tab audio limits what you share. Entire screen with system audio can include notifications and unrelated apps. |
| Mic + system audio | Separate microphone and share lanes on one clock for speaker labels. The transcript and any retained WAV use the echo-checked mono mix. Voice focus is the initial mic mode unless you already chose a mode. Use headphones to prevent speaker bleed. The mic button beside the two meters mutes only the Voxworks microphone. |

The [browser sharing API](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) requires a new selection each time. Audio availability varies by browser, operating system and [managed Edge policy](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/screencaptureallowed). Voxworks immediately stops the required video track and never reads or saves screen frames. A share with no audio track stops before the microphone request. Ending the share ends the whole take. Reloading returns the input selector to Microphone and never starts a recording.

If you need a WAV, enable **Keep recordings** before starting. This preference persists across sessions. The default is transcript only. **Stop** finalises the WAV. Closing the window during capture can lose the unfinished audio. The local host accepts up to 256 MiB per recording, about 2 hours 19 minutes of mono 16 kHz PCM including earlier takes in that section. Start a fresh note for longer recordings. Browser storage limits can be lower. If audio storage fails, expand **Audio** and download the temporary WAV before leaving the page.

## Network inventory

| Trigger | Destination | What crosses the boundary |
| --- | --- | --- |
| npm acquisition or upgrade | Configured npm registry, usually `registry.npmjs.org` or an internal mirror | Standard npm package metadata and archives. npm controls its own credentials, audit and update checks. |
| npx application and worker | `http://127.0.0.1:47381/` or explicitly selected port | App files, WASM, model bytes, user-authorized home operations, state and opted-in recordings. Traffic stays on loopback. |
| Pages initial visit and updates | The deployment origin and repository path, for example `https://OWNER.github.io/REPOSITORY/` | Static app files, icons, scripts, fonts, WASM, identifier and pack requests. Web server access logs can record normal request metadata. |
| Pages pack provisioning | Same path under `models/` | GET for the selected pack. Its name can reveal a language choice. The speech input and transcript stay in the browser. |
| Copilot access check, only when requested | Local provider and the approved GitHub identity and Copilot services | Account status and available models. The status request contains no document. |
| Explicit Copilot transformation | The same optional provider | One previewed passage, task instruction, model and necessary session metadata. A debrief request also shows the prompts. No audio. See [SDK limitations](COPILOT.md). |
| Maintainer asset refresh | `raw.githubusercontent.com` at the pinned revision, plus `api.github.com` for a lock refresh | Public upstream assets, only when the maintainer runs the acquisition tool. This code is outside the runtime application. |
| Optional maintainer accuracy research | Public dataset hosts and redirects for Google FLEURS, FT Speech and Rev Earnings-22 | Separately invoked Python fixture collectors retrieve public speech and references. No user files are inputs. Acquisition never runs on install, build, launch or the standard test workflows. |

Build-time dependencies use npm. GitHub Actions use GitHub's runner and artifact infrastructure only when an authorized maintainer runs a workflow. Research and test clip provenance links are documentation. They are never used by the build or the running recognizer.

**Privacy** shows the engine, locale, worker threads, model readiness, microphone, retention switches and observed attempts to download packs or use Copilot within the current page. Counts include failed attempts. They omit loopback asset reads and cannot measure individual SDK connections, npm, browser background requests or unrelated programs.

**Offline mode** disables further app-initiated model downloads and Copilot. The launcher flag also enforces denial on the HTTP API. With the Pages shell and speech packs cached, new offline sessions can transcribe without a reachable server. Browser-managed service worker updates and npm resolution have independent network policies. Use the npm offline flag and enterprise network controls when external egress must be blocked.

## Loopback boundary

The host listens on IPv4 loopback only. It checks Host, rejects foreign Origin and cross-site fetch metadata, requires a custom API header and a short-lived process token for user operations, and requires the exact origin for writes. There is no wildcard CORS endpoint. Routes address specific state, model IDs or UUID-named recordings. The open-folder operation uses only the configured home. The app serves a restrictive same-origin content policy. No endpoint executes submitted commands, accepts arbitrary file paths or runs remote code.

A browser origin is a security boundary. A malicious local process, browser extension with sufficient permissions, compromised npm package, administrator or a compromised site sharing the Pages origin can defeat these controls. Use approved distribution and a trusted dedicated hosting origin. See [observed network tests](VERIFICATION.md) for what was measured.
