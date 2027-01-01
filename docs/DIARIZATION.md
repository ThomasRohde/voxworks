# Local speaker recognition · 0.2.0 qualification

[Try the demo](DEMO.md) · [Speaker controls](SPEAKERS.md) · [Privacy](PRIVACY.md) · [Release procedure](RELEASE.md)

**Scope.** These historical measurements refer to the internal 0.2.0 baseline. See the [0.3.0 release notes](CHANGELOG.md) for the public version. The tests use disposable homes and profiles. A browser tab, a room microphone, a conference roster and an individual voice are different things. Software cannot establish who attended, who consented, or who agreed to an action.

See the [qualification record in the source checkout](evidence/README.md) for scores, failures and the decision about release. Keep this evidence alongside the tested archives. It contains hashes of the archives and is intentionally outside the package it measures.

## Implementation and evidence

The [speaker guide](SPEAKERS.md) covers the workflow and the [architecture](ARCHITECTURE.md) shows where data can travel. The edition started with npx reads installed packages. Pages is tested at `/teams/voxworks/`, without cross-origin isolation, after the selected language packs have been verified and stored. The live test closes the local static server, disconnects the browser context, reloads from the service worker and then starts capture. On npx the test closes its registry before starting capture. An isolated loopback host stays available for settings, documents and runtime files.

### Model path

- The [reviewed manifests](../shared/speaker-assets.json) pin bytes from the [public model export](https://huggingface.co/briox/diarization-js-community-1/tree/7f02c43a14eff6d4dea0a4f8099f1ca48eb163b8) and the [ONNX Runtime Web 1.31.1 archive](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1). The models use floating-point weights. No quantized variant is substituted. See the [rights review](../THIRD_PARTY.md) and each package’s licence and notice.
- The segmenter takes 16 kHz mono float samples. The seven log probabilities represent silence, three individual positions and three pairs. The centre of a 991-sample receptive field with a 270-sample step maps to a 20 ms working grid. An isolated single-frame reversal is suppressed. A local position can change speakers between windows.
- The [feature extractor](../shared/speakers/features.ts) uses 25 ms windows at a 10 ms step, frame mean removal, pre-emphasis 0.97, Hamming window, 512-point FFT, 80 log-Mel powers from 20 Hz to 8 kHz, and mean normalization over selected frames. The input is scaled for 16-bit audio. Select at most 400 frames, preferring speech without overlap. The embedding consumes `[1, frames, 80]` and returns one 256-value vector. It needs enough fresh speech. A very short turn can stay unassigned.
- Every three seconds, each active input contributes at most nine seconds to inference. Match voices using the previous shared interval and bounded, normalized centres. The last 4.5 seconds can change with new evidence. Stop flushes partial input and compares at most 16 centres per source. Only timed speaker turns and words grow with the document. Reconciliation never sends the recording back through the model. Names and manual assignments are protected.
- The live speaker queue permits twelve seconds of waiting PCM with one request in progress. A skipped interval advances the audio clock, appears as a gap and cannot be counted as success. The separate transcription path stops a stalled take at a 30-second backlog. The [source-clock tests](../tests/worklet.test.ts) exercise missing input, mute, pause and 44.1/48/96 kHz capture. A test microphone is always synthetic.

### When people share a microphone

A second reader in the [room exercise](../tests/diarization/room.ts) had a peak about 45 dB below the first. The level meter still moved. In one run the words were present with no speaker. In another the timeline found the speaker but the words were missing. The two paths need different safeguards.

- The [segmenter input](../shared/speakers/levels.ts) can lift a sustained quiet passage within the current window. Require several loud frames and a gap in peak level of over 36 dB. At least twenty 100 ms blocks in the passage must exceed the activity floor of 0.00015 and their peaks must vary by a factor of four. Use one multiplier up to 32× and 20 ms ramps. Embeddings use the original samples.
- The [live recognizer](../src/speech/level.ts) follows rising peaks immediately. During continuous sound the envelope has a 1.2 second decay. After 560 ms with peaks below 1/4096 of full scale it releases the last loud peak so that the next voice can receive up to 16× gain. Neither path changes the meter or an optional saved recording.

These adjustments can miss a short interruption or amplify changing background noise. They do not separate simultaneous words. The [controlled comparisons](BENCHMARKS.md#measure-the-live-word-decoder) test the same voices at different times and levels. A quiet voice in a real, reverberant meeting can behave differently.

Pause disables the selected input tracks and stops the recording clock. On Resume the [capture adapter](../src/speech/media.ts) creates new audio source nodes for the existing authorized tracks. A manually muted microphone stays muted. In an isolated Edge test, an interrupted synthetic microphone replayed about 2.5 ms of a test tone when the next voice began. Reconnecting the node eliminated that marker. The [room test](../tests/diarization/room.ts) checks for it after a pause on both input modes. This finding concerns the test device.

### Keeping words live on a single thread

Early offline Pages tests of an 84-second broadcast exposed a stall. Speaker inference kept up, but a long draft in the speech decoder could delay words by 30 seconds and stop the take. The [tinyasr session implementation](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/session.rs) can re-decode an open sentence repeatedly while waiting for punctuation to stabilize. The cost also depends on how often it needs to check whether the person has stopped talking.

With one ASR thread, Studio now requests tinyasr’s low CPU live option. It reduces mid-sentence work and still uses beam width four at utterance end and Stop. A draft that has stayed open for twelve seconds can finish at an acoustic dip of at least 80 ms. At eighteen seconds it can finish without a gap. On the threaded path these additional cuts only apply when three seconds of words are pending. New turns reuse the loaded model and continue at the next sample. A brief dip preserves the current language. In Danish + English, 640 ms of near-silence after audible input finalises an open turn and re-arms language identification. This uses a fixed RMS ceiling of 1/4096. It gives the native 240 and 480 ms end-of-turn checks time to act and handles an unfinished sentence followed by a clear pause. When the proposed language changes with less than 0.90 detector support, let the window reach 5.6 seconds or Stop. After a strong prior reading of at least 0.80, a conflicting reading below 0.70 can keep the earlier language once. No probability is displayed for that override. A tentative first choice or switch below 0.85, and any such override, re-arm identification at the next internal draft cut. The guard applies only to automatic Danish + English, preserves the buffered opening and never changes earlier words. Ongoing room noise can mask a handover. A manual language lock takes precedence. Hard cuts can still split a word. Imported files use their original decoder.

Three accelerated single-thread development inputs totalled four minutes. The [reproduction guide](BENCHMARKS.md#measure-the-live-word-decoder) explains the virtual queue. These are exploratory timings, each measured once in a separate process per pair of modes. They exclude browser contention and speaker inference.

| Live policy | Pooled real-time factor | Worst queue (s) | Mean time to finish (s) |
| --- | ---: | ---: | ---: |
| Standard | 1.212 | 63.10 | 26.96 |
| Low CPU only | 0.693 | 11.92 | 6.31 |
| Draft limit only | 1.028 | 43.66 | 15.07 |
| Both | 0.625 | 4.52 | 1.74 |

Danish development checks caught a limit of the single-thread path. Among 48 readings in six groups, Standard made 219 errors in 938 words. Both made 172. One difficult group accumulated 34.85 seconds of estimated delay on a busy machine, beyond Studio's 30-second limit. A repeat with the same settings reached 8.95 seconds. Treat these runs as timing samples on a shared laptop. English had 78 versus 82 errors in 1,015 words over 48 readings. These development results do not predict recognition quality in the bank.

Three of the Danish groups were used to compare shorter draft limits with the same low CPU setting. Each choice saw the same 479 reference words in 250.8 seconds. Keep the 12/18 second setting. It used the least total time and made the fewest errors on this subset. The [held-out comparison](evidence/README.md) is separate.

| Earliest dip / hard cut | Minimum dip | Word errors | Pooled real-time factor | Largest queue (s) |
| --- | ---: | ---: | ---: | ---: |
| 12 s / 18 s | 80 ms | 89 | 0.859 | 8.95 |
| 6 s / 12 s | 120 ms | 92 | 0.969 | 11.13 |
| 4 s / 8 s | 120 ms | 103 | 0.987 | 8.62 |

### Automatic acceleration

Speech recognition, language identification, segmentation and speaker tracking stay on CPU. Only WeSpeaker can move to WebGPU. CPU only never starts a GPU worker. On a static installation the browser can still cache the GPU files for a later preference change.

1. Begin in WASM. In Auto and Prefer WebGPU, try the browser’s normal adapter and device selection in a private worker. Reject a missing or fallback adapter. Never request policy changes or browser flags to expose a blocked device.
2. Use a deterministic nine-second signal made of tones and noise. Warm up on 400 frames. Compare paired runs of 160, 300 and 400 frames under concurrent speech work. Each total includes shared CPU segmentation time, its own feature extraction and embedding, worker transfer and CPU readback. Use the median. Initial device setup and warm-up are reported separately. While recording, spread measurements across capture packets. Yield when transcription has over 1.5 seconds pending or speaker input has over 3.5 seconds waiting. Limit device setup and calibration work to twelve seconds. When queued words take priority, exclude time spent waiting between measurements from that budget. Abandon the live check after 24 seconds of wall time even if it is still waiting. An overloaded final measurement also leaves the engine on CPU.
3. Require a minimum normalized output cosine of 0.9995 and evidence of real compute passes, dispatches, queue submissions and completion. A synthetic parity check can catch a broken provider. Accuracy still needs testing against people. Auto requires at least a 10% improvement. Prefer WebGPU accepts a tie. Both reject GPU times at or above 1.8 seconds per paired comparison.
4. For each real embedding verify device work separately from warm-up. Retain one input until the result is validated. On loss, memory error, missing dispatch, invalid result, unsupported operation or timeout, close the GPU worker and use WASM. Replay at most that one unfinished call. Two consecutive calls exceeding 750 ms also end GPU use. Normal embedding timeout is 1.5 seconds. The API never retries the device during the same meeting.
5. The [fault harness](../tests/diarization/fault.ts) instruments only a disposable copy. The loss test destroys its private device at the seventh real GPU call. Timeout suppresses the response. Other tests inject provider errors. A failure during use requires six successful GPU calls, one CPU replay, a surviving manual name, later transcription events, matched sample counts and exactly one finish. Policy and unsupported-operation simulations during initialization should have zero GPU calls and zero replays. A simulated event cannot establish how a hardware driver reset would behave.

Open the processor indicator to inspect the last comparison in Settings. The visible timings are median milliseconds for one local measurement. When exposed by the browser, the vendor and architecture come from the adapter that created the worker’s device. A browser’s inventory alone cannot identify which processor did the work on a laptop with multiple GPUs. CPU fallback can still show which adapter was tested.

### Why there is a separate baseline

The [diarization-js 0.1.0 package](https://registry.npmjs.org/diarization-js/0.1.0) is an alpha reference. Its streaming interface starts with a complete waveform, segments upfront and clusters growing history. Its agglomerative merge procedure repeatedly scans candidate pairs. This is a poor fit for a long-running capture. Its reported 1.73% reflects a comparison with another pipeline on one clip. The benchmark here uses independent annotations instead. There is no Transformers.js dependency.

The [batch comparison](../tests/diarization/baseline.mjs) uses batch size one, single-thread WASM, the same speech segmentation and embedding bytes and the reference package’s compatible PLDA parameters. The reference code and PLDA file have conflicting licence descriptions. Neither goes into the application, the npm packages, the static build or the repository. The online tracker uses its own cosine matching and reconciliation. The product does not depend on resolving the PLDA ambiguity.

## Reading the numbers

The [scorer](../tests/diarization/score.ts) evaluates 10 ms frame centres with a global optimal one-to-one mapping between estimated and reference speakers within each recording. It gives no matching credit to an unresolved label. Overlap counts once per active reference speaker. Exclude 250 ms on either side of every reference boundary for the main result. **Strict** removes the collar. **Single** keeps the collar and excludes reference overlap.

**Diarization error rate (DER)** divides missed speaker time, extra speaker time and wrong-speaker time by reference speaker time. Totals use pooled frame counts. An all-silent clip has no DER denominator. Report false activity on it directly. **First** freezes each newly covered interval on arrival, including any provisional identity suggestion already available. **Final** includes local revisions and Stop. A changed label counts even if the user-facing number is later merged. Stability uses frames with exactly one active label on both passes. Count accuracy compares distinct assigned IDs, without giving the model the true number. A target for a category is a group goal, never a guarantee for each recording.

The accelerated Node runs measure worker computation on prerecorded inputs. A real-time factor (RTF) of 0.5 means half a second of processing for one second of speech. Node process peak RSS is cumulative within one run. The separate direct-browser tests include simultaneous ASR. Import times run from choosing a file to transcript availability. Live first-label time starts at the first scheduled speech or reference onset. We report worker delivery and the first visible speaker control. Pipeline percentiles measure capture-packet arrival to the result covering that packet. They omit the three-second window wait and any internal decoder lookahead. Wall-clock timestamps include audio-clock drift. The transcription timer measures a returned decoder event, which can include a partial. Check the word-level comparison separately.

The additional [delivery statistics](../tests/diarization/delivery.ts) include the wait for the inference window to fill. For speaker labels, time the first result for each 100 ms of speech assigned on the first pass. For words, time each update whose latest word end advances. These are capture-to-worker estimates using model timestamps. Missed speech, unassigned frames, later corrections and work after Stop are excluded. The [method](BENCHMARKS.md#time-the-complete-live-path-in-edge) explains the sampling and omissions.

The Edge figures cover processes belonging to the private test browser using CDP process counters and Windows working set and private bytes. Core equivalents divide CPU seconds by elapsed wall time. They include the test source tab and browser overhead. They exclude the npm launcher, test runner and other programs. A sample can miss a spike or a process that has already exited. A post-Stop diagnostic collection runs outside the timing measurements. The counters and scripts live in the test harness. No performance report is uploaded by Studio.

### How the test accounts for quiet periods

The [packet checker](../tests/diarization/packets.ts) runs only in selected tests with controlled audio. It compares each speaker input sample with its expected source after echo suppression. For word recognition it reconstructs the mono mix and level adjustment. A missing, repeated, changed or reordered packet of speech must fail verification. Tests of GPU failures also require the entire sample count to match, including silence.

While identifying a language, Studio holds up to ten seconds of sound. Digital silence can age out. A sound that the identifier does not classify as speech can also end without transcription. For the bilingual and player failure tests, account for zero samples separately. A nonzero packet that never reaches a word decoder must match an exact input to a language probe that returned no result. In the controlled video test, also check that these intervals have no intersection with the speaker detector’s speech intervals. These comparisons cannot rule out speech missed by both models. Only counts from the tests are shared.

The accelerated speaker test also simulates a clock. A window cannot start until its last sample and the preceding window have both finished. Add the measured processing duration and compare the first provisional result with the first reference onset. Separate early labels, missing live labels and results that arrived only at Stop. This approximation excludes model startup, concurrent word processing and rendering. Use the real browser measurements for end-to-end delay.

The **omit one** range shows how much the pooled rate changes if any one input is removed. Repeated voices, related sessions and small sample sizes limit what the result predicts. The word test holds out one group of eight readings at a time for the same check. These are descriptive ranges.

## Source sets

| Set | Selection and interpretation |
| --- | --- |
| Development | Fifteen recordings from the AMI and VoxConverse development partitions. Only these enter parameter sweeps. |
| First evaluation | Fourteen human-annotated audio inputs. One AMI excerpt appears on two microphone configurations. Preserve the first results when retesting the same material. |
| Confirmation | Later eligible VoxConverse files plus new AMI sessions in test series absent from development. Reserve until the tracker settings are frozen. |
| Series and long recordings | Additional AMI meetings from different series in the public training partition and longer six-speaker VoxConverse material. Keep separate because upstream models can have seen training data. |
| Danish, English and bilingual | Natural conversations with independent close-mic activity estimates from DTU. No human turn annotations. A joined version uses the same conversation pairs across languages. |
| Simulated bilingual panels | Interleave natural two-party dialogues in Danish and English. Four-person tests reuse DTU pairs 1–4. Six-person tests introduce six further pairs. Compare separate PCM and Opus results with identical proxy times. |
| Scheduled stress tests | Readings with controlled gaps, interruptions and overlaps, matched Opus versions, synthetic bilingual switches and digital silence. These have known schedules, not human turn annotations. |
| Shared-tab and endurance tests | Controlled source audio in real browser capture. Endurance uses a repeating scene to measure continuity, throughput and resource growth. The repeats are dependent observations. |

- [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/), Carletta et al. Use [word-based RTTM from BUT Speech@FIT](https://github.com/BUTSpeechFIT/AMI-diarization-setup/tree/2509d8933721023fab4def2618aabd5c28eb82e9). Select the interval from 60 to 240 seconds in the meetings listed by [ami.py](../tests/diarization/ami.py). One array channel and the headset mix of the same session are a distance comparison. The pooled unique result uses just the headset channel.
- [VoxConverse](https://www.robots.ox.ac.uk/~vgg/data/voxconverse/), Chung et al. Use the official audio archives and [authors’ labels](https://github.com/joonson/voxconverse/tree/24bf60be297701cd7e4ef18550c6d390c1b87365). Sort source IDs and take the first eligible 75–300 second files with 2, 4 or 6 speakers and at least 4 seconds per person. The longer test uses 300–1,201 seconds and six speakers. The selection rule in [vox.py](../tests/diarization/vox.py) uses no model scores. Broadcast material differs from conference calls.
- [DTU Task dialog](https://doi.org/10.5281/zenodo.1204951), Sørensen, Fereczkowski & MacDonald. Public CC BY 4.0 data from consenting pairs. For pairs 1–4 use the first replicate of Danish and English in quiet and with noise in the participants’ headphones. Use 90 seconds from 30 seconds in. Mix the two microphone channels at one common gain. The noise condition changes the speaker’s listening environment. The mix excludes the headphone noise track. Separately, Silero VAD runs on each isolated microphone with a 512-sample block, 64 samples of context, 0.5/0.35 thresholds, a 160 ms silence gap and 32 ms padding. A channel can miss speech or include laughter. For the joined test alternate which language begins, insert one second of silence and assume the channel order stays constant for a pair. This is an artificial language transition between two real conversations.
- [FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd), Conneau et al. Controlled mixes alternate Danish and English readers or one reader per supported language. Danish uses separate train and test splits for reader diversity. No fitting uses these files. Repeated pieces and unlabelled pauses within an interval affect the score. Compare PCM with 18 kbit/s Opus voice mode. Microsoft Helle and Zira supply an independent artificial-switch stress test. See [mixes.py](../tests/diarization/mixes.py) for exact placements.

### Simulated bilingual panels

The [DTU recording notes](https://backend.orbit.dtu.dk/ws/files/146510642/readme.pdf) describe a two-channel recording with a microphone per participant. The [panel test](../tests/diarization/panels.py) uses the same common gain and independent activity detection as the two-person tests. It treats each channel as one person within a pair, including across languages. Pairs 1–2 and 3–4 form two groups of four. Pairs 5–7 and 8, 10, 11 form two groups of six. In each group the same people contribute in both listening conditions.

Divide each 90-second sample into thirds. Rotate between pairs with a 250 ms gap and a 10 ms taper at each end. Alternate the opening language and have each pair return speaking the other language. This preserves natural interruptions within each excerpt. The larger group never met together. An artificial boundary can split a word. The accuracy figures depend on close-microphone detection and the assumption of consistent channel order. The 18 kbit/s Opus version uses exactly the same placements as the uncompressed version. Keep them separate when counting examples.

[Full attribution and limitations](../THIRD_PARTY.md) · [Reproduction steps](BENCHMARKS.md)
