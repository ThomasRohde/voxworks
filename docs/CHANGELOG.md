# Voxworks Studio 0.3.0

```powershell
npx voxworks
```

[Open in the browser](https://thomasrohde.github.io/voxworks/) · [npm](https://www.npmjs.com/package/voxworks/v/0.3.0) · [Meeting guide](https://github.com/ThomasRohde/voxworks/blob/v0.3.0/docs/DEMO.md)

## For the next meeting

- **Choose a language per profile.** Danish, Swedish, Norwegian, Lithuanian, Finnish and English are built in. Automatic identification and automatic Danish/English switching are optional Beta features. Older profiles with an unconfirmed Auto preference start in their saved language.
- **Switch between Danish and English.** In Dictate, enable Language Pair. Select the first language and press F8 between turns or use the DA and EN controls. Keep the Studio window focused outside text fields. F8 cannot intercept keys from Teams or a shared video tab.
- **Review speakers locally.** Keep microphone and shared audio separate for attribution. Rename voices, correct assignments and review overlaps. CPU works offline. Auto can choose WebGPU for the speaker model with CPU fallback. A speaker label is a meeting-local estimate. Confirm decisions and owners with participants.
- **Review uncertain words.** Live, Balanced and Precision offer different local processing budgets. Accuracy Lens lets you check difficult passages, see original wording and correct readings. Saving audio remains optional.

## Installation and privacy

Use Node.js 22.18 or newer with npm and Edge or Chrome. A clean install gets about 199 MB through the configured npm registry. Six original speech dependencies are unchanged. Three new packages supply the speaker runtime and models. No model installer, AI account or external inference service is required. Copilot is optional. Prepare the browser edition for offline use before disconnecting. Follow your organisation’s rules on permission to record, storage and retention.

## Verification and limitations

A clean Windows installation from the packed archives with lifecycle scripts disabled recognized all six languages. Offline restarts, saved corrections, upgrades and a controlled Danish/English shared tab were checked on the packaged and static editions. The tab exercise repeated two human recordings and included four F8 switches and one switch while paused per edition. It used Chrome and CPU inference. Both voices kept their labels, and all captured samples reached the decoder in that exercise.

Quiet speech, interruptions, similar voices and larger groups can cause omissions or incorrect labels. A file import can occasionally return no words even when live decoding finds speech. Check the source before relying on any transcript. Long meetings can accumulate clock drift. The extended accuracy and endurance campaign is deferred. This release makes no claim of improved word error rate, a specific speaker error rate or verified performance on a real Teams call or a multi-speaker YouTube interview.

Voxworks code is licensed under Apache 2.0. [Third-party terms and attribution](https://github.com/ThomasRohde/voxworks/blob/v0.3.0/THIRD_PARTY.md) apply to the bundled software and models.
