# How well does Voxworks hear a meeting?

**Windows evaluation · 30 December 2026 · Voxworks 0.1.0**

Select the spoken language directly. For alternating Danish and English in 0.3.0, use **Dictate → [Language Pair](LANGUAGES.md#language-pair)** and press **F8** between turns. Automatic identification and multilingual switching are opt-in Beta features. Their historical results below describe those modes separately. A difference between manual and automatic scores cannot be attributed to a version upgrade. After stopping, use **Meeting review** to check figures and commitments in context.

The strongest measured improvement came from giving the language detector slightly more speech. The four speech packs, language identifier and WebAssembly engine are unchanged. No model was trained. The baseline uses the ordinary installed npm assets with no personal corrections, company data, agenda, cloud service or dictionary hints.

## Standard live Auto-detect · Beta

We scored 636 distinct public recordings with 16,624 reference words and 2 hours 2 minutes of audio. Each started a new recognition session. We compared the earlier and revised first-language decisions, then measured the resulting word edits. Smaller percentages are better.

![Saydraw comparison of word error with earlier and current live automatic identification](diagrams/accuracy.svg)

| Speech | Recordings | Reference words | Correct language, earlier to current | Earlier word error | Current word error |
| --- | ---: | ---: | ---: | ---: | ---: |
| Danish, [FLEURS](https://huggingface.co/datasets/google/fleurs) | 224 | 4,832 | 202 to 216 | 1,055 · 21.83% | 890 · **18.42%** |
| Danish, [FT Speech](https://ftspeech.github.io/about.html) | 175 | 3,931 | 173 to 173 | 757 · 19.26% | 757 · **19.26%** |
| US English, [FLEURS](https://huggingface.co/datasets/google/fleurs) | 224 | 4,878 | 224 to 224 | 402 · 8.24% | 402 · **8.24%** |
| English, [Earnings-22](https://github.com/revdotcom/speech-datasets/blob/main/earnings22/README.md) | 13 | 2,983 | 10 to 12 | 580 · 19.44% | 543 · **18.20%** |

The 165 fewer Danish edits came from 14 recordings. In the first 128 clips, word error fell from 24.15% to 19.32%. On the next 96, it fell from 18.71% to 17.20%. The average audio needed for a decision rose from 2.86 to 3.73 seconds. For US English it rose from 2.47 to 2.91 seconds with no change in word error. These are audio lengths at the decision point. Model loading, CPU time and first visible text are separate.

On the first seven earnings calls, two initial Norwegian choices changed to English. Word error fell from 18.15% to 15.88%. On the six additional calls it stayed at 21.01%. One English recording still started as Swedish. The average decision took 3.51 seconds of audio, up from 2.52 seconds. Thirteen short excerpts cannot predict the result of a bank meeting.

## Alternating languages

In this mode only, a complete utterance with a closed draft makes the worker check the language again. Two spoken languages at once, an English product name within a Danish sentence or a very short interruption can still be missed. The mode cannot identify individual speakers or translate the conversation.

The browser test joins three licensed fixture clips with pauses. It checks provisional text, a Danish to English to Danish sequence, manual locks, increasing timestamps, persistence and an empty recordings directory by default. Separate tests exercise real Edge tab sharing with a synthetic microphone. No Teams meeting, personal audio or company information was used.

The longer check feeds one continuous stream of alternating Danish and English FLEURS recordings. It uses the original levels and gives the engine no clip boundaries, expected languages or written reference. Inserted silence is additional to the pauses already present. A passage counts as correct only when more than half of recognised words by timestamp use the reference language. Empty output fails. Word error is scored on the whole stream.

| Added silence between passages | Stream length | Danish matched | English matched | Both | Word error |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.4 seconds | 17 min 55 s | 44 / 48 | 48 / 48 | 92 / 96 | 307 / 2,120 · 14.48% |
| 1.2 seconds | 19 min 12 s | 46 / 48 | 48 / 48 | 94 / 96 | 275 / 2,120 · 12.97% |

With the shorter pause, one Danish passage had no words assigned to its time interval. The first Danish passage failed in both runs. For a short opening in a known language, select it manually. On the first 16 passages, both 1.2 and 3.2 seconds of added silence produced 15 correct language choices. These comparisons reuse the same recordings. They do not measure simultaneous speech or imply a universal pause threshold.

## Explicitly selected language in files

| Speech | Earlier file reads | Grouped file reads | Improved / worse clips |
| --- | ---: | ---: | ---: |
| Danish FLEURS | 755 / 4,832 · 15.63% | 746 / 4,832 · 15.44% | 3 / 1 |
| US English FLEURS | 396 / 4,878 · 8.12% | 398 / 4,878 · 8.16% | 0 / 1 |

Grouping reads gives the full-context decoder more audio before it drains. This recovered some missing Danish words but cost two English edits on one file. Broad volume normalisation made the first English test set worse, from 212 to 217 edits. We removed it. A bounded gain remains for near-silent input only. Auto file transcription can search past a silent opening, then starts transcription at the original time zero. These file metrics use manual language selection.

## Banking, IT and business dictionaries

The [six lists](FORMATS.md#built-in-meeting-vocabulary) are optional. The decoder sees a limited shortlist. Exact spelling rules run separately and can be inspected in Correction lens. Test comparisons used explicit file language, current file buffering and all three relevant topics enabled versus all disabled. No personal terms were supplied.

A first trial at the normal context strength made the Danish parliamentary sample worse, from 416 to 426 edits in 2,202 words. General topics now use a lighter strength of 0.5. Pinned names or personal hints take priority over broad topics. We used the first 94 Danish clips in choosing the setting. The next 81 were evaluated separately. We report both.

| Speech with explicit file language | Dictionaries off | Dictionaries on |
| --- | ---: | ---: |
| Danish parliamentary speech, first 94 | 416 / 2,202 · 18.89% | 417 / 2,202 · 18.94% |
| Danish parliamentary speech, next 81 | 309 / 1,729 · 17.87% | 305 / 1,729 · 17.64% |
| Danish parliamentary speech, all 175 | 725 / 3,931 · 18.44% | 722 / 3,931 · 18.37% |
| English company calls, all 13 | 519 / 2,983 · 17.40% | 519 / 2,983 · 17.40% |

In the 127 Danish clips with a topic keyword the difference was 494 to 484 edits (16.90% to 16.56%). In the other 48 Danish clips it was 231 to 238. Five of the 175 clips improved and three got worse. The difference is small and the topic filter favours relevant language. Switch on a dictionary when it suits the conversation.

We also checked the spelling pass alone on all 636 public reference texts. It made exactly two changes, `L C R` to `LCR` and `CapEx` to `CAPEX`. No digits changed. The 348 spelling variants across the six lists are tested for reversibility, stability after one pass and digit preservation. This check covers deterministic spelling only. A decoder, especially one supplied with context, can still mishear names, digits, negations and units. Review the original audio where available.

**Illustrative speech only.** On 12 extra Danish banking and IT sentences spoken by the installed Microsoft Helle voice, the dictionaries changed 18 word edits to 16 out of 121 words. For the English Microsoft Zira voice, 4 edits in 145 words stayed at 4. These synthetic exercises use a different set of 12 sentences per language for development. They are excluded from all human-speech results.

## What was measured

- [FLEURS by Conneau and colleagues](https://arxiv.org/abs/2205.12446) supplies real people reading text. For each language, 48 development recordings were separate from the first 128 and next 96 unique test sentence IDs. IDs already used for smoke tests were excluded. The short **Soundcheck** uses two levelled development recordings of sentence 1517 and is excluded from reported results. One run heard “Research and AI” where the reference says “Research in AI”. [Recording credits](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) and the [licence](https://creativecommons.org/licenses/by/4.0/) accompany the app.
- [FT Speech](https://ftspeech.github.io/about.html) contains real Danish parliamentary proceedings. From [the Alexandra Institute copy](https://huggingface.co/datasets/alexandrainst/ftspeech) we took 175 clips with 27 speaker IDs. Twelve of 24 balanced test shards were sampled, with fixed offsets for each set. Each shard contributed up to 12 first financial, technology, business or risk keyword matches and four other clips of 8 to 60 words. There were 127 keyword matches. The text is parliamentary speech, with topic selection and repeated speakers. No parliamentary audio or transcript is redistributed. Follow [Folketinget’s usage terms](https://www.ft.dk/da/aktuelt/tv-fra-folketinget/deling-og-rettigheder).
- [Rev’s Earnings-22](https://arxiv.org/abs/2203.15591) includes English calls from international companies. Three development calls were separate from the 13 evaluation calls, which include banks. We took roughly 90 seconds from about 90 seconds into each recording using forced alignment. The nearest timed boundaries retain unaligned words between them. Sparse alignment below 85% coverage was skipped before decoding. A ticker location does not establish a speaker's accent. [Source files and attribution](https://github.com/revdotcom/speech-datasets/tree/c05ab6fd8b4b627d123c922a22a39e993dd37635/earnings22) stay separate from the product.
- The vocabulary is curated for recognition and spelling. Reference terminology comes from [Finanstilsynet](https://www.finanstilsynet.dk/finansielle-temaer/hvidvask/spoergsmaal-og-svar-om-hvidvask), [Danmarks Nationalbank](https://www.nationalbanken.dk/da/viden-og-nyheder/publikationer-og-taler/rapport/2026/overvaagning-af-den-finansielle-infrastruktur-2025), the [European Banking Authority](https://www.eba.europa.eu/sites/default/files/documents/10180/1089322/92da0adb-3e16-480f-8720-94f744ea7a44/EBA-GL-2015-10%20GL%20on%20methods%20for%20calculating%20contributions%20to%20DGS_EN.pdf), [DORA in Danish](https://eur-lex.europa.eu/eli/reg/2022/2554/oj?locale=da) and [English](https://eur-lex.europa.eu/eli/reg/2022/2554/oj?locale=en), and [Microsoft's architecture guidance](https://learn.microsoft.com/azure/architecture/reference-architectures/containers/aks/baseline-aks). No bank endorsement or compliance assessment is implied.

### Scoring and interpretation

These tests used the single-threaded WebAssembly engine from [the pinned tinyasr revision](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) on the [Windows test computer](VERIFICATION.md). Live input uses 40 ms frames, quiet-signal gain and the same recognizer as Dictate. The earlier policy accepted a first score of at least 0.25 or two matching guesses. The revised policy waits for stronger evidence as described in [Architecture](ARCHITECTURE.md). Where both chose the same language, we scored the identical decode on both sides to isolate the policy change. Results do not measure display latency.

Word error rate is the total word insertions, deletions and substitutions divided by total reference words. We normalise Unicode to NFC, lowercase by locale and compare sequences of letters, marks and digits. Case and punctuation do not count. An apostrophe separates tokens. Spelled numbers and digits are distinct. A correct abbreviation can score differently from separate spoken letters. The system can produce insertions, so subtracting this rate from 100 does not measure comprehension or safe decisions.

These are selected excerpts. Some development choices used the first test results. Confirmations use separate clip IDs and hashes within a corpus. Speakers and related subject matter may recur. We cannot exclude overlap with upstream training. The word error rates are local comparisons, not published benchmark scores, predictions of performance on a specific Teams call or a statement of how often financial values will be right.

## Reproduce the comparisons

Normal installation and execution never run these scripts. On an approved research machine, use the built source checkout with its npm dependencies. Only the optional collectors need external dataset access. We used Python 3.13, pyarrow 21 for FT Speech, FFmpeg for the English MP3 excerpts and the local Microsoft voices for the separate synthetic checks. Collection can transfer substantial archives. Check source terms first. Inputs go under `.scratch/accuracy`. Reports under `artifacts/accuracy` contain IDs, hashes, edit counts and language choices. Timing depends on CPU load.

```powershell
python tests/accuracy/fetch_fleurs.py
python tests/accuracy/fetch_danish.py ft-test
python tests/accuracy/fetch_danish.py ft-confirm
python tests/accuracy/fetch_calls.py
powershell.exe -NoProfile -NonInteractive -File tests/accuracy/voices.ps1

foreach ($lang in 'da-DK','en-US') {
  foreach ($split in 'test','confirm') {
    npm run test:accuracy -- $lang $split live
    npm run test:accuracy -- $lang $split file
  }
  npm run test:accuracy -- $lang voices-test topics
}
foreach ($split in 'ft-test','ft-confirm') {
  npm run test:accuracy -- da-DK $split live
  npm run test:accuracy -- da-DK $split topics
}
foreach ($split in 'calls-test','calls-confirm') {
  npm run test:accuracy -- en-US $split live
  npm run test:accuracy -- en-US $split topics
}
node --import tsx tests/accuracy/spellings.ts
node --import tsx tests/accuracy/handover.ts 1.2 48
node --import tsx tests/accuracy/handover.ts 0.4 48
npm run test:accuracy:report
```

To regenerate the separately credited Soundcheck clip from the development files, use `node --import tsx tests/accuracy/build_sample.ts`. The release packer checks its digest. The standard [release tests](RELEASE.md) require neither the external research data nor a Python installation.

On a Windows computer with the two named voices, after generating the voice files above and packing the release, `npm run test:demo -- --voices` also feeds the two **Read aloud** prompts into a virtual Edge microphone. It compares the displayed word count and errors with the resulting text. The prompts come from the development set. This checks the microphone path and scoring, and cannot establish how well a real colleague will be understood.
