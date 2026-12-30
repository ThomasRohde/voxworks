# Portable data, lexicon and templates

Use **Settings** to export or import a UTF-8 JSON archive. You can also export individual templates and documents. The format is shared between the local host and the static browser app. Keep exports private. They may include original speech transcriptions, manually deleted phrases in history and reviewed Copilot suggestions.

## Import a working example

Save this as `architecture-terms.json` and import it as a lexicon. In a Danish document try “Vi mødes i arkitektur forum om service now.” in the preview.

```json
{
  "format": "voxworks",
  "version": 1,
  "kind": "lexicon",
  "data": {
    "rules": [
      {
        "id": "corp-servicenow",
        "from": "service now",
        "to": "ServiceNow",
        "enabled": true,
        "kind": "corporate",
        "uses": 0,
        "modified": 1780000000000
      },
      {
        "id": "da-architecture",
        "from": "arkitektur forum",
        "to": "Arkitekturforum",
        "enabled": true,
        "kind": "personal",
        "language": "da-DK",
        "hint": true,
        "uses": 0,
        "modified": 1780000000000
      }
    ],
    "history": []
  }
}
```

The result is “Vi mødes i Arkitekturforum om ServiceNow.” A rule is global unless constrained by `document`, `profile`, `workspace` or `language`. Document and profile scopes use IDs from an export. All specified constraints must match. Workspaces are `dictate`, `transcribe`, `debrief` and `interview`. The categories `personal`, `corporate` and `correction` organize storage. They do not give a rule precedence.

Matching uses NFC-normalized text, Unicode word boundaries around letters, marks, digits and underscores, locale-aware case checks and flexible spacing within a line. Punctuation inside a phrase is literal. The exact spelling of `to` wins. Among overlapping matches the earliest start wins, then the longest phrase. Equal phrases prefer the most specific combination of scopes in descending order of document, profile, workspace and language. The newest modification time and finally the ascending rule ID break ties. One pass over the original avoids replacement loops.

`uses` counts applications, `modified` is Unix time in milliseconds and `hint` is optional. Only explicitly opted-in terms are passed to the local decoder, up to 64 distinct preferred forms of at most 100 characters. The deterministic replacement still runs independently. Use the correction lens to inspect original text, applied rules, edits and the last retained proposal. Saving a correction requires an explicit action. Revision entries store `at`, `before` and `after`. A missing side is `null`. Keep at most 100 revisions.

## Built-in meeting vocabulary

**Lexicon → Dictionaries** changes the active profile. **Meeting setup** in Dictate also offers a temporary list for the next recording. Use the same dictionaries and one-file hints before dropping a file in Transcribe.

| Topic | Danish | English | Examples |
| --- | ---: | ---: | --- |
| Banking | 120 | 121 | realkreditlån, KYC, liquidity coverage ratio |
| IT & security | 128 | 134 | adgangsstyring, API, Azure DevOps |
| Business meetings | 54 | 56 | styregruppe, follow-up, KPI |

These are 613 selectable entries across six lists. International terms recur in both languages. Counts include terms available as hints alone. The catalogue distinguishes an exact alias such as `kunde kendskab` → `kundekendskab` from a casing rule such as `kyc` → `KYC`. It avoids inferring acronyms from ordinary words, changing values, converting currencies or guessing names. A manually created rule takes precedence over any overlapping built-in correction. The lens retains the original form.

Enabled lists travel through the version 1 format as compact profile rules, one reference per list. The bundled term data stays in the application. An example reference has a unique ID starting with `vw1_banking_da_`, identical `from` and `to` values of `vw1_banking_da`, corporate kind, profile and Danish language. English references apply to both English preferences. Older clients treat these strings as inert. Import keeps local choices on a matching profile. Temporary terms and pasted agendas never appear in the archive as settings.

tinyasr ranks up to 32 context phrases internally. Temporary terms (up to 12) and explicitly opted-in personal terms take precedence. When neither exists, the app alternates between enabled topics to shortlist at most 32 candidates at a weaker bias. Pin individual terms that matter to the next recording. All enabled exact spelling rules still run. Do not expect every item to be recognised or a higher score on every recording.

## Reusable template

Save as `handover.json` and import. The three prompts become ordered answer sections. For a debrief, change `kind` on the template to `debrief`. Editing a template leaves existing documents intact.

```json
{
  "format": "voxworks",
  "version": 1,
  "kind": "templates",
  "data": {
    "templates": [
      {
        "id": "team-handover",
        "name": "Service handover",
        "kind": "interview",
        "prompts": [
          "Who depends on this service?",
          "Which failure is hardest to recover from?",
          "Who owns the next rehearsal?"
        ]
      }
    ]
  }
}
```

IDs are unique per collection and contain 1–100 ASCII letters, digits, underscores or hyphens. Names, phrases and prompts contain 1–500 trimmed characters. A template has 1–100 prompts. All object keys are case-sensitive. See the [schema](../shared/schema.ts) and [transfer logic](../shared/transfer.ts) for validation.

## Archive contents

| kind | Required keys inside data |
| --- | --- |
| `settings` | settings |
| `profiles` | profiles |
| `templates` | templates |
| `lexicon` | rules, history |
| `library` | documents |
| `allData` | settings, profiles, templates, rules, history, documents |

Prefer `allData` to preserve cross-references across devices. Exports omit recording bytes and audio pointers, clear device microphone IDs and clear provider account and model selections. A single-document export still contains the original, corrected and current section text, word timings in seconds, rule hits and any saved proposal. Plain text, Markdown, SRT and WebVTT are presentation exports. Subtitle cues use the first and last timed word of each nonempty section. They omit untimed sections.

Imports validate the envelope, version and data before merging. Existing records stay in place. A conflicting ID with different content produces a new record and incoming links are remapped together where possible. Imported settings cannot turn off local offline mode, override local retention choices or set provider credentials. Inspect the result after merging, especially when importing only part of another library. Re-importing a changed archive can create additional copies.

## Durable home and recovery

The npm edition stores each logical file as `{"version":1,"data":...}` in `~/.voxworks` or `VOXWORKS_HOME`. These internal files have a different envelope from a portable archive. Prefer export and import for exchange.

| File | Payload |
| --- | --- |
| `config.json` | Interface, theme, active profile, workspace and document pointers, retention, offline and optional provider preferences |
| `profiles/index.json` | Profile array with recognition, document language, target and microphone |
| `templates/index.json` | User templates |
| `lexicon/personal.json`, `corporate.json`, `corrections.json` | Rule arrays split by category, with language scoping on individual records |
| `lexicon/history.json` | Bounded revision array |
| `documents/library.json` | Documents and sections, edits, positions and timed words |
| `recordings/<uuid>.wav` | Opt-in mono recordings from the microphone, shared audio or a mix of both |
| `models/` | Pack state and optional registered add-ons. The original shipped weights stay in npm. |
| `backups/` | Rotating previous files and preserved damaged input |

A lock serializes writers. A revision mismatch refuses a stale save. If that happens, export your open changes before reloading. Flushed temporary files, rename and a validated `.pending.json` journal allow replay of interrupted writes. Development v0 records with `value` are validated and backed up before migration. Newer formats stop opening. Malformed files are copied into backups for diagnosis and a valid previous copy is used where possible. With no previous copy the affected store can be initialized with defaults. Restore missing language registrations first. Stop the host and preserve a separate copy of the entire home before manual repair.

Pages uses a path-specific IndexedDB database with `studio`, `audio` and `models` stores. A validated previous snapshot can recover a damaged current record. Deletion or retention changes can retire a backup. Browser eviction and disk loss can remove every copy. Keep independent exports of important work and store retained audio separately when needed.
