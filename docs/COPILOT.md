# Optional GitHub Copilot

**The speech workstation works without Copilot.** Only the local launcher can use the optional provider. Static Pages has no SDK, provider process or external text action. The button opens an explanation. No SDK starts until you explicitly check access.

![The writer checks access, reviews the passage, chooses whether to send and reviews a proposed edit](diagrams/copilot.svg)

## Setup for an approved account

The [original SDK repository](https://github.com/github/copilot-sdk) redirects to the [Microsoft Copilot SDK](https://github.com/microsoft/copilot-sdk). The adapter targets [@microsoft/copilot-sdk 2.0.16](https://www.npmjs.com/package/@microsoft/copilot-sdk/v/2.0.16) and its matching native runtime. The deprecated `@github/copilot-sdk` is outside this installation. The tested SDK's Node range is `^20.19.0 || >=22.12.0`. Use the stricter Voxworks requirement of at least 22.18.

1. Check your organization's Copilot entitlement and policy for processing the intended content. Skip the rest for a local-only deployment.
2. Install the optional SDK as a separate user-owned prefix. Use the same authorized npm settings as any other application. This optional install can require additional native npm packages.
3. Sign in through the organization's supported GitHub Copilot CLI or GitHub CLI flow outside Voxworks. No paid API key or token file is requested by Voxworks. Only an authenticated user, account or gh-cli identity recognized by the SDK is accepted. An existing login can be unavailable in the isolated runtime, especially when it depends on configuration or keychain integration disabled by empty mode. A blocked or missing identity leaves local speech fully available.
4. Open a document, select a passage or choose a section, open **Copilot** and choose **Check Copilot access**. Verify the host, authentication method, login and model. Confirm the organization and allowance separately if your login has more than one entitlement.
5. Check every character of the outgoing preview before choosing **Send to Copilot**. It can consume the account's Copilot allowance. Cancellation after transmission cannot recall the request or guarantee that it incurs no cost.

```powershell
$root = if ($env:VOXWORKS_HOME) { $env:VOXWORKS_HOME } else { Join-Path $HOME '.voxworks' }
$prefix = Join-Path $root 'providers\copilot'
npm install --prefix $prefix --ignore-scripts --save-exact @microsoft/copilot-sdk@2.0.16
```

An organization can use `VOXWORKS_COPILOT_DIR` to select its own isolated npm prefix. Never put GitHub credentials into Voxworks settings. For enforced local use start with `--offline`.

## Actions and review

The action menu covers recognition errors, spelling and grammar, filler words, punctuation, polishing, structure, translation, decisions and actions, email, architecture decision records and suggested terminology. The debrief workspace also supports **Fill debrief sections**. Dictate a free-form account into one section. The preview shows the selected account and the section prompts. Other answers stay local. The adapter requires an array with the right number of answers, then offers per-section review. Empty answers leave existing sections untouched.

The request is limited to 32,000 characters including any serialized template prompts. The preview displays the exact instruction and user text supplied to the SDK. With no selection the active section is used. A single-section note can therefore send the whole note. The request excludes the rest of the library, user vocabulary, microphone audio, original source file, surrounding repository and general environment. Treat the response as a suggestion. Edit or accept and reject individual changes, accept or reject all, then explicitly apply. Undo restores earlier text. Choosing **Remember correction** still requires a separate rule save. Applied proposals can remain visible in the document's correction lens and JSON exports.

## Controls and limits

- Each check or edit starts a one-shot Node child with a temporary working directory and configuration root. The SDK runs in-process inside that child. Text travels over IPC and never appears in process arguments. The provider has a 105 second process limit and an 85 second message timeout.
- The SDK uses empty mode. A small environment allowlist enables the OS, existing login discovery and approved proxy and certificate settings. Token and API-key environment variables are excluded. The app accepts explicit Copilot models only, filters out auto, disabled and custom providers, and checks login, host, auth type, provider and model before and after the single request. Mismatch aborts the operation. There is no fallback to another account, model, key or provider.
- The system instruction treats the passage as untrusted data. The session has an empty tool list, blanket permission rejection, no additional filesystem directories, no Git host operations, no repository hooks, custom instructions, agent discovery, built-in skills, extension directories or MCP servers. Continuation and cross-session memory are disabled. The helper is an ordinary local child process with the user's OS privileges. SDK settings are not an OS sandbox.
- Telemetry is disabled through the session settings and the runtime environment, logging is minimized and temporary state is cleaned up. The adapter requests disconnection and session deletion in normal completion. Crashes or forced termination can leave temporary files. Provider-side retention, billing and operational logging are controlled by GitHub and your agreement.
- Copilot can use GitHub account and token endpoints on `github.com`, `api.github.com` and plan-specific `*.githubcopilot.com` services or the equivalent enterprise host. Endpoint sets change with the service and identity. Use GitHub's [current allowlist and subscription routing instructions](https://docs.github.com/en/copilot/reference/copilot-allowlist-reference). Do not grant broad outbound access for local speech.

## Verification boundary

`npm run test:provider` exercises a genuinely absent SDK plus deterministic status, denial, identity drift, cancellation, model drift, selected text, per-change and per-section review, undo and offline controls. `npm test` also checks the session options and a fixture client. With `VOXWORKS_COPILOT_DIR` pointing to an isolated SDK installation, `npm run test:sdk` disables login and checks the real native protocol handshake. It never creates an inference session. Live authenticated inference, billable usage, actual enterprise identity discovery and provider endpoint egress still require authorized verification.
