# Voxworks Studio

```powershell
npx voxworks
```

**Transcribe meetings live on your laptop.** Danish, Swedish, Norwegian, Lithuanian, Finnish and English come built in. Speech recognition runs locally without an account or API key.

[npm package](https://www.npmjs.com/package/voxworks) · [Try in your browser](https://thomasrohde.github.io/voxworks/) · [Privacy](docs/PRIVACY.md) · [Measured accuracy](docs/ACCURACY.md) · [Apache 2.0](LICENSE)

Run the command above in a terminal with **Node.js 22.18+**, npm and Edge or Chrome installed. The first run of version 0.3.0 downloads about **199 MB** through your configured npm registry, including all speech models. Studio opens at [127.0.0.1:47381](http://127.0.0.1:47381/). Keep the terminal open while you work. Press **Ctrl+C** to stop Studio.

**New in 0.3.0** · [Speaker labels](docs/SPEAKERS.md), [Accuracy Lens](docs/REVIEWING.md) and manual Danish ↔ English switching. Try a [two-minute rehearsal](docs/DEMO.md) without a microphone. See the [release notes and known limitations](docs/CHANGELOG.md).

**Switch languages as people speak.** In 0.3.0 choose **Dictate → Language Pair · DA ↔ EN**, select the first language and press **Record**. Tap **F8** between turns or click **DA** or **EN**. Keep Studio focused outside the editor. Your profile remembers the choice. Automatic identification and automatic switching are separate opt-in Beta features. [Try it in a meeting](docs/LANGUAGES.md#language-pair).

**Try it in 20 seconds.** Choose **Dictate → Meeting setup → Soundcheck → Play sample**. Watch the transcript switch from Danish to English. Your microphone stays off.

The npm edition saves your work in `~/.voxworks` by default. See [offline installation](docs/OFFLINE.md), [corporate deployment](docs/DEPLOYMENT.md) and the [clean install test](docs/CHANGELOG.md#verification-and-limitations).

![Voxworks Studio on a Windows laptop with local speech models ready](docs/screenshots/studio.png)

## Browser edition

Open [Voxworks Studio on GitHub Pages](https://thomasrohde.github.io/voxworks/) in Edge or Chrome. On your first visit to Soundcheck, choose **Get speech model** to prepare Danish and English from the site (about 72 MB), then **Play sample**.

The browser edition stores work in this browser profile. Use fictional material for demos. For confidential meetings, use an approved installation and follow your organisation's recording policy. See [storage and network boundaries](docs/PRIVACY.md).

## Using Studio

### See the words as you speak

In **Dictate**, choose the language you hear, press **Record** and speak. [Live words](docs/screenshots/streaming.png) appear on the page with a dotted underline. The recogniser can revise those words. As each phrase settles, the underline disappears and the text becomes editable. You can type while recording. Press **Stop** to release the microphone and finish the last phrase.

**Room audio** is the default for nearby speakers. **Voice focus** asks the browser to reduce background sound. The setting lasts until you reload. The input menu shows the selected microphone once the browser supplies its name.

The meter shows sound intensity. Music, hum and distant dialogue can move it without yielding clear words. If Voxworks reports sound but no words, check the recognition language on the recorder, move the microphone closer or try a different input. **Auto-detect · Beta** listens for a few seconds and can retry when a recording begins with noise. Selecting the spoken language directly avoids that wait.

### Record an approved Teams meeting

In **Dictate**, open the **Microphone** menu under the recorder. Select **System audio** for the sound you hear or **Mic + system audio** to include your own voice. The combined mode has separate level indicators and a Voxworks mic mute. Use headphones to avoid picking up the same voice twice. Muting in Teams leaves the Voxworks mic on.

1. Follow your organisation’s rules and get everyone’s permission first. Voxworks cannot notify participants.
2. Select the spoken language. For a WAV as well as a transcript, click **Transcript only** and enable **Keep recordings** before recording. This is a persistent setting for subsequent recordings.
3. Press **Record**. For Teams on the web, choose the Teams tab in the same browser and turn on tab audio. For the Windows desktop app, select its window with audio if offered, or **Entire screen** with **Share system audio**. That option can include sounds from other apps. Voxworks immediately stops the video track.
4. Check for [live words and input levels](docs/screenshots/meeting-live.png). Press **Stop** to finish. With retention on, expand **Audio** for playback and **Download** to save the mono WAV.

The browser chooses which sources are available. If an embedded view does not offer sharing, use [the local app in desktop Edge or Chrome](http://127.0.0.1:47381/). See [capture limits and privacy](docs/PRIVACY.md#meeting-audio).

### Check a difficult passage in 0.3.0

Open **Transcribe → Try an offline example → Run local test**. Listen to a stereo recording with one channel inverted. Compare the transcript from mixing the two channels with the result from keeping the usable signal. A second example marks a deliberate cut in the audio. The recognizer produces both readings on your laptop.

Use **Accuracy Lens** to check an amount, a negation, a name or a change of language. Replay a passage more slowly, compare a real alternate reading when one is available, then confirm or correct it. An edit stays in the document unless you deliberately save a rule. The original words and times remain available.

**Settings → Performance** offers Live, Balanced and Precision. Balanced is the default. A growing capture queue can cancel an optional reread. See [the English and Danish walkthrough](docs/REVIEWING.md) and [the measurement protocol](docs/MATCHED.md).

### Follow the speakers

Turn on **Speakers** before you press **Record** or import a file. The conversation view pairs timed words with tentative speaker labels. A microphone can pick up several people. A shared tab can too. Use the coloured timeline and speaking times to find a passage. Click a speaker to rename them throughout, or correct a single turn. Review overlaps before attributing a quote. Meeting review asks you to confirm decisions and action owners.

For an approved YouTube interview, open the player and Studio in the **same browser profile**. Choose **System audio**, press **Record**, select only the video tab, enable **Share tab audio**, then play the video. The microphone stays off. The video needs connectivity. Local recognition does not.

**Settings → Performance** defaults to **Auto**. A local check can select WebGPU for voice embeddings. **CPU only** skips GPU setup. Words continue on tinyasr in both modes. [How speaker processing works](docs/SPEAKERS.md#how-it-works) · [Benchmark evidence](docs/DIARIZATION.md).

### Work in Danish and English

1. Open **Dictate → Meeting setup → Language Pair** to switch Danish and English yourself. Press **F8** after one person finishes and before the next words. With Teams or a shared tab in front, return focus to Studio first. **Danish + English · Auto-switch · Beta** is a separate option for listening again after complete utterances. Public 0.1.0 calls that option **Danish + English**.
2. Select the relevant **Banking**, **IT & security** and **Business meetings** dictionaries for your profile. Browse their 613 entries across the two languages. **[Pick from agenda or file](docs/screenshots/vocab-agenda.png)** in the candidate suggests terms locally. The public version calls this **Pick from agenda**. Choose up to 12 names or terms for the next recording, then **Done → Save**. Only selected hints reach the decoder. A hint can help or hurt accuracy.
3. After stopping, open **[Meeting review](docs/screenshots/meeting-review.png)**. Check amounts, decisions, risks, follow-ups and questions. A match can include a denial or a proposal. Play the highlighted sentence where matching audio is available. Select excerpts and choose **Create note** to keep them in a separate document. The original remains in **Documents**.

See the [historical 0.1.0 results](docs/ACCURACY.md) for read speech, Danish parliamentary speech, international earnings calls and alternating languages. Speech and review are local. Neither requires Copilot.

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

Choose interface, recognition, document language and translation target separately. In 0.3.0 each profile starts with a specific recognition language. **Auto-detect · Beta** can identify the opening language, and **Auto-switch · Beta** can check successive Danish and English turns. Both start off. Select a language explicitly for very short replies or when similar languages cause mistakes. Set the document language to Nynorsk to prefer that written form when Norwegian is detected. English preferences use the same acoustic model.

## Two ways to run the same app

![The npm launcher serves the shared app to Edge on loopback. Pages serves the same static speech assets to a browser.](docs/diagrams/distribution.svg)

The Windows launcher reads speech assets straight from pinned npm dependencies. Personal data lives in `~/.voxworks`. The [static Pages build](docs/DEPLOYMENT.md#static-pages) runs under a repository subpath. On Pages, choose a language and prepare it on the recorder, or drop a file to load its pack and transcribe in one step. **Speech models** can prepare all six languages for disconnected use. Pages stores data in that browser. Transfer JSON between editions to move work explicitly.

Audio retention defaults to off. The optional GitHub Copilot adapter exists only on the local host and needs a separate SDK installation, a user-initiated access check and explicit approval of the text and model. All core workflows run without it.

## Build from source

```powershell
git clone https://github.com/ThomasRohde/voxworks.git
cd voxworks
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm start
```

`npm start` runs the prepared launcher. From this built checkout, `npx --offline voxworks` also works.

For an isolated demo, run `npm run release:pack` followed by `npm run demo` from the source checkout or `node .\demo.mjs` inside the prepared release folder. The [two-minute rehearsal](docs/DEMO.md) uses the ten release archives and a separate local home.

## Reference

- [CLI and corporate deployment](docs/DEPLOYMENT.md) · [Offline provisioning](docs/OFFLINE.md)
- [Rehearsal guide](docs/DEMO.md) · [Accuracy tests and sources](docs/ACCURACY.md)
- [Architecture and editable Saydraw diagrams](docs/ARCHITECTURE.md) · [Language extensions](docs/LANGUAGES.md)
- [Privacy, storage and network traffic](docs/PRIVACY.md) · [Import, vocabulary and templates](docs/FORMATS.md)
- [Optional Copilot setup and limits](docs/COPILOT.md)
- [Screenshots and test evidence](docs/VERIFICATION.md) · [Release checklist](docs/RELEASE.md) · [Builds and deployments](https://github.com/ThomasRohde/voxworks/actions/workflows/pages.yml)
- [Third-party notices](THIRD_PARTY.md) · [Design notes](docs/DESIGN.md)

## License

Voxworks Studio's original code is licensed under the [Apache License 2.0](LICENSE), matching [tinyasr v10](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/LICENSE). Bundled libraries, fonts, models and recordings retain their [respective licenses and credits](THIRD_PARTY.md).

The [older npm release 0.1.0](https://www.npmjs.com/package/voxworks/v/0.1.0) predates this change and its launcher metadata still says `UNLICENSED`.
