# Corporate deployment and command line

## Windows quick start

Use an approved npm registry that carries all ten 0.3.0 release packages or follow the [offline package procedure](OFFLINE.md). To launch from the registry, run

```powershell
npx voxworks
```

Use a supported Node.js release at least 22.18 with npm and an up-to-date Chromium browser. On Windows the launcher tries installed Edge first, then Chrome application mode, then the default browser. If window creation fails, use the URL printed in the terminal. The local host binds only `127.0.0.1`. Port 47381 keeps browser identity and permissions stable. A second launch with the same home and mode reuses that listener. A different mode, home or unrelated service on that port produces an error. Close the other instance or specify another port, which also changes the browser origin.

To reuse one browser tab or diagnose a Windows switcher problem, run `npx voxworks --no-open` and open the printed loopback address in your preferred browser. Keep the same terminal running while you work. The option prevents the launcher from opening an extra app window. Do not start a new process for each meeting. F8 works only in the focused Studio tab outside text controls.

Closing the window leaves the host alive so a browser-installed shortcut can reopen it. End the host with Ctrl+C. A browser shortcut requires its loopback server to be running. Use **Settings → Install app** when the browser offers installation, or its own address-bar menu. A dedicated app-mode window alone creates no installation, registry edit, browser policy or startup task.

## CLI reference

Commands below assume an approved registry entry or a local installation. In a source checkout substitute `node .\bin\voxworks.mjs` for `npx voxworks`.

| Command | Effect |
| --- | --- |
| `npx voxworks --help`, `--version` | Show help or the application version. |
| `npx voxworks --no-open` | Run the loopback host without launching a browser. |
| `npx voxworks --port 47500` | Choose a port from 1024 through 65535. |
| `npx voxworks --lang da-DK` | Set recognition on the active profile when the page opens. `auto` and short forms such as `sv`, `nb`, `nn`, `lt`, `fi` and `en` are accepted. |
| `npx --offline voxworks --offline` | Require local npm resolution and forbid external intelligence in the app. |
| `npx voxworks models list` | Check pack identifiers, covered locales, size in bytes, pinned versions and integrity. |
| `npx voxworks models remove sv` | Disable the shared Nordic pack for this home. Danish and Norwegian are affected too. Installed npm files stay intact. |
| `npx voxworks models install all` | Verify and re-enable local packs. This also accepts a language or pack identifier. It cannot download or repair packages. |
| `npx voxworks models register voxworks-model-NAME@VERSION` | Verify and register a separately installed npm data package. See [language extensions](LANGUAGES.md). |
| `npx voxworks doctor` | Check the home and speech runtime. Repair a damaged installation from approved packages. |
| `npx voxworks transcribe .\interview.wav --lang nn-NO` | Write corrected plain text to stdout. Automatic detection diagnostics go to stderr. No library entry is created. |

`VOXWORKS_HOME` redirects the configuration root. Set it before launching. `VOXWORKS_BROWSER` can point to an approved Chromium executable. `VOXWORKS_BROWSER_PROFILE` selects a dedicated browser data directory and prevents a fallback to an unrelated browser profile. These are optional. Keep the same home for upgrades.

## npm policy and deployment

The **0.3.0** app has nine ordinary dependencies at exactly `1.0.0`. Each is a data package with no transitive dependencies, install hooks or native compilation. Browser, launcher and optional adapter JavaScript dependencies are bundled at build time. The SDK and project development tools do not enter the core install.

| npm package | Contents | Packed bytes |
| --- | --- | ---: |
| voxworks | Studio 0.3.0, local launcher and browser app | See pack manifest |
| voxworks-engine | Single-thread and threaded WASM, Silero VAD, tinypar | 3,236,737 |
| voxworks-language-id | tinyLID | 3,885,123 |
| voxworks-model-nordic | Danish, Swedish and both Norwegian forms | 38,294,527 |
| voxworks-model-uralic | Finnish | 37,790,483 |
| voxworks-model-baltic | Lithuanian | 36,823,239 |
| voxworks-model-english | English, both preferences | 33,416,300 |
| voxworks-ort | ONNX Runtime Web 1.31.1 CPU and WebGPU, JS and WASM | 11,062,877 |
| voxworks-segmentation | MIT segmentation model | 5,477,552 |
| voxworks-embedding | CC BY 4.0 speaker model | 24,662,873 |

Speaker processing adds **41,203,302 bytes** in three pinned dependencies. Version 0.3.0 pins the same nine asset packages and checks their archive digests during qualification. Together all nine asset packages total **194,649,711 bytes**. Allow about **199 MB** for a clean install including the launcher. The public 0.1.0 release totals 157,160,198 bytes. Its six dependencies account for 153,446,409 bytes. The four gzip model files themselves occupy 146,261,556 bytes (139.49 MiB). Allow additional space for registry metadata, unpacked files and the npm cache. The generated `artifacts/release-0.3.0/packages.json` records the app size, unpacked sizes, versions, dependency graph and SHA-512 digests for a specific build. The app itself includes all six Danish and English dictionaries and a 634,880-byte public audio exercise. Neither needs another dependency, lifecycle hook, host or network rule.

![The 0.2.0 upgrade reused six archives and fetched three new assets](diagrams/cache.svg)

The diagram shows the original upgrade from 0.1.0 to the local 0.2.0 candidate. For an update from 0.2.0 to 0.3.0 with a warm cache, the expected new tarball is the launcher alone. Check the [matched install tests](MATCHED.md#verify-the-package-pair) before drawing a conclusion about that update.

The observed upgrade used the same user, registry and warm npm cache. Registry metadata can be revalidated and npm can maintain a separate unpacked tree for each execution environment. Neither reuse of cache entries after eviction nor a single physical on-disk copy across all npm invocations is guaranteed. Voxworks reads the dependency files in place. It never makes a second portfolio in the user home. A fixed per-user installation is preferable on disk-constrained fleets.

1. Mirror the ten approved package versions in the enterprise registry. Make sure metadata and tarball URLs are reachable through that registry, including files of at least 39 MB. Use the organization's standard npm authentication and TLS configuration.
2. Keep npm's configured `registry`, `proxy`, `https-proxy`, `cafile`, certificate validation, scoped auth and security policy. The launcher never writes `.npmrc`, disables TLS or invokes a second package manager. Proxy exceptions for loopback may be required by your desktop policy. Avoid placing tokens on command lines.
3. For initial acquisition allow only the approved npm endpoint and its registry-controlled tarball paths. No model CDN, GitHub download, Hugging Face service, browser extension or external AI service is needed. The npm client may ask before executing a new package. Managed installation avoids that prompt.
4. Verify with `doctor` and **Dictate → Meeting setup → Soundcheck → Play sample**. This uses the installed models with no microphone, private data or hint text. For fully disconnected use, follow the [offline guide](OFFLINE.md). For optional provider use, review the [separate requirements](COPILOT.md).
5. Preserve the home and the user's browser profile. Close active windows and stop the process before replacing an installation. If an updated worker is waiting, close old windows and reopen the same URL.

See npm's [execution and cache controls](https://docs.npmjs.com/cli/v11/commands/npm-exec/) and [configuration reference](https://docs.npmjs.com/cli/v11/using-npm/config/).

## Static Pages

`npm run build` validates and copies the same npm assets to `dist/engine` and `dist/models`. The source packages are npm workspaces with committed binaries. The release test compares every extracted asset against a clean installation of the tarballs. No remote model acquisition runs as part of this build.

Serve the entire `dist` directory under HTTPS at a dedicated controlled origin with a trailing slash. Loopback HTTP works for development. Serve WASM as `application/wasm`, JavaScript as JavaScript and model `.bin` files as ordinary binary bytes. Preserve the binary bytes after HTTP decoding. No SPA rewrite, isolation headers or server API is needed. Use a separate origin for unrelated or less-trusted projects, since repository subpaths share origin privileges.

The [Pages workflow](../.github/workflows/pages.yml) runs on pushes and pull requests to `main`. It installs with lifecycle scripts disabled, builds the app, tests real speech, runs Chrome under a repository subpath and verifies the Saydraw diagrams. Passing pushes publish `dist` to [Voxworks Studio](https://thomasrohde.github.io/voxworks/). Only the deployment job gets Pages write and OIDC permissions. It checks the public HTML for the exact commit ID. A manual run can redeploy `main` by selecting **Deploy**. Forks need [GitHub Pages configured for Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

On first use the app shell includes the speech runtime, identifier, dictionaries and Soundcheck recording. With a new language the recorder shows the same-origin download action and transfer size. Prepare it there, then press Record when ready. Dropping a file prepares the selected language and continues transcription automatically. No file is uploaded. Use **Speech models** to provision one pack or **Download all languages** ahead of time. Standard Auto-detect requires the four default packs. The Danish and English option and Soundcheck require only the Nordic and English packs. Progress, cancellation, retry, removal and integrity are available there. Check **Privacy** for offline readiness before disconnecting. A browser may evict storage. Back up work before clearing site data.
