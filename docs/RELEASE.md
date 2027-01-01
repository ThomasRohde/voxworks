# Release checklist

[Voxworks 0.3.0](https://www.npmjs.com/package/voxworks/v/0.3.0) uses Apache 2.0 for the launcher. The six original speech dependencies remain pinned at 1.0.0. Publish the three speaker dependencies before the app. Version 0.2.0 was an internal baseline. See [the release notes and limitations](CHANGELOG.md) and [package sizes](DEPLOYMENT.md#npm-policy-and-deployment). The full comparison below is a research procedure. It was deferred for this release.

The [package workflow](../.github/workflows/release.yml) is manually dispatched, has read-only repository permissions and produces unpublished archives. It contains no npm publish or login step. The [public browser edition](https://thomasrohde.github.io/voxworks/) deploys independently.

## Prepare and verify

- [ ] Confirm the launcher declares `Apache-2.0`, contains the root `LICENSE` and includes the [third-party notices](../THIRD_PARTY.md). Check the Pages notices too.
- [ ] Check the target registry with `npm run check:names` close to release. Confirm ownership and compare the integrity of each existing version against its approved release record. An internal registry may take time to mirror public versions.
- [ ] Match the asset lock, dependency pins, lockfile, licences and version changes. Use a fresh checkout for `npm ci`. It replaces that checkout's dependency directory.
- [ ] Run the following in a Windows checkout with Node.js 22.18+ and Edge. The final window test needs desktop access and a free port 47381. Tests use disposable profiles and homes. The optional native probe needs the [separate SDK setup](COPILOT.md).

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run diagrams
npm run test:diagrams
npm run release:pack
npm test
npm run test:speech
npm run test:browser
npm run test:mic
npm run test:live
npm run test:meeting
npm run test:meeting -- --pages
npm run test:international
npm run test:international -- --pages
npm run test:review
npm run test:review -- --pages
npm run test:provider
npm run test:rebuild -- --offline
npm run test:package
npm run test:speakers:ui
npm run test:speakers:ui -- --pages
npm run test:speakers:practice
npm run test:speakers:practice -- --pages
npm run test:speakers:cache
npm run test:demo
npm run test:offline
npm run test:window
npm run release:plan
```

- [ ] Inspect each result and the [verification report](VERIFICATION.md). If a working copy already uses 47381, leave it running and exercise a dedicated disposable window with `npm run test:window -- --alternate-port`. The zero-argument check still requires the default port. The meeting tests use an isolated headless browser, a synthetic microphone and a randomly named speech fixture tab. No personal desktop or Teams call is captured.
- [ ] Run `npm run test:sdk` with an isolated optional prefix when qualifying a provider update. The probe disables login. A real account request requires separate permission.
- [ ] Verify `artifacts/release-0.3.0/packages.json` and the ten corresponding tarballs. `release:plan` checks each exact version, dependency map, filename, byte count and SHA-512 digest, then prints the dependency-first order without contacting a registry. Retain the tested tarballs. Changes to packed files, including documentation or licences, require a new pack and verification.
- [ ] Keep source, tests, screenshots and provenance with the release record. Never include a real user home, npm credentials, recordings or a Copilot configuration in it.
- [ ] Keep `demo.mjs`, `DEMO.md`, `packages.json` and all ten archives together for an approved [rehearsal](DEMO.md). Run the [accuracy comparisons](ACCURACY.md) separately when changing recognition. Their corpus preparation is for maintainers only. It is absent from the workflows, consumer packages and runtime.

- [ ] Use the [benchmark commands](BENCHMARKS.md) for migration from a real published package, the offline CPU and GPU matrix, video and device failure recovery, accuracy and both wall-clock meeting runs. Finish with `npm run test:speakers:qualify` and `npm run test:speakers:dashboard`. Check the [scoring method and release evidence](DIARIZATION.md). Hardware results and manual player checks are separate from CI.

## Preserve the exact build locally

Use a populated npm cache and a disposable copy for the offline rebuild check. Retain both preceding manifests and launcher archives. Keep the separate frozen 0.2.0 baseline and its reports under `docs/evidence/`. Run [the matched study and verification](MATCHED.md) before saving the new results in `docs/study/`. Review every file for non-public material. Include a decision in `README.md`, the verified `qualification.json`, `evaluation.json`, `browser.json` and `recognition.html`, and the generated Saydraw files. Keep raw research data out of both evidence directories.

Use the following commands in the isolated study workspace, which has no Git index of its own. In a regular source checkout omit `--study`. Never rerun builds inside either sealed copy.

```powershell
node scripts/snapshot.mjs --inventory --study
node scripts/snapshot.mjs --record --study
# Run the matched study, browser checks and release tests on these exact files.
# Write only the resulting reports and decision to docs/study.
node scripts/snapshot.mjs --check-inputs --study
node scripts/snapshot.mjs --seal --study
node artifacts/frozen-0.3.0/scripts/snapshot.mjs --verify
node artifacts/frozen-0.3.0/scripts/snapshot.mjs --demo
```

The first command checks source files, including untracked additions, and the original archives. The record step pins each release input, comparison script, archive and static file before measurement. It refuses to overwrite an existing record. Only `docs/study/` can change after that point. Check the inputs again when the measurements finish. Sealing requires matching evidence and refuses to replace an earlier snapshot. It copies source, configuration, lockfile, built CLI and static site, reports and releases into a new directory. Its manifest records local changes separately from the base Git commit and lists SHA-256 for each file. Keep the printed manifest digest separately. Verify from the preserved copy and rebuild only in a scratch copy. The last command verifies the snapshot and uses npm and npx offline with scripts disabled, a separate rehearsal directory under `~/.voxworks/candidates/0.3.0/` and port 47383. Add `--no-open` to leave the browser closed.

### When a candidate misses a release check

Keep the recorded inputs and all results. Do not mark the candidate qualified. Under `docs/study/`, preserve `README.md`, `evaluation.json` and `recognition.html`. Write `blocked.json` with `qualified` set to false, the version and exact `pin` from the input record, SHA-256 values for the evaluation and chart in `evaluation` and `chart`, and a nonempty `failures` list. Preserve a runnable internal copy separately.

```powershell
node scripts/snapshot.mjs --check-inputs --study
node scripts/snapshot.mjs --preserve --study
node artifacts/review-0.3.0/scripts/snapshot.mjs --verify
node artifacts/review-0.3.0/scripts/snapshot.mjs --demo --no-open --port 47384
```

This verifies file integrity only. The copy carries the unresolved failures and cannot pass the release check. Exclude both snapshots and the study inputs from publication. Build any successor in its own workspace, preserving earlier inputs and their evidence.

## Dependency order

| Order | Package | Version | Runtime dependency |
| ---: | --- | --- | --- |
| 1 | voxworks-engine | 1.0.0 | none |
| 2 | voxworks-language-id | 1.0.0 | none |
| 3 | voxworks-model-baltic | 1.0.0 | none |
| 4 | voxworks-model-english | 1.0.0 | none |
| 5 | voxworks-model-nordic | 1.0.0 | none |
| 6 | voxworks-model-uralic | 1.0.0 | none |
| 7 | voxworks-ort | 1.0.0 | none |
| 8 | voxworks-segmentation | 1.0.0 | none |
| 9 | voxworks-embedding | 1.0.0 | none |
| 10 | voxworks | 0.3.0 | the nine exact versions above |

Reuse the first six published archives if their integrity matches. Stage only new packages 7–9 before 10. A metadata check on 31 December 2026 returned E404 for those three unscoped names. That result grants no ownership or guarantee of availability. The unscoped names avoid requiring control of a new npm organization. The optional provider is installed separately using the upstream SDK. No optional registry package participates in the core graph.

## Publication requires a separate authorization

1. Confirm the owner, credentials, namespace, registry, release channel and whether the destination is internal or public. Check the registry's package size and content policies. Confirm each existing package's ownership and integrity. Stop on any collision. Never publish over an existing version.
2. With explicit authorization, use the registry's approved publishing process on **each verified tarball**, in the order above. With npm the operation has the form `npm publish <verified-tarball> --ignore-scripts --tag <approved-tag>`. Use the organization's configured registry, access controls and authentication. Do not pack the source tree again in this step.
3. Before releasing the launcher, run `npm view <name>@<version> dist.integrity` for each dependency from the consumer registry and compare the results to the tested manifest. Wait for the enterprise mirror to expose all nine. Skip already-published identical dependencies.
4. Publish the exact tested launcher archive under the approved tag. Check its digest and dependencies. Test a new cache with the explicit candidate version and lifecycle scripts disabled. Move the normal distribution tag only with release authorization. Test `npx voxworks` in a clean directory, verify all languages, disconnect and restart. For rollback, restore the previous approved app tag or pin the prior version alongside a compatible home backup.

## Public browser edition

The [Pages workflow](../.github/workflows/pages.yml) checks pull requests and publishes passing pushes to `main`. Manual runs default to checks only. Verify the [latest deployment](https://github.com/ThomasRohde/voxworks/actions/workflows/pages.yml), HTTPS URL, offline restart and speech assets. Revert a faulty change on `main` to deploy the previous code through the same checks.

## Updating the speech stack

An app-only release updates the app version and lockfile, leaving the asset versions and byte digests unchanged. Update a speech package version only when its distributed contents change. Pin its new version in the app, workspace, asset inventory and lockfile. Retest the affected languages and previously saved profiles.

The source contains the runtime binaries. `npm run maintainer:fetch` can restore missing assets against their pinned digests from the upstream revision on an approved maintainer network. It is never invoked by installation, startup, normal build, verification or either workflow. When intentionally updating upstream, review its release, licence, codes and WASM interface first. Update the revision in `scripts/prepare.mjs` and paths in `shared/assets.json`, then run `npm run maintainer:fetch -- --refresh-lock` in a disposable maintainer checkout. Inspect the regenerated lock and upstream Git blob checks, update attribution and version pins, and rerun every gate. Avoid adding mutable upstream URLs to client code.

The speaker runtime and model inventory is in `shared/speaker-assets.json`. The separate `npm run maintainer:speakers` command restores missing public exports and exact ORT files only after checking their pins. Re-review origin, terms, correspondence between exports, benchmark quality and the included notices before accepting new bytes. Publication, scope creation and credential changes require separate permission.
