# Install and restart offline

In 0.3.0, **Language Pair** uses the included Nordic and English packs. On Pages, prepare both packs while on the controlled site and check **Model ready** before disconnecting. No online language service or browser-wide keyboard extension is required. Teams and YouTube still need their own connection.

There are two network decisions. `npx --offline` controls npm's acquisition. The trailing `voxworks --offline` locks the application's external provider off. The host still needs loopback access. Browser offline emulation also blocks loopback on some devices, so test the npm edition by disconnecting external connectivity while keeping localhost available.

## Install entirely from local archives

For a rehearsal, keep `artifacts/release-0.3.0` together. From that directory run `node .\demo.mjs`. It verifies all ten local release archives, uses an offline temporary npm install, then opens the installed application on port 47383. Ctrl+C ends the session and lets the script clean up the temporary installation. The default `~/.voxworks/candidates/0.3.0/rehearsal` workspace persists. An explicit `VOXWORKS_HOME` uses its own `rehearsal` subfolder. See [the demo guide](DEMO.md). Obtain this folder through an approved path and check its provenance independently. The bundled hashes detect inconsistencies within the folder.

### Install a persistent copy

Run this in PowerShell from the built workspace or a copy containing `artifacts/release-0.3.0`. Use a new directory you own, separate from the source checkout. The command checks each archive before installation.

```powershell
$release = (Resolve-Path .\artifacts\release-0.3.0).Path
$packages = Get-Content -Raw (Join-Path $release 'packages.json') | ConvertFrom-Json
$archives = foreach ($pkg in $packages) {
    $file = Join-Path $release $pkg.file
    $digest = (Get-FileHash -LiteralPath $file -Algorithm SHA512).Hash
    $expected = [BitConverter]::ToString([Convert]::FromBase64String($pkg.integrity.Substring(7))).Replace('-', '')
    if ($digest -ne $expected) { throw "Package verification failed for $file" }
    $file
}
$install = Join-Path $env:LOCALAPPDATA 'Voxworks\Studio'
New-Item -ItemType Directory -Force -Path $install | Out-Null
npm install --prefix $install --offline --ignore-scripts --no-audit --no-fund @archives
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
Set-Location $install
npx --offline voxworks doctor
npx --offline voxworks --offline
```

Keep the original archives and manifest together on trusted media for repair. Obtain the manifest from an independently trusted release channel. A hash protects against a changed file only if you trust the expected digest. npm resolves the app's nine exact dependency versions from the local tarballs passed in that same install command. This path was tested with an empty npm cache and no reachable registry.

## Install from an approved registry

For everyday use on a connected laptop run `npx voxworks`. For a managed offline workstation install at a fixed prefix while connected. The following commands pin 0.3.0.

```powershell
$install = Join-Path $env:LOCALAPPDATA 'Voxworks\Studio'
npm install --prefix $install --save-exact --ignore-scripts --no-audit --no-fund voxworks@0.3.0
Set-Location $install
npx --offline voxworks doctor
npx --offline voxworks --offline
```

A warm npm cache may also support `npx --offline voxworks@0.3.0 --offline` without a fixed installation. Use a fixed installation for predictable long-term offline use. The most direct restart bypasses package resolution entirely

```powershell
Set-Location (Join-Path $env:LOCALAPPDATA 'Voxworks\Studio')
.\node_modules\.bin\voxworks.cmd --offline
```

The install directory and `%USERPROFILE%\.voxworks` are independent. To upgrade, use the same approved npm prefix and install the new app release. Preserve the home. Only changed asset package versions need new tarballs when the approved registry and npm cache allow reuse.

## Recovery

- **Cache miss** means npm cannot resolve the package or the pinned version locally. Use the fixed installation or provision again from the approved archives.
- **Disabled pack** can be enabled with `npx --offline voxworks models install all`. The files are already on disk.
- **Integrity error** means the installed bytes do not match the pinned digest or model version. Run `doctor`. Reinstall the affected package or the complete set of matching archives in a clean application directory. Keep the same home. If npm's own cached archive is corrupt, obtain the approved tarball again.
- **Offline browser shortcut cannot open** usually means the local process stopped. Launch the same port and home, then reopen the shortcut. A static Pages installation instead needs its browser profile, service worker, app cache and IndexedDB packs intact.
- **Browser storage failure** calls for an export while the app is still open. Free space, retry saving and verify the saved state. Another browser or another host has its own storage.

The test suite uses disposable profiles and homes. The above commands are for normal use and create your own Voxworks home on first run.

## Accuracy Lens and speaker labels

Voxworks 0.3.0 uses the same pinned recognizers and speaker models as 0.2.0. No extra model is required for review. Automatic retries use a short-lived audio window. To hear an older passage, keep an approved recording or reattach an original file. See [listening back](REVIEWING.md) and the [upgrade and rollback instructions](REVIEWING.md#keep-a-rollback-path).


A Pages UI upgrade checks the local engine files and reuses matching versions. It retrieves each missing, changed or corrupt file during the next successful installation. Close all Voxworks tabs after the update has downloaded to activate it. Keep the old profile and site data. A disconnected browser cannot repair missing files.

The npm edition reads both ONNX models and both runtimes in place. The static edition provisions those assets with its service worker from the same origin. On Pages, wait for the worker and the language you need, then reload once offline before a meeting. Changing Performance does not contact a model host. An administrator may disable WebGPU or tab sharing independently. CPU recognition requires no GPU. Replaying a network stream such as Teams or YouTube still needs the source service.
