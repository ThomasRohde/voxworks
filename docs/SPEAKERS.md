# Who spoke when

**Voxworks 0.3.0** · [Rehearsal](DEMO.md) · [0.2.0 speaker results](DIARIZATION.md) · [Check a passage](REVIEWING.md) · [Privacy](PRIVACY.md)

In **Dictate**, turn on **Speakers** below the recorder. Press **Record**. You can start speaking immediately. Voxworks labels voices as Speaker 1, Speaker 2 and so on within a take. The words can arrive first. **Provisional** means the label can change as more audio arrives. Always check names, numbers, denials, decisions and owners.

![Practice tab result in offline Edge. A Danish turn and an English turn appear with timestamps, source, speaking time and filters.](screenshots/speaker-practice.png)

The screenshot uses the [two licensed Soundcheck readings](../public/notices/soundcheck.txt) and shows an actual recognition result. The sample contains a pause between languages. Natural discussions can be harder.

## Choose a source

| What you want to hear | Select | What goes into the transcript |
| --- | --- | --- |
| A room or headset | **Microphone** | People audible to that microphone. The app can distinguish several voices in one room. |
| A permitted interview or Teams web call | **System audio** | Only the sound supplied by the share picker. Select one browser tab to exclude unrelated applications. Studio leaves its microphone off. |
| Your voice and a remote call | **Mic + system audio** | Two inputs on one clock. Use headphones and check both meters. Mute your local mic in Studio independently of Teams. |
| An existing recording | **Transcribe** with **Speakers** enabled | The decoded file. You can seek to timed words. Reattach the original after reopening to play it. |

Get permission and follow your organisation's recording and retention rules. Voxworks does not notify participants. It cannot see the Teams roster. The source label tells you which input supplied the sound. Two remote speakers can have the same source. A voice present on both sources can appear twice.

## Try a browser tab

1. Open a permitted video in the same Edge or Chrome profile as Studio. Verify it plays first, then pause. For an offline test with no account, use **System audio → Open practice tab**. On a used note, expand **How to share audio** first.
2. In Studio choose **System audio**. For the built-in sample, turn on [Language Pair](LANGUAGES.md#language-pair), start in **DA** and press **F8** in Studio between sentences. For hands-free practice, explicitly select **Danish + English · Auto-switch · Beta** instead. On Pages, prepare both languages before disconnecting.
3. Switch on **Speakers**, press **Record** and choose the specific tab in the browser picker. Enable **Share tab audio** and select **Share**. Avoid the entire desktop when you only need one tab. Studio stops the video track as soon as the browser returns it.
4. Play the interview or press **Play sample**. Check **Tab audio**, the meter and live words. Switch back to Studio to follow the conversation. Stop in Studio when finished. Ending the browser share also ends the take, including an active Studio microphone.

YouTube and Teams need their own connectivity. Studio receives the sound from the browser. It never opens a video URL, downloads a video or reads its captions. If the player shows “Something went wrong”, stop the take and check playback with sharing off. Try the practice tab independently or consult [YouTube's playback guidance](https://support.google.com/youtube/answer/3037019). A moving meter alone does not establish that the speech model can hear clear speech. Check the language, selected source and volume.

If no audio choice appears, cancel. Try a supported tab or an approved local file. For a desktop Teams client, your Windows browser may offer a window or full system audio. Full system sound can include notifications and unrelated conversations. Do not work around enterprise restrictions. A cancelled share or one without an audio track does not open the mic.

### When the player goes silent

After ten seconds without a signal from a previously audible share, **Shared audio is quiet** prompts you to check playback. It also appears for a silent shared channel in combined mode, even when your microphone is active. A pause can look the same as a failed video. Studio cannot inspect the source tab. Resume the permitted playback to continue on the same timeline. If the share has ended, start a new take.

**Transcription delay** shows queued audio in whole seconds once the word decoder has at least five seconds waiting. **Speaker delay** tracks the separate label queue. Both can clear while recording continues. If you see a persistent gap warning, check the affected words before attributing them.

## Follow, correct and share

- **Conversation** displays timed words grouped by voice. Pick a speaker's time to filter. Use **All**, the timeline and **Earlier turns** or **Later turns** to move around. **Follow live** returns to the current words. A time with a play icon can seek to retained or attached audio.
- **Rename throughout** changes the displayed name across that speaker's turns. Use a short label such as “Chair” when a name is unnecessary. A live name protects the label against automatic merging at Stop.
- After Stop, select the pencil on a speaker in a turn. **Reassign this turn** moves a passage to an existing or new speaker. **Split this turn** starts a separate assignment at the chosen word. **Merge speakers** moves all turns of the current label to the chosen label. **Undo** and **Redo** work for these changes in the current editor session. Starting another take clears the old speaker undo history for that section.
- **Unassigned** and **Check speaker** flag weak evidence. Very short contributions can lack a reliable voice match. Overlapping speech has a shared transcript. The system cannot reliably separate the simultaneous words. Speaking time is estimated from speech intervals, so concurrent speakers can add up to more than elapsed time. Pauses are excluded from the recording clock.
- **Edit text** keeps corrections separate from speaker assignments. Untimed insertions remain readable as edited text. They do not inherit a nearby voice or made-up subtitle time. While using **Danish + English**, allow a pause between languages or lock **DA** or **EN**. The language setting never determines the speaker.
- In **Meeting review**, select excerpts and check their context. A decision needs explicit confirmation. A follow-up also needs an owner you enter. Review creates a separate note. Vocal similarity and wording alone cannot assign responsibility.
- In **Export**, use **Include speaker labels** for text, Markdown, SRT or WebVTT. Check the output before sharing. Turning this off omits generated labels but cannot remove names already spoken or typed. A **JSON** document backup includes speaker assignments and names even when you normally omit labels from text exports.

## Performance

Choose **Settings → Performance**. Changes apply to the next take or file. The indicator above the transcript shows what the last or current job used. Open it for local comparison times and the adapter family when available. These details last only for this browser session.

| Choice | How it runs |
| --- | --- |
| **Auto** (default) | Starts on CPU and checks WebGPU locally. Requires a measured speedup and close agreement with the CPU output. |
| **Prefer WebGPU** | Requests a compatible GPU even for a small speedup or a tie. Safety, accuracy and responsiveness checks still apply. |
| **CPU only** | Uses WebAssembly. Never requests a GPU adapter or starts a GPU worker. |

**WebGPU + CPU** means the speaker embedding model uses WebGPU. Speech recognition, speech segmentation and speaker tracking stay on CPU. **CPU fallback** can appear during a call if a device fails or stops responding. No manual restart is needed. A short recording can finish before the comparison completes. A model or browser failure can also leave speaker labels unavailable while words continue.

**Speaker delay** shows queued audio. If processing falls too far behind, Studio drops the oldest unprocessed speaker data first, preserves its time as a gap and reports the missing interval. Check those passages by hand. A prolonged transcription stall stops the take with a warning instead of retaining unbounded audio.

## How it works

![Two capture sources converge on one timed transcript](diagrams/speakers.svg)

The AudioWorklet resamples to 16 kHz. A conservative correlation test suppresses strongly matching delayed copies in the microphone signal. Room reflections and quiet voices underneath a louder copy remain difficult. The recognition worker receives a mono mix. The independent speaker worker receives the original lanes after echo suppression. It analyzes up to nine seconds per lane at three-second intervals. A short final window is flushed at Stop.

The CPU segmentation model estimates local speaker activity on a 20 ms grid, including pairs of simultaneous voices. A second model summarizes up to four seconds of selected speech as a 256-value vector. Clean speech is preferred. The tracker combines similarity with the overlapping context between windows. It stores at most 16 voice centres per source. Excess or ambiguous voices can remain unassigned. At Stop, a small comparison among centres can reconcile duplicate IDs. No full recording is required for this pass.

Audio retention is opt-in. The inference workers are closed at the end of the session. No voice vectors or persistent voice identity database are saved. **Save documents locally** stores the words, timings, source, uncertainty and meeting-local labels, including names you enter. Check [where your data lives](PRIVACY.md) before recording. Recordings, text, speaker names and exported files can all be sensitive.
