# Release checklist

[Voxworks 0.1.0](https://www.npmjs.com/package/voxworks/v/0.1.0) and all six dependencies are available on public npm. See [the verified installation](VERIFICATION.md#public-npm-verification) and [package sizes](DEPLOYMENT.md#npm-policy-and-deployment). The launcher was published with `UNLICENSED` metadata before the repository adopted [Apache 2.0](../LICENSE). Use a new launcher version for the next npm release.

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
npm run test:rebuild
npm run test:package
npm run test:demo
npm run test:offline
npm run test:window
npm run release:plan
```

- [ ] Inspect each result and the [verification report](VERIFICATION.md). If a working copy already uses 47381, leave it running and exercise a dedicated disposable window with `npm run test:window -- --alternate-port`. The zero-argument check still requires the default port. The meeting tests use an isolated headless browser, a synthetic microphone and a randomly named speech fixture tab. No personal desktop or Teams call is captured.
- [ ] Run `npm run test:sdk` with an isolated optional prefix when qualifying a provider update. The probe disables login. A real account request requires separate permission.
- [ ] Verify `artifacts/release/packages.json` and the seven corresponding tarballs. `release:plan` checks each exact version, dependency map, filename, byte count and SHA-512 digest, then prints the dependency-first order without contacting a registry. Retain the tested tarballs. Changes to packed files, including documentation or licences, require a new pack and verification.
- [ ] Keep source, tests, screenshots and provenance with the release record. Never include a real user home, npm credentials, recordings or a Copilot configuration in it.
- [ ] Keep `demo.mjs`, `DEMO.md`, `packages.json` and all seven archives together for an approved [rehearsal](DEMO.md). Run the [accuracy comparisons](ACCURACY.md) separately when changing recognition. Their corpus preparation is for maintainers only. It is absent from the workflows, consumer packages and runtime.

## Dependency order

| Order | Package | Version | Runtime dependency |
| ---: | --- | --- | --- |
| 1 | voxworks-engine | 1.0.0 | none |
| 2 | voxworks-language-id | 1.0.0 | none |
| 3 | voxworks-model-baltic | 1.0.0 | none |
| 4 | voxworks-model-english | 1.0.0 | none |
| 5 | voxworks-model-nordic | 1.0.0 | none |
| 6 | voxworks-model-uralic | 1.0.0 | none |
| 7 | voxworks | 0.1.0 | the six exact versions above |

The first six are immutable data packages and can be staged independently. The unscoped names avoid requiring control of a new npm organization. The optional provider is installed separately using the upstream SDK. No optional registry package participates in the core graph.

## Publication requires a separate authorization

1. Confirm the owner, credentials, namespace, registry, release channel and whether the destination is internal or public. Check the registry's package size and content policies. Confirm each existing package's ownership and integrity. Stop on any collision. Never publish over an existing version.
2. With explicit authorization, use the registry's approved publishing process on **each verified tarball**, in the order above. With npm the operation has the form `npm publish <verified-tarball> --ignore-scripts --tag <approved-tag>`. Use the organization's configured registry, access controls and authentication. Do not pack the source tree again in this step.
3. Before releasing the launcher, run `npm view <name>@<version> dist.integrity` for each dependency from the consumer registry and compare the results to the tested manifest. Wait for the enterprise mirror to expose all six. Skip already-published identical dependencies.
4. Publish the exact tested launcher archive under the approved tag. Check its digest and dependencies. Test a new cache with the explicit candidate version and lifecycle scripts disabled. Move the normal distribution tag only with release authorization. Test `npx voxworks` in a clean directory, verify all languages, disconnect and restart. For rollback, restore the previous approved app tag or pin the prior version alongside a compatible home backup.

## Public browser edition

The [Pages workflow](../.github/workflows/pages.yml) checks pull requests and publishes passing pushes to `main`. Manual runs default to checks only. Verify the [latest deployment](https://github.com/ThomasRohde/voxworks/actions/workflows/pages.yml), HTTPS URL, offline restart and speech assets. Revert a faulty change on `main` to deploy the previous code through the same checks.

## Updating the speech stack

An app-only release updates the app version and lockfile, leaving the asset versions and byte digests unchanged. Update a speech package version only when its distributed contents change. Pin its new version in the app, workspace, asset inventory and lockfile. Retest the affected languages and previously saved profiles.

The source contains the runtime binaries. `npm run maintainer:fetch` can restore missing assets against their pinned digests from the upstream revision on an approved maintainer network. It is never invoked by installation, startup, normal build, verification or either workflow. When intentionally updating upstream, review its release, licence, codes and WASM interface first. Update the revision in `scripts/prepare.mjs` and paths in `shared/assets.json`, then run `npm run maintainer:fetch -- --refresh-lock` in a disposable maintainer checkout. Inspect the regenerated lock and upstream Git blob checks, update attribution and version pins, and rerun every gate. Avoid adding mutable upstream URLs to client code.
