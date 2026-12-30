# Voxworks Studio

**[Open Voxworks Studio](https://thomasrohde.github.io/voxworks/)** · [Privacy](docs/PRIVACY.md) · [Measured accuracy](docs/ACCURACY.md) · [Builds and deployments](https://github.com/ThomasRohde/voxworks/actions/workflows/pages.yml)

Dictate a note, transcribe a recording or work through a guided interview in Danish, Swedish, Norwegian, Lithuanian, Finnish or English. Speech runs locally on the CPU in a WebAssembly worker. No account or API key is required.

**Try it in your browser.** Open [Studio](https://thomasrohde.github.io/voxworks/) in Edge or Chrome. Choose **Dictate → Meeting setup → Soundcheck**. On the first visit, choose **Get speech model** to prepare Danish and English from the site (about 72 MB), then **Play sample**. Watch the live transcript switch languages. Your microphone stays off.

The browser edition stores work in this browser profile. Use fictional material for demos. For confidential meetings, use an approved installation and follow your organisation's recording policy. See [storage and network boundaries](docs/PRIVACY.md).

![Voxworks Studio on a Windows laptop with local speech models ready](docs/screenshots/studio.png)

## Run locally

The npm packages are unpublished. To run locally with all six languages included, use Node.js 22.18 or newer, npm and Edge or Chrome.

```powershell
git clone https://github.com/ThomasRohde/voxworks.git
cd voxworks
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm start
```

`npm start` runs the prepared launcher. From this built checkout, `npx --offline voxworks` also works. To use the exact unpublished npm tarballs from an entirely different directory, see [Install offline](docs/OFFLINE.md).

**Presenting to colleagues?** Run `npm run release:pack` followed by `npm run demo` from the source checkout or `node .\demo.mjs` inside the prepared release folder. The [two-minute rehearsal](docs/DEMO.md) uses the seven actual archives and a separate local home.

After the packages have been published to your approved registry, the usual command is

```powershell
npx voxworks
```

The first run obtains seven archives through npm. The app opens on `http://127.0.0.1:47381/`. Choose the spoken language on the recorder or select Auto-detect. Press Record to request microphone access. All six languages come with the npm installation. No account, API key, Python, compiler, extra model server or dedicated GPU is needed. Leave the terminal running. Ctrl+C stops the host.

### See the words as you speak

In **Dictate**, choose the language you hear, press **Record** and speak. [Live words](docs/screenshots/streaming.png) appear on the page with a dotted underline. The recogniser can revise those words. As each phrase settles, the underline disappears and the text becomes editable. You can type while recording. Press **Stop** to release the microphone and finish the last phrase.

**Room audio** is the default for nearby speakers. **Voice focus** asks the browser to reduce background sound. The setting lasts until you reload. The input menu shows the selected microphone once the browser supplies its name.

The meter shows sound intensity. Music, hum and distant dialogue can move it without yielding clear words. If Voxworks reports sound but no words, check the recognition language on the recorder, move the microphone closer or try a different input. **Auto-detect** listens for a few seconds and can retry when a recording begins with noise. Selecting the spoken language directly gives the fastest start.

### Record an approved Teams meeting

In **Dictate**, open the **Microphone** menu under the recorder. Select **System audio** for the sound you hear or **Mic + system audio** to include your own voice. The combined mode has separate level indicators and a Voxworks mic mute. Use headphones to avoid picking up the same voice twice. Muting in Teams leaves the Voxworks mic on.

1. Follow your organisation’s rules and get everyone’s permission first. Voxworks cannot notify participants.
2. Select the spoken language. For a WAV as well as a transcript, click **Transcript only** and enable **Keep recordings** before recording. This is a persistent setting for subsequent recordings.
3. Press **Record**. For Teams on the web, choose the Teams tab in the same browser and turn on tab audio. For the Windows desktop app, select its window with audio if offered, or **Entire screen** with **Share system audio**. That option can include sounds from other apps. Voxworks immediately stops the video track.
4. Check for [live words and input levels](docs/screenshots/meeting-live.png). Press **Stop** to finish. With retention on, expand **Audio** for playback and **Download** to save the mono WAV.

The browser chooses which sources are available. If an embedded view does not offer sharing, use [the local app in desktop Edge or Chrome](http://127.0.0.1:47381/). See [capture limits and privacy](docs/PRIVACY.md#meeting-audio).

### Work in Danish and English

1. In **Dictate → [Meeting setup](docs/screenshots/vocab-setup.png)** enable **Danish + English** for an alternating conversation. The local recogniser listens again after a complete utterance. Leave a pause when switching. Use **DA** or **EN** for short answers and **Auto** to resume switching. For a single-language meeting, selecting that language directly avoids the identification delay.
2. Select the relevant **Banking**, **IT & security** and **Business meetings** dictionaries for your profile. Browse their 613 entries across the two languages. **[Pick from agenda](docs/screenshots/vocab-agenda.png)** suggests terms locally. Choose up to 12 names or terms for the next recording, then **Done → Save**. Only selected hints reach the decoder. A hint can help or hurt accuracy.
3. After stopping, open **[Meeting review](docs/screenshots/meeting-review.png)**. Check amounts, decisions, risks, follow-ups and questions. A match can include a denial or a proposal. Play the highlighted sentence where matching audio is available. Select excerpts and choose **Create note** to keep them in a separate document. The original remains in **Documents**.

See the [measured accuracy and limitations](docs/ACCURACY.md) for read speech, Danish parliamentary speech, international earnings calls and alternating languages. Speech and review are local. Neither requires Copilot.

### Try it without a microphone

Choose **Transcribe** and select [the Danish speech fixture](tests/speech/da-DK.wav) from the source checkout. Click a word to hear it. Use the pencil to correct a name, choose **Remember correction** and preview the rule before saving. Repeat with a fresh transcription.

```powershell
node .\bin\voxworks.mjs transcribe .\tests\speech\en-US.wav --lang auto
```

The [source test fixtures](tests/speech/README.md) stay in the checkout. The separate 20-second Soundcheck sample is included in both editions.

## Choose a workspace

| Workspace | First action | Result |
| --- | --- | --- |
| Dictate | Type or record. Pause to check a sentence. | A document with the machine result and your edits kept separately. |
| Transcribe | Drop local audio or video. | Seekable words, editable timestamped segments, search and replace, TXT, Markdown, SRT, WebVTT or JSON. |
| Debrief | Choose a meeting, customer, architecture, incident, project or personal template. | Sections you fill by voice or keyboard and a formatted final account. |
| Interview | Choose a discovery, assessment, transfer or decision interview. | One prompt at a time, saved progress, skip, revisit and reorder. |
| Lexicon | Test `service now` → `ServiceNow`. | Scoped terminology, optional decoder hints, history and usage counts. |

**Ctrl+K** opens commands. **Ctrl+Shift+R** toggles the recorder when the browser passes the shortcut through. **Ctrl+Z**, **Ctrl+Y** and **Ctrl+Shift+Z** edit text history. Escape closes a dialog or exits focus mode. Arrow keys move between timed words, then Enter plays from that word.

## Speech and language

| Language | Preferences | Shared model |
| --- | --- | --- |
| Danish | da-DK | Nordic |
| Swedish | sv-SE | Nordic |
| Norwegian | nb-NO (Bokmål) and nn-NO (Nynorsk) | Nordic |
| Lithuanian | lt-LT | Baltic |
| Finnish | fi-FI | Uralic |
| English | en-GB and en-US | English |

Choose interface, recognition, document language and translation target separately. Standard Auto-detect selects one language per recording or file from the built-in portfolio. The two-language option in Dictate checks subsequent turns. It does not separate overlapping speakers. Set the document language to Nynorsk to prefer that written form when Norwegian is detected. English preferences use the same acoustic model. A profile stores defaults for new work.

## Two ways to run the same app

![The npm launcher serves the shared app to Edge on loopback. Pages serves the same static speech assets to a browser.](docs/diagrams/distribution.svg)

The Windows launcher reads speech assets straight from pinned npm dependencies. Personal data lives in `~/.voxworks`. The [static Pages build](docs/DEPLOYMENT.md#static-pages) runs under a repository subpath. On Pages, choose a language and prepare it on the recorder, or drop a file to load its pack and transcribe in one step. **Speech models** can prepare all six languages for disconnected use. Pages stores data in that browser. Transfer JSON between editions to move work explicitly.

Audio retention defaults to off. The optional GitHub Copilot adapter exists only on the local host and needs a separate SDK installation, a user-initiated access check and explicit approval of the text and model. All core workflows run without it.

## Reference

- [CLI and corporate deployment](docs/DEPLOYMENT.md) · [Offline provisioning](docs/OFFLINE.md)
- [Rehearsal guide](docs/DEMO.md) · [Accuracy tests and sources](docs/ACCURACY.md)
- [Architecture and editable Saydraw diagrams](docs/ARCHITECTURE.md) · [Language extensions](docs/LANGUAGES.md)
- [Privacy, storage and network traffic](docs/PRIVACY.md) · [Import, vocabulary and templates](docs/FORMATS.md)
- [Optional Copilot setup and limits](docs/COPILOT.md)
- [Screenshots and test evidence](docs/VERIFICATION.md) · [Release checklist](docs/RELEASE.md)
- [Third-party notices](THIRD_PARTY.md) · [Design notes](docs/DESIGN.md)

Speech uses [tinyasr](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) v10. The application currently declares `UNLICENSED` pending an owner decision about distribution terms. Each third-party component retains its own licence.
