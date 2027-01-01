# Reproduce the speaker tests

[Results and scoring](DIARIZATION.md) · [Test programme](VERIFICATION.md) · [Licences](../THIRD_PARTY.md) · [Release procedure](RELEASE.md)

These steps are for maintainers. A colleague using `npx voxworks` needs none of the research tools, recordings or websites below. Work in a clean source checkout and keep any real meeting out of the test directory. Never use a personal browser profile or home for the benchmark.

## Prepare a local release

Use Windows, Node.js 22.18 or later, npm and an installed Edge or Chrome. The recorded test system used Node 25.9.0, npm 11.21.3 and Edge 159.0.4402.78. See [the full checklist](RELEASE.md) for all regression tests. From a new checkout in PowerShell, run

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run release:pack
npm test
npm run test:package
npm run test:speakers:ui
npm run test:speakers:ui -- --pages
npm run test:speakers:cache
npm run test:speakers:practice
npm run test:speakers:practice -- --pages
```

`release:pack` builds `dist/` and `artifacts/release-0.3.0/` in this checkout. The sealed baseline retains `artifacts/release-0.2.0/`. For the matched word study, use [the comparison protocol](MATCHED.md). The test registry verifies every archive. npx gets a new directory, user home, npm configuration and cache. The test config restricts the registry to loopback and disables lifecycle scripts. It does not change the usual npm settings. Browser tests use new profiles and stop their own servers.

For the migration test keep the original launcher from the published release. If missing, acquire just that archive through the approved npm registry. The [pinned 0.1.0 manifest](../tests/diarization/0.1.0.json) supplies integrity values for the previous launcher and all six shared packages.

```powershell
New-Item -ItemType Directory -Force artifacts/release-0.1.0
npm pack voxworks@0.1.0 --ignore-scripts --pack-destination artifacts/release-0.1.0
npm run test:speakers:upgrade
```

The [upgrade test](../tests/diarization/upgrade.ts) teaches a correction on 0.1.0, changes the disposable registry’s latest version and starts `npx voxworks` again on the same origin. It checks the original document, a fresh recognition with the correction applied and a subsequent offline restart. It compares actual tarball requests against the first install.

## Build the local, non-distributable evaluation set

This separate, optional acquisition step requires an approved maintainer network. Review each dataset’s current terms and the [selection rules](DIARIZATION.md#source-sets). The scripts use public AMI files at Edinburgh, BUT Speech@FIT and VoxConverse annotations from GitHub, authors’ audio at KAIST, DTU recordings at Zenodo and selected FLEURS sentences from the pinned Google dataset. They use no gated model, account or media-player download. Some hosts require HTTP byte ranges. If a host is unavailable, record that set as missing. A partial selection is not comparable to the tables.

Use Python 3.13.7 with NumPy 2.3.1, SciPy 1.16.3, SoundFile 0.13.1 and ONNX Runtime 1.31.1 for the DTU proxy labels. FFmpeg 8.0.1 with libopus handles the codec stress cases. The installed Windows Helle and Zira voices provide synthetic speech locally. Run the following in a fresh test directory rooted at the checkout.

```powershell
python tests/diarization/ami.py
python tests/diarization/ami.py --extra
python tests/diarization/vox.py
python tests/diarization/vox.py --extra
python tests/diarization/vox.py --long
python tests/diarization/dtu.py
python tests/diarization/panels.py --acquire
python tests/diarization/fleurs.py
powershell.exe -NoProfile -File tests/accuracy/voices.ps1
powershell.exe -NoProfile -File tests/accuracy/voices.ps1 -SwitchLanguages
python tests/diarization/mixes.py
```

`.scratch/speakers/` holds PCM, reference turns, source information and per-case hashes. Check the selection before scoring. The expected counts are 15 development inputs, 14 first evaluation inputs, 14 confirmation inputs, six additional meeting series excerpts, three long recordings, 16 two-mic conversations, eight joined bilingual tests, sixteen simulated panels and eleven scheduled cases including silence. Synthetic voice versions can change the hashes. Never distribute these folders, individual voice vectors or meeting content.

The [panel script](../tests/diarization/panels.py) reads additional archive members only with `--acquire`. Omit the option after initial provisioning. Six-person panels use pairs 5, 6, 7 and 8, 10, 11. The selection takes the first six published pairs after pair 4 with all four required files. Studio sees a single stream without information about the sources. Score ordinary PCM and Opus separately.

## Optional reference comparison

The published reference implementation and PLDA data are only for a separate, authorised benchmark. Check the [licence conflict](../THIRD_PARTY.md) first. Omit the batch comparison if those terms or access are unsuitable. The candidate runs independently of this step.

Place the public `plda-params-vbx.json` from [the reviewed revision](https://huggingface.co/briox/diarization-js-community-1/tree/7f02c43a14eff6d4dea0a4f8099f1ca48eb163b8) in `artifacts/diarization/`. Expected SHA-256 is `528e539c912eb559e86616905b06c6d016d04dd72af7200917503d087699fa75`. [The runner](../tests/diarization/baseline.mjs) verifies this, the npm archive and both app model digests. It invokes the batch API with full audio, no hosted helper and one WASM thread.

```powershell
New-Item -ItemType Directory -Force artifacts/diarization
npm pack diarization-js@0.1.0 --ignore-scripts --pack-destination artifacts/diarization
$cases = Get-ChildItem .scratch/speakers/test/*.json | Sort-Object Name |
    ForEach-Object { 'test/' + $_.BaseName }
node tests/diarization/baseline.mjs @cases
```

## Score first labels and final turns

Trials use single-thread WASM and a 16 kHz sample clock. `--early` and `--timing` are development-only sweeps. The scorer rejects a parameter sweep on a reserved partition. `--initial` reproduces the original held-out condition before early identity reconciliation. The estimator never receives a reference speaker count or activity label.

```powershell
npm run test:speakers:score -- dev --early --original-levels
npm run test:speakers:score -- dev --timing --original-levels
npm run test:speakers:score -- test --initial
foreach ($split in 'dev','test','confirm','series','long','mix','dtu','bilingual','panels') {
    npm run test:speakers:score -- $split
    if ($LASTEXITCODE) { throw "Scoring failed for $split" }
}
npm run test:speakers:summary
```

The [summary builder](../tests/diarization/summary.ts) rejects a mix of calibrations and repeated clip IDs. Each sample has an audio digest, denominator, miss, false alarm and confusion counts. Group rates pool the frame counts. Inspect individual failures as well as averages.

## Measure the live word decoder

The speech model and WebAssembly binaries are unchanged. Test the live decoding policy separately from speaker matching. Use the same Python environment and local speech sets as above. The [FLEURS sampler](../tests/accuracy/fetch_fleurs.py) uses the standard library. In PowerShell, run

```powershell
python tests/accuracy/fetch_fleurs.py dev test
$env:RUN_ID = 'pressure1'
$env:MODES = 'economy,standard'
npm run test:speakers:asr -- pressure
$env:RUN_ID = 'pressure2'
$env:MODES = 'both,guard'
npm run test:speakers:asr -- pressure
$env:RUN_ID = 'development'
$env:MODES = 'both,standard'
npm run test:speakers:asr -- dev
$env:RUN_ID = 'draft-dev'
$env:MODES = 'short,quick,long'
$env:TRIAL = 'da-DK-8,da-DK-24,da-DK-40'
npm run test:speakers:asr -- dev
Remove-Item Env:TRIAL
$env:RUN_ID = 'pressure3'
$env:MODES = 'long,short,quick'
npm run test:speakers:asr -- pressure
$env:RUN_ID = 'quiet'
$env:MODES = 'legacy-gain,both,standard,standard-gain'
npm run test:speakers:asr -- quiet
npm run test:speakers:levels
npm run test:speakers:level-report
$env:RUN_ID = 'quality'
$env:MODES = 'standard,both'
npm run test:speakers:asr -- test
npm run test:speakers:asr-report
Remove-Item Env:RUN_ID,Env:MODES
```

The [decoder runner](../tests/diarization/asr-load.ts) submits 40 ms frames as quickly as one WASM thread accepts them. It checks every input sample and measures processing time. A virtual queue adds each packet’s processing time after subtracting the audio time since the preceding arrival, with a floor of zero. Stop includes outstanding work plus the final pass. Standard uses the original policy. Economy selects tinyasr’s low CPU option, Guard limits a continually changing draft and Both enables both settings. The pressure test uses 90 seconds from each of two development files and one minute of the endurance scene.

The draft sweeps reproduce the original gain behavior with `--original-levels` for speaker scoring and a long hold for the decoder's `dev` and `pressure` sets. In the `quiet` decoder test, `legacy-gain` and `both` use low CPU and draft limits. `standard` and `standard-gain` use normal CPU and no additional draft limits. Each pair compares the original gain against the release after a pause. The comparison inserts a quiet natural voice between two synthetic sentences with three start offsets and three gaps. It uses 40 reference words per trial, all taken from the same three sentences.

The [level test](../tests/diarization/levels.ts) separately checks the segmenter, using three offsets and nine controlled inputs. Compare the active time and dominant label in the middle interval, the returning voice and the count of distinct labels. Check silence and three noise controls. This is a sensitivity test. Offsets repeat the same speech and cannot count as new people or independent meetings.

The [quality report](../tests/diarization/asr-report.mjs) requires all 128 Danish and 128 English test readings. Group eight consecutive clips, with their original silence, into each stream. Verify the input digest, duration and reference count for each pair. Compare the original decoder and gain with the full single-thread candidate including pause handling. Sum edit errors and reference words before dividing. Case and punctuation are ignored. This is a timed single-thread comparison without speaker inference. Use the browser results for actual live latency under contention.

## Time the complete live path in Edge

Run in sequence on an otherwise idle machine. Avoid another benchmark, sleep, hibernation or a battery policy change during a measurement. These tests select a uniquely named local browser tab in a private process. They substitute a generated stream for a microphone only in combined mode. They never select a real microphone, a Teams session or a personal tab.

```powershell
npm run test:speakers:matrix -- live
npm run test:speakers:matrix -- bilingual
npm run test:speakers:matrix -- panel
npm run test:speakers:matrix -- files
npm run test:speakers:matrix -- speech
npm run test:speakers:matrix -- faults
npm run test:speakers:matrix -- soak
npm run test:speakers:matrix -- sustained
npm run test:speakers:report
node tests/diarization/endurance.mjs
```

Append `npx` or `pages` to limit a run to one edition. Use `$env:MATRIX = 'repeat'` to retain the first results of a rerun. Individual JSON files, minute samples and matrix status are written to `artifacts/diarization/`. Keep unsuccessful attempts with the release record. Never stamp an interrupted test as passed.

| Suite | Controlled input | What to check |
| --- | --- | --- |
| live | Human-labelled four-person VoxConverse clip | CPU only, Prefer WebGPU and Auto. Inspect the active backend, actual dispatch count, first and final error and first visible label. |
| bilingual | DTU pair 1 in quiet, two languages joined with one second of silence | Both language events, clock continuity and speaker stability. Compare to the separate-mic proxy only. |
| panel | Six speakers in the first DTU quiet panel, Opus at 18 kb/s | Track both languages and recurring speakers across pairs. This is a constructed sequence with proxy labels. |
| files | Fixed WAV bytes for two, four and six speakers, an AMI meeting, English and Danish | Compare text and every word timestamp with speakers off in the same edition. Measure full import latency with ASR active. |
| speech | All 13 existing language fixtures | Check ASR error, timings and text in off, CPU and Auto. A very short file may finish before GPU calibration. |
| faults | Three controlled voices, private worker instrumented after installation | Real device destruction in a test context, simulated out-of-memory, timeout and provider errors on the seventh embedding, plus two startup failures. Verify one bounded replay when needed and a surviving rename. |
| soak | Same virtual microphone and two remote voices, 5,405 seconds wall time per edition | Disable GPU. Check timestamps, gaps, duplicated patches, word updates, recurring labels, queue, process memory, worker shutdown, navigation and save after Stop. |
| sustained | Same mixed source over 1,205 seconds per edition | Prefer WebGPU. A CPU fallback does not qualify as sustained hardware evidence. |

The [live observer](../tests/diarization/observe.js) watches packet timestamps and worker messages in the test window only. CPU-only runs use the browser’s GPU-disable flag in addition to selecting CPU only. Matched file comparisons use the same browser process and switch preferences between reloads. The CPU setting must never initialise a GPU worker. A static install can cache GPU assets while offline use remains entirely on CPU. The mixed-source checks compare midpoints of scheduled clips. They establish continuity of recurring voices. They cannot establish accuracy on an arbitrary meeting.

The [browser report](../tests/diarization/report.mjs) requires matching environment, release fingerprints and fixture bytes across suites. It excludes text, audio, speaker identifiers and detailed turn times. The companion traces contain resource and delivery counters for long runs. `npm run test:speakers:cycles` and `npm run test:speakers:cycles -- --pages` exercise three successive imports in a single tab. Set `$env:MODE = 'auto'` to switch from automatic selection to CPU only and back during this test.

The [delivery measurements](../tests/diarization/delivery.ts) distinguish window fill from work after the most recent packet. Record the arrival time of each 40 ms capture packet in a bounded ring. For a first-pass speaker result, sample detected speech at the centre of every 100 ms cell in the new interval. Count overlap once and report unassigned cells separately. For text, use the decoder’s latest word end when an update advances it. This includes provisional words and can be affected by errors in estimated word boundaries. Measure from the packet containing the sample or word end to worker delivery, before rendering. Exclude missed speech, revisions and work after Stop. Keep out-of-range observations separate from the nearest-rank percentiles. The first visible label has its own display check. The separate last-packet figures exclude time spent filling a window.

The [language check](../tests/diarization/languages.ts) uses the known order of the DTU recordings only after Stop. At each 10 ms frame centre with speech on either microphone, score the language used by the decoder for that audio. Count an overlap once. A missing opening loses credit. The two-part bilingual test checks that the expected decoder covered a majority in each half. The panel reports how many of 18 harder excerpts met that condition. First-match delay includes the gap from the first speech frame to activating the matching model. It is zero when that model was already in use. These figures measure language routing. They cannot establish word accuracy.

For bilingual, panel, fault and video cases, the [packet audit](../tests/diarization/packets.ts) compares both speaker lanes against capture and checks the ordered signal sent to tinyasr after echo suppression, mixing and gain. Fixed-language fault runs require all samples in both paths. During bilingual identification, the decoder may omit extended digital silence or audio examined and rejected by the language detector. Count each separately, verify the detector actually received every rejected nonzero packet and check whether any overlap detected speech. The controlled video recovery case requires zero such overlap. No recording, speech vectors or activity tracks go into the release report.

### Tie the evidence to a package

After running the [release checks](RELEASE.md), run the upgrade, browser suites and both CPU practice sessions against the same archives. Verify the three-import change of performance settings as well.

```powershell
$env:MODE = 'cpu'
npm run test:speakers:room
npm run test:speakers:room -- --pages
npm run test:speakers:video
npm run test:speakers:video -- --pages
$env:MODE = 'auto'
npm run test:speakers:practice -- --disable-gpu
npm run test:speakers:practice -- --disable-gpu --pages
npm run test:speakers:cycles
npm run test:speakers:cycles -- --pages
Remove-Item Env:MODE
npm run test:speakers:report
npm run test:speakers:qualify
npm run test:speakers:dashboard
```

The [video recovery test](../tests/diarization/video.ts) uses FFmpeg only on the maintainer machine. It makes a temporary VP8 and Opus WebM from the licensed Soundcheck readings and a solid colour. Edge plays it in a real shared tab. At nine seconds the harness supplies an invalid media file to the same player and waits for a browser error. Studio must warn when the shared audio goes quiet. The harness reloads the valid file at the interrupted position. The warning must clear, the two languages and two voices must appear in one take, and the microphone must remain off. The test never opens YouTube and cannot diagnose a particular player error.

The [room test](../tests/diarization/room.ts) sends two different voices through one virtual microphone, then routes the second voice through a shared browser tab. Windows Zira reads different banking and IT passages before and after the FLEURS recording. A third Zira passage plays into the muted microphone. Check independent muting, pause, resume, share closure and the returning voice’s label. During Pause the test counts enabled capture tracks and injects a strong 1 kHz marker into the virtual microphone. Check for any peaks above 0.01 between Resume and the end of the quiet sentence. Confirm that mute survives Pause and that the browser releases both tracks. It never opens a hardware input. This controlled routing test cannot establish accuracy in a reverberant conference room.

The [qualification check](../tests/diarization/qualification.mjs) verifies package pins, cache repair, the six previous dependencies, preservation of a saved document and correction, the controlled capture and video recovery tests and both editions’ results. It rejects stale evidence and writes `artifacts/diarization/qualification.json`. Keep a reviewed copy alongside the matching archives. This checks evidence completeness. A successful script run does not decide the error-rate goals or authorise a release.

The [report builder](../tests/diarization/dashboard.mjs) combines the browser, long-run, accuracy, live-word and installation summaries into `measurements.html`. The bundled report works directly from disk. Its test opens it offline, exercises the charts and filters and checks accessibility at laptop and phone widths. Review every field in the release sidecar. Distribute only the report and the reviewed aggregate JSON files. Keep recordings, test documents, raw annotations and individual speaker data out of it.

### Memory isolation

The [endurance report](../tests/diarization/endurance.mjs) uses the complete matrix and its minute-by-minute traces. It checks continued word and speaker updates, the sample count, returning labels, worker shutdown and actual run length. Compare the median of minutes 5–9 with the last five minute samples. The trend is the median of slopes between observations at least 4.5 minutes apart from minute 5 onward. A transcript can grow while the audio queue and speaker bank stay bounded. Inspect the complete time series for bursts and the post-Stop reading for cleanup. A bounded-duration test cannot rule out every possible leak.

`npm run test:speakers:saves` sends 2,700 synthetic state requests to a disposable server, with and without the service worker’s direct local route. It launches no recognizer. The browser has DevTools instrumentation, so its retained request bodies may differ from normal use. To separate engine costs from UI, saving and browser overhead, run

```powershell
$env:MINUTES = '20'
npm run test:speakers:memory -- asr
$env:MINUTES = '25'
npm run test:speakers:memory -- speakers
Remove-Item Env:MINUTES
```

These isolated probes feed audio as fast as it can be processed. They do not replace either wall-clock test. For a real platform rehearsal, follow [the consent and tab sharing guide](SPEAKERS.md) separately. Never automate third-party playback, reuse a private session or save a recording as part of this test.
