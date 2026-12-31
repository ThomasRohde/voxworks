# Third-party notices

Voxworks Studio's original code is licensed under the [Apache License 2.0](LICENSE). Each component below retains its own terms. The production build includes `notices/NOTICE.txt` with the full redistributed runtime licence texts, accessible through the application. Each speech package carries the applicable licence and a short provenance notice. Keep those files with every distribution.

## Speech recognition and identification

- [tinyasr v10 by dkaraush](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) at revision `c2e03f26442ab2e4b9e14c3919a85eede2f86d84`. [Apache License 2.0](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/LICENSE). Unmodified single-threaded and threaded WebAssembly, tinyLID, tinypar and four compressed recognition packs. The [asset inventory](shared/assets.json) records exact filenames, paths and SHA-256 digests in source. Pages uses binary filenames with identical bytes.
- The TypeScript binding, the multithreaded worker arrangement and helper functions in `shared/asr.ts`, `src/speech/runtime.ts` and `src/speech/helper.ts` were adapted from the [upstream browser example](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/index.html). Changes include explicit job ownership, typed events, work sharing and teardown, local package resolution, separate microphone and file handling, and bounded language selection.
- Upstream credits [ESPnet YODAS v3](https://huggingface.co/datasets/espnet/yodas3) as a principal source of speech training data, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The original training recordings are outside these runtime packages.
- [Silero VAD](https://github.com/snakers4/silero-vad), copyright 2020–present Silero Team, MIT. The compressed model is the unmodified copy distributed in the pinned tinyasr revision. See `silero.txt` in the engine package.

## Components embedded by the build

| Component and version | Licence and attribution |
| --- | --- |
| [React and React DOM](https://github.com/facebook/react) 19.3.1, scheduler 0.28.0 | MIT, Meta Platforms, Inc. and affiliates |
| [Zod](https://github.com/colinhacks/zod) 4.6.7 | MIT, Colin McDonnell |
| [jsdiff](https://github.com/kpdecker/jsdiff) 10.0.1 | BSD-3-Clause, Kevin Decker and contributors |
| [Lucide React](https://lucide.dev/) 1.97.0 | ISC, Lucide Icons and Contributors. Feather-derived icons under MIT, Cole Bemis |
| [IBM Plex Sans and IBM Plex Mono](https://github.com/IBM/plex) via Fontsource 6.0.1 | SIL OFL 1.1, copyright 2017 IBM Corp., reserved font name Plex |
| [Source Serif 4](https://github.com/adobe-fonts/source-serif) via Fontsource 6.0.2 | SIL OFL 1.1, copyright 2014 The Source Serif 4 Project Authors |

The UI fonts are served locally. The editable documentation diagrams were rendered with [Saydraw](https://github.com/ThomasRohde/saydraw) 1.3.3, a development tool. Embedded documentation fonts keep their [SIL OFL and attribution](docs/diagrams/LICENSE-OFL.txt).

## Verification and optional components

- Speech tests use converted excerpts from Google FLEURS and the Norwegian Parliamentary Speech Corpus. The [test attribution and modification notes](tests/speech/README.md) and [per-clip source identifiers](tests/speech/references.json) accompany the source fixtures. The npm and static runtime builds exclude this corpus.
- Soundcheck includes two separate development recordings from [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) by [Conneau et al.](https://arxiv.org/abs/2205.12446) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The recordings of FLoRes-101 sentence 1517 are levelled, joined with silence and converted to mono PCM16. See [the Soundcheck attribution](public/notices/soundcheck.txt) for exact IDs. These recordings remain under CC BY 4.0. No endorsement is implied.
- The maintainer benchmark also evaluates [Rev Earnings-22](https://github.com/revdotcom/speech-datasets/tree/c05ab6fd8b4b627d123c922a22a39e993dd37635/earnings22) (CC BY-SA 4.0) and [FT Speech](https://ftspeech.github.io/) by Kirkedal, Stepanović and Plank via [the Alexandra Institute](https://huggingface.co/datasets/alexandrainst/ftspeech). Those recordings and their reference transcripts are excluded from the releases. See the [method and sources](docs/ACCURACY.md).
- The optional [Microsoft Copilot SDK](https://github.com/microsoft/copilot-sdk) and native runtime are obtained separately by the operator. They are outside the seven core packages and the Pages deployment. Their own applicable terms and service agreement govern use.
- The exact build and test toolchain, including Vite, TypeScript, esbuild, Playwright and axe, is recorded in `package-lock.json`. These tools run during development and verification.

The external links here document provenance. The running speech engine never requests them.
