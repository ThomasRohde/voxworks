# Languages and speech packages

Voxworks ships six spoken languages and eight preferences. The [registry](../shared/languages.ts) maps each preference to a verified tinyasr v10 code. The [binary inventory](../shared/assets.json) pins byte counts, SHA-256 digests, upstream paths, npm package versions and the static URLs. Each pack is loaded once per job.

| Preference | tinyasr decoder code | Pack ID | Compressed bytes per shared file |
| --- | --- | --- | ---: |
| Dansk · da-DK | da | nl-sv-no-da-is-af | 38,278,216 |
| Svenska · sv-SE | sv | nl-sv-no-da-is-af | shared |
| Norsk · nb-NO | no-Bokmål | nl-sv-no-da-is-af | shared |
| Norsk · nn-NO | no-Nynorsk | nl-sv-no-da-is-af | shared |
| Lietuvių · lt-LT | lt | lt-lv | 36,807,639 |
| Suomi · fi-FI | fi | hu-fi-et | 37,774,766 |
| English · en-GB, en-US | en | en-ru-uk | 33,400,935 |

The recorder shows the recognition language for the current speaker. The language under the document title controls written preferences. Each profile saves its own recognition choice. With a new profile, select one of the six languages or keep the suggested language. A previous explicit choice such as Finnish is preserved. On upgrade, older profiles with the former automatic default start in their document language. Select **Auto-detect · Beta** to opt back in.

## Language Pair

1. In **Dictate**, choose **Language Pair · DA ↔ EN** on the recorder, or turn on **Language Pair** in **Meeting setup** and save. Choose **DA** or **EN** before recording. For an English preference, select English (UK) or English (US) on the regular recorder first.
2. Start the microphone, a shared tab, system audio or a combined capture as usual. On Pages, prepare both packs on the same origin before going offline. The npm edition includes both.
3. At a handover, press **F8** once or click **DA** or **EN**. Switch after the previous word finishes and before the next one starts. The selected side changes immediately. **Next words** means the old turn is still settling. You can speak while it finishes. You can also switch while paused. A switch in the middle of a word can split it.
4. Keep Studio in front. **F8** works during recording or pause, outside the editor, search, selectors and dialogs. On some keyboards use **Fn+F8**. A key sent to Teams, a video player or another tab cannot reach Studio. Click the switch in Studio if the browser or keyboard reserves that key. Holding the key down does not repeatedly change languages.
5. The recording clock and speaker tracker continue across a handover. The profile remembers the pair and last side. After Stop use **×** to return to the saved single language. Choosing another recognition language in profile settings also leaves the pair. A one-off change in the regular live picker applies to that take.

![Manual switches route new samples to a prepared recognizer while the original clock and speaker tracker continue](diagrams/language-pair.svg)

## Optional automatic modes

Both start off in 0.3.0. **Auto-detect · Beta** chooses an opening language for a recording or import. **Meeting setup → Danish + English · Auto-switch · Beta** can listen again after completed turns. In that mode **DA** and **EN** lock one side until you select **Auto · Beta**. Choosing the manual pair turns off detection. Soundcheck is a separate, explicitly started demonstration of automatic switching. No voice is identified by its language.

Give automatic modes a few seconds of clear speech. Similar languages, short replies and names are difficult. An English phrase inside a Danish sentence may be missed. Neither mode can separate simultaneous speech. See the [limits measured on public speech](ACCURACY.md) and [manual switch test](VERIFICATION.md#language-pair-in-a-shared-tab).

The identifier cannot infer a preferred Norwegian orthography or English spelling convention. Choose a matching document language to preserve Nynorsk or US English in automatic mode, or select the recognizer explicitly. The English choices use the same decoder. Check names and regional spellings in the transcript.

Interface, recognition, document language and translation target are independent. Changing a profile sets the defaults for new work. Translation requires the [optional provider](COPILOT.md). For English technical vocabulary in another language, add preferred spellings in **Lexicon**. The optional local hint can bias recognition towards a term. Code-switching accuracy varies. No simultaneous multilingual or speaker separation claim is made.

## Install an additional language in the npm edition

Administrators can provision an independent data package in a persistent prefix. Built-in packages need none of these steps. Obtain the exact package name, version and integrity from an approved supplier. Stop the local server. The following example uses a **test-only** package name. It is not on npm.

```powershell
$root = if ($env:VOXWORKS_HOME) { $env:VOXWORKS_HOME } else { Join-Path $HOME '.voxworks' }
$prefix = Join-Path $root 'models'
$spec = 'voxworks-model-testdutch@1.2.3'
npm install --prefix $prefix --ignore-scripts --save-exact $spec
npx --offline voxworks models register $spec
npx --offline voxworks models list
npx --offline voxworks
```

Use these commands from a provisioned installation of Voxworks. npm obtains the add-on through its configured registry. Registration reads package data in place, requires a regular file, verifies its digest and actually loads the recognizer to confirm each code. It never imports package JavaScript. Only the validated metadata goes into `models/registered.json`. Keep this file and the npm prefix together across app upgrades. A self-declared hash cannot establish the supplier's identity. Review the npm tarball and its trusted integrity first.

The new languages appear in manual selection after restarting. Automatic identification remains limited to the tested built-ins. An add-on locale defaults to English for untranslated labels. Reinstall and register a compatible replacement at its new exact version to upgrade it. It must preserve the pack ID, locales and decoder codes. Use `models remove` to disable a pack while preserving its locale mappings. Removing the registration while saved data still references its locales can prevent the home from opening. To transfer data, provision compatible locales on the receiving side first.

## Author a data package

Use a name beginning with `voxworks-model-`, an exact numeric three-part version, no executable entry points, scripts or dependencies, the model's redistribution licence and attribution, and a single gzip file named `<pack>.tzf.gz`. Place it directly in the package root. The following is the metadata shape used in the offline test. The test repackages the existing Nordic weights to exercise registration of a previously hidden code. For a real release use the correct filename, digest, size, rights and language fixtures for the new model.

```json
{
  "name": "voxworks-model-testdutch",
  "version": "1.2.3",
  "license": "Apache-2.0",
  "files": ["nl.tzf.gz", "LICENSE", "NOTICE.txt"],
  "voxworksSpeech": {
    "abi": 10,
    "pack": "nl",
    "size": 38278216,
    "sha256": "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234",
    "languages": [{ "locale": "nl-NL", "name": "Nederlands", "code": "nl" }]
  }
}
```

Use lowercase alphabetic pack components separated by hyphens, unique BCP 47 language-region pairs of the form `xx-YY` or `xxx-YY`, and decoder codes as returned by the engine. Each package can declare up to 32 locales and 100 MiB of compressed data. [The validator](../cli/extensions.ts) rejects duplicate pack IDs and locale collisions. See [the executable example](../tests/offline.ts) for the install, probe, corrupt and repair cycle.

## Extend the built-in portfolio and Pages

1. Confirm upstream terms, engine ABI, model codes and compressed byte digests. If a pinned pack already contains the desired code, reuse that pack. Otherwise create a data-only npm package under `packages/`, add a regular exact dependency and update the lockfile. Only maintainers may acquire upstream files. [Preparation](../scripts/prepare.mjs) is never an install hook.
2. Add entries to `shared/languages.ts` and `shared/assets.json`. Ensure language identification actually supports the language before adding it to the automatic candidates. Test code mapping, preferred written forms and fallback behaviour.
3. Add a translation column to all files in `src/locales/` and update `src/i18n.ts` and locale coverage tests. Keep the first column after the key in English. Include translated templates and errors. Have a fluent reviewer check text and terminology.
4. Add licensed speech, references, manual selection and identification tests. Update the pack-count assertions and size records. Run the [release checks](RELEASE.md), including a Pages build in a nested path. Static deployments ship the updated assets in the same deployment. They never import add-ons from an external registry at runtime.
