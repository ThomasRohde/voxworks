# Comparing 0.3.0 with 0.2.0

A measurement guide for maintainers. To try the app without setting up a study, use the [two-minute demonstration](REVIEWING.md). The application never executes the acquisition or scoring scripts.

## Keep the comparison honest

The [protocol](../tests/accuracy/protocol.json) fixes the primary measurement, minimum sample counts, scoring rules and tolerances. The primary comparison uses **automatic live recognition on CPU with no vocabulary assistance**. Average the six language WERs, giving each language one vote. Compare 0.3.0 Balanced with the sealed 0.2.0 release candidate. Always show pooled WER too.

The 0.3.0 interface now defaults to a specified language and requires explicit opt-in for automatic identification. Keep the original primary endpoint to avoid choosing a more favorable comparison after seeing results. Show matched manual-live and file WER alongside it. The [manual pair test](VERIFICATION.md#language-pair-in-a-shared-tab) measures the timing and continuity of user-controlled switches on separate inputs. It cannot establish a change in general WER.

- We aim for a 10% relative reduction in the six-language mean. An observed regression above 0.5 percentage point in any one language counts as a material miss. Report uncertainty even if a target is reached. A point estimate alone is insufficient to establish an improvement.
- For each language, seek at least 100 different recordings and 2,000 reference words. FLEURS has several readers for some prompts. Keep one eligible recording per prompt. Exclude prior evaluation, smoke, example and speaker-test material. The same translated development prompt cannot enter validation in another language.
- Split selection follows archive order. Never pick recordings based on the transcript produced by either version. The formal test is distinct from the optional reserve. If the test is short, report the gap. A supplementary result cannot repair a short primary sample by pooling the two.
- The six primary references cover Danish, Swedish, Norwegian Bokmål, Lithuanian, Finnish and US English. A changed English locale preference on the same recordings is an implementation check. It cannot establish UK accent coverage. Nynorsk is scored separately on original Nynorsk references. Never relabel a Bokmål recording as Nynorsk or substitute a translated target.
- Keep the recognition code, harness, archive integrity values, selected language, preference, local audio, order, processing mode and scoring fixed for each pair. A change to a selected policy requires new confirmation material if the first test results informed the change.
- Public recordings can also occur in upstream model training. The study can control local tuning exposure. It cannot prove the training history of a third-party model.

## Rehearse in two separate homes

Set `$previous` to the verified frozen 0.2.0 directory. From a candidate checkout with a sealed comparison, point `$next` at the frozen 0.3.0 directory. Both launchers use the exact local archives. Leave this command running in each of two terminals and use one browser window per origin.

```powershell
node "$previous/scripts/snapshot.mjs" --verify
node "$previous/scripts/snapshot.mjs" --demo
```

```powershell
node "$next/scripts/snapshot.mjs" --verify
node "$next/scripts/snapshot.mjs" --demo
```

Use the URLs printed in those terminals. The default rehearsal ports are 47382 and 47383. Keep the candidate homes separate. For a comparison use an approved, non-sensitive test file with the same language lock and settings. Studio never needs this study's data to run.

## Provision once on the maintainer machine

Use the approved npm registry to prepare the development checkout and the speaker fixtures described in [the speaker measurement guide](BENCHMARKS.md). Provisioning is separate from application installation. `$fixtures` below is the absolute directory containing the earlier private `accuracy` and `speakers` fixture trees. The earlier checkout also provides its retained 0.1.0 report hashes. All newly written study files belong to this checkout. Never put personal recordings in those directories.

```powershell
$env:VOX_BENCH_FIXTURES = Join-Path $fixtures 'speakers'
$env:VOX_BENCH_EARLIER = Join-Path $fixtures 'accuracy'
python tests/accuracy/provision.py --acquire --earlier $env:VOX_BENCH_EARLIER
```

[Google FLEURS](https://huggingface.co/datasets/google/fleurs) supplies human read speech and transcripts under CC BY 4.0. The Python script checks just the allowed files in each tar stream. The revision is pinned in the protocol. Retain the original metadata and fingerprints in the private study directory. Check actual sample counts before freezing. For a separate confirmation set, run the same provisioner with `--group reserve` before the freeze.

Additional studies use separate manifests and require their own rights review before acquisition.

| Source | Preparation from this checkout | Scope |
| --- | --- | --- |
| [Norwegian Parliamentary Speech Corpus](https://huggingface.co/datasets/NbAiLab/NPSC) | `python tests/accuracy/npsc.py --acquire` with FFmpeg on the maintainer path | CC0. Keep original `sentence_text` and matching `sentence_language_code`. Reject overlaps with the existing smoke recording, repeated excerpts and machine translations. |
| [OpenSLR 83](https://www.openslr.org/83/) | `python tests/accuracy/british.py --metadata` followed by `python tests/accuracy/british.py --acquire` | Google Inc., CC BY-SA 4.0. UK regional English. Preserve the source licence and credits. Use the matched `en-GB` preference. File name groups are a clustering proxy. |
| [AMI](https://groups.inf.ed.ac.uk/ami/corpus/) | `python tests/accuracy/ami_words.py --acquire --speakers $env:VOX_BENCH_FIXTURES` | Carletta and colleagues, CC BY 4.0. Pair manual words with the same Mix-Headset signal and turn references as the speaker tests. |
| [FTSpeech](https://ftspeech.github.io/LICENSE.html) | `python tests/accuracy/fetch_danish.py ft-test` and then `ft-confirm` | Reproduce the two existing Danish parliamentary selections locally under the applicable Folketing terms. Check the historical manifest hashes. No redistribution of audio. |
| [Earnings-22](https://github.com/revdotcom/speech-datasets/tree/main/earnings22) | `python tests/accuracy/fetch_calls.py calls-test calls-confirm` | Rev and contributors, CC BY-SA 4.0. Use the existing 90–180 second excerpts and paired transcripts separately from read speech. |

Never accept gated terms or send a recording to a service. Do not fetch a change to the source during a run. Keep audio, transcripts, participant identifiers, traces and private outputs out of packages, Pages and published documentation.

## Freeze and score offline

After provisioning, disconnect the study from external networks. The commands in the rest of this guide use only local files, installed development tools, loopback and the browser. The freeze verifies previously used sources, prompt IDs, normalized text, the original reference field, WAVE hashes and decoded mono samples. It writes a new lock file exclusively. Do not overwrite an existing lock.

```powershell
node --import tsx tests/accuracy/freeze.ts $env:VOX_BENCH_EARLIER
```

For each additional provisioned corpus, run `node --import tsx tests/accuracy/freeze-extra.ts` with one of `npsc`, `british`, `parliament` or `earnings`. AMI word preparation creates its own manifest. Check its recording and annotation hashes before comparing versions.

### Development and validation

An additional development-only Nordic check uses `python tests/accuracy/provision-nordic.py --speakers $env:VOX_BENCH_FIXTURES --acquire` in the maintainer provisioning step **after** the main freeze. Its manifest excludes all held-out prompt IDs and earlier evaluation audio. Within this development group the two languages share some translated prompts. The measurement reads the audio and language labels only. The runner-up in [the pinned tinyLID model](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/include/tinylid.h) is a language score. It cannot provide a probability that a recognized word is correct.

The following example characterizes development material. Repeat with `validation` only after fixing the decisions to test. Pilot readers reject the evaluation and reserve splits. Run the same command with new output tags for a new experiment. Keep failed runs.

```powershell
node --import tsx tests/accuracy/ranking.ts development
node --import tsx tests/accuracy/rank-report.ts development
node --import tsx tests/accuracy/northern.ts
node --import tsx tests/accuracy/selection-report.ts
npm run test:quality:probes -- development
npm run test:quality:policies -- development
npm run test:quality:reread -- development
npm run test:quality:decoder -- development
npm run test:quality:terms -- pilot development
npm run test:quality:terms -- familiar smoke
```

The language study compares early, repeated, strong, prefix plus recent, and delayed acoustic readings. A correct later language choice does not establish that the earlier words were recovered. The reread experiment compares the live output, an independent file reading, silence around the boundary, a small speed change and lower gain. It estimates language-specific ranges for word coverage, character rate, common-word share and repetitions on development speech. It then applies those ranges unchanged to validation. Each clip can nominate at most two decoder languages from the audio. Its oracle ceiling uses references and is expressly excluded from the product. Review uncertainty is not a calibrated probability.

The following checks use `old` for the comparator and `new` for the candidate. The two editions must read exactly the same transformed bytes. Repeat the loop with new tags and matching arguments for further conditions.

```powershell
foreach ($condition in 'treatment','controls','switch','continuous') {
  npm run test:quality:stress -- --root $previous --tag old --test $condition --split validation --count 2
  npm run test:quality:stress -- --root . --tag new --test $condition --split validation --count 2
  npm run test:quality:conditions -- old new validation $condition
}
```

Treat silence, generated chords, transients, digital noise, modified gain, a telephone-band proxy, repeated readers, artificial switches and spliced recordings as controls. They do not add independent utterances. Check language recovery and omitted speech separately. An interval with no word timestamp can consist entirely of silence.

If AMI words are provisioned, run `npm run test:quality:insertions -- --baseline $previous --tag short --stage validation`. The experiment inserts a manually timed English word into an internal low-energy interval in a Danish utterance. It preserves the original samples and compares the same prepared signal in both versions. Check isolated recognition, exact matches near the insertion, duplicates, residual Danish edits and unwanted language switches. The edit has no trusted position in the written Danish sentence. Report the counts separately and avoid assigning mixed-sentence WER.

The decoder trial tests [tinyasr’s C interface](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/include/tinyasr.h) against the already installed v10 WASM. The search width applies to full-context passes. Initial partials use greedy decoding. The pilot measures widths 1, 4 and 8 with a manual language lock for each live stream and file. A fourth live trial changes the low-CPU flag at width 4. Each observation decodes afresh. A cyclic order spreads model startup cost across variants. Width 4 remains the control. Preserve the same script and inputs for validation and count every empty result. Only the research adapter supplies these parameters. A change to shipping defaults requires fresh validation and a new packed candidate.

#### Monitor sustained language changes

`npm run test:quality:handovers -- development trial` compares the same Balanced job with and without a pilot check of recent speech. Each handover requires two separate 2.8 s windows that agree on the other language, each with at least 700 ms of active signal. Keep one model probability at or above 0.82 and the other at or above 0.50. An explicit language lock disables this check. A later handover can offer a trailing alternative for review. It cannot change earlier text automatically.

Use eight Danish and eight English development clips with repeated clean, noisy and quiet variations. Monolingual controls measure false changes. Repeat once on validation with the locked policy. Before enabling this policy, require lower pooled normalized WER and at least five percentage points more time on the expected decoder over the alternating conditions. Neither steady-language control may gain a false switch or regress by more than 0.5 points of WER. Require faster-than-real-time CPU and verify real capture separately. Keep every failure visible. The 0.2.0 browser panel that motivated this diagnostic is a known challenge case. Never treat it as untouched confirmation.

### Final comparison

Freeze both builds first. After packing the final 0.3.0 candidate, record all measurement inputs once with `node scripts/snapshot.mjs --record --study` in its isolated workspace. Keep source, tests, builds and archives unchanged throughout measurement. The [preservation procedure](RELEASE.md#preserve-the-exact-build-locally) covers successful and blocked outcomes. Run from the 0.3.0 source checkout. Adapt the tags only for a new preserved run. Each fresh observation decodes its own audio. The optional prefix-reuse switch is limited to exploratory ablation and cannot qualify for a primary result. Use `--resume` after an interrupted run only if all earlier lines are complete and the checksums, machine and settings still match.

```powershell
npm run test:quality:run -- --root $previous --tag v020 --split evaluation
npm run test:quality:run -- --root . --tag v030 --split evaluation --presets balanced,live,precision
npm run test:quality:compare -- v020 v030 evaluation
$report = 'artifacts/paired/reports/v020-vs-v030-evaluation.json'
npm run test:quality:chart -- $report
npm run test:quality:chart-ui
npm run test:quality:diagram -- $report
npm run study:diagrams
npm run test:diagrams -- --study
node scripts/snapshot.mjs --check-inputs --study
```

Run matched locale subsets with `--locales` if needed. The six-language report requires a complete collection from each arm. Use the same ordered modes in each subset. Testing the English preference on US speech uses `--preference en-GB --locales en-US` and distinct tags, with `en-US` as the fourth comparison argument. That answers a settings question only. For British recordings use `--corpus british --preference en-GB --split evaluation` with `all british` after the comparison split. A Norwegian study uses `--corpus npsc --split evaluation` with `all npsc` as the fourth and fifth arguments. For parliamentary and earnings recordings substitute the corpus ID and use `test` or `confirm` as the split.

For a matched speaker-attributed study run `npm run test:quality:meetings -- --root $previous --tag old-ami --speakers $env:VOX_BENCH_FIXTURES` and the same command with `--root . --tag new-ami`. Separate ordinary WER, errors after aligning speaker streams, unassigned words and overlap-inclusive diarization error. They answer different questions.

## Read the evidence

- The offline word harness runs the corresponding release's live turn controller and job with tinyasr's single-thread WASM. A local transport replaces worker messaging and throws on an unrecognised network request. This isolates word selection. Browser capture, UI latency, concurrency, storage, multi-thread execution and sustained memory are measured separately.
- Count substitutions, deletions and insertions against all reference words, including failed and empty output. Strict scoring retains case and punctuation. Normalized scoring folds case and spacing but retains diacritics, internal apostrophes, decimal notation, signs and currency marks. CER is computed separately. Inspect numbers, critical terms and negations alongside the headline rate.
- Bootstrap paired recordings within each language. Where a corpus supplies speaker IDs, resample speakers instead. The 95% intervals cover resampling variability under those units. FLEURS TSV files lack speaker IDs. Repeated readers and common prompts across languages can reduce independence. Intervals do not predict the accuracy of a future Teams call.
- A change in the final column can reflect different language choice or a selected reread. Compare the raw layer and the Live arm. Confirmed edits and vocabulary-assisted results must remain separate from unassisted recognition.
- Report actual backends. Selecting WebGPU leaves word decoding on CPU. Keep results from real devices, forced failures, simulated meetings and actual platforms separate. An external playback failure cannot validate a live conversation.

### Confirm on independent material

The first evaluation exposed a language-selection problem. Keep the 687-clip result as a repeat when evaluating changes motivated by that observation. The [replication rules](../tests/accuracy/confirmation.json) reserve 150 other recordings per language. Use the same candidate, comparator, runtime, preference, scoring, hardware and mode. Retain all the original effects, including adverse changes and inconclusive differences.

```powershell
npm run test:quality:run -- --root $previous --tag fresh020 --split reserve --modes auto
npm run test:quality:run -- --root . --tag fresh030 --split reserve --modes auto --presets balanced
npm run test:quality:compare -- fresh020 fresh030 reserve
npm run test:quality:replicate -- $previous v fresh
npm run test:quality:diagram -- $report artifacts/paired/reports/v-fresh-replication.json
npm run study:diagrams
npm run test:diagrams -- --study
```

The audit checks every raw input hash, the matched reference word counts, runtime and script integrity, and recomputes estimates from the paired observations. It verifies separation of the second sample by prompt identifier, waveform and reference digest. The main and reserve results stay separate. A second analysis samples each prompt ID as a whole across languages, so several readings of translated prompts can move together. Report its interval alongside the original recording-based interval. Neither analysis can tell whether a reader appeared more than once. Where the initial launch files are available, use `npm run test:quality:effects -- opening v` to quantify repeat variability, automatic language choice and the difference between Live and Balanced on the same recordings.

### Measuring review burden

The complete candidate adds two optional groups. Sound collects potential omissions, audio problems, alternative readings, language changes and speaker uncertainty. Meaning collects figures, amounts, units, dates, negations and possible commitments. For each group, count the union of word positions, edit positions and covered audio intervals. Record the number of located passages with at least one normalized error. Never add the groups together because they can overlap. Their denominators include all scorable utterances. Omit these subgroup statistics for the initial pilot, which did not collect them. The original, full review measure and WER use the same alignments as before. These checks do not measure reviewer time, verify a commitment or classify an error as a known risk.

## Verify the package pair

Use the release checks and disposable registry in [BENCHMARKS.md](BENCHMARKS.md). Also run the study-specific upgrade, cold Pages update and review UI checks. Keep the two 90-minute runs sequential and free of competing inference, builds, downloads and browser tests.

```powershell
npm run test:quality:upgrade
npm run test:quality:cache -- $previous
$env:MODE='cpu'
npm run test:quality:studio
npm run test:quality:studio -- --pages
$env:RUN_ID='take-check'
npm run test:quality:take
npm run test:quality:take -- --pages
```

When repeating all original speaker suites, run their full report and qualification, then `npm run test:quality:qualify -- $previous $report qualification`. A separate targeted regression record requires at least both browser editions of the live, bilingual, faults, speech and soak suites. Use matching suite names in both `test:speakers:report` and `test:speakers:qualify`, then `npm run test:quality:qualify -- $previous $report`. The latter checks all nine word comparisons, both builds, the previous snapshot, the underlying per-language results, the offline chart and all required package checks. It creates a separate evidence folder. A verified report may contain missed goals. It never publishes or approves a release.

The take check uses one specifically named local source tab, a disabled GPU and the six included language samples. It starts with automatic detection, overrides it for the next words, changes language during pause, repeats a speaker and returns to automatic detection. It checks end-to-end packet accounting, recording boundaries, microphone exclusion, saved timing, speaker consistency, reload and absence of external requests. The repeated clip and any notes about recognition here are diagnostics. They are excluded from both matched samples.

### Exercise a real shared tab in all six languages

Use the following from the 0.3.0 source directory after the main matched comparison. Each command provisions a disposable home and browser profile. A new run needs a fresh `RUN_ID`. Leave `--confirm` off during development to use validation clips. Keep the four runs sequential.

```powershell
$env:MODE='cpu'
$env:RUN_ID='check-six'
npm run test:quality:tabs -- --previous $previous --confirm
npm run test:quality:tabs -- --confirm
npm run test:quality:tabs -- --confirm --pages
npm run test:quality:tabs -- --previous $previous --confirm --pages
npm run test:quality:tabs-report -- $env:RUN_ID $env:MODE
node tests/accuracy/deployment.mjs $previous take-check $env:RUN_ID $env:MODE
```

The deployment report checks both builds against the archived inputs, binds all four source reports to the paired scores, checks the microphone-off language changes in the single take, and reports capture drift and any expired samples separately from digital silence. Its latency percentiles describe six sessions per group. Recording a failure leaves the report in place and returns an unsuccessful exit status.

The controlled source plays the first two frozen clips for each language with a 600 ms gap. The picker is restricted to that uniquely titled local tab and the harness refuses access to the microphone. Each session has a fresh document, speaker labels, and either automatic recognition or a manual language lock. The static server shuts down before the first recording. The npx runs close their disposable registry after installation. Each arm logs source digests, packet counts, first words, first visible label, shutdown, timing, language choice and error counts before and after text processing. No transcript or voice data enters the report.

Read `artifacts/paired/tabs/check-six-cpu-report.json` alongside the primary results. Browser playback adds resampling and timing variations. These recordings are repetitions of a small subset and count only as deployment checks. They do not increase the number of independent speakers or recordings. Teams calls and YouTube playback need their own checks.
