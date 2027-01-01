# Listening back in Voxworks Studio 0.3.0

Run `npx voxworks` from your configured registry. For a rehearsal use the separate demo workspace described below.

## Two minutes with colleagues

1. Open **Transcribe** in a clean demonstration workspace. Choose **Try an offline example** and run the test. It uses two public, credited speech samples. No microphone, meeting connection or personal vocabulary is needed.
2. In the first example, play the retained channel. The other channel is a copy with inverted polarity. Compare the transcript from an equal mix with the result from automatic channel selection. Both readings are generated on the device.
3. In the second example, listen for a deliberate cut. Expand **First reading** to inspect what the decoder actually emitted. The marked interval comes from the controlled edit. In an ordinary call, a pause alone cannot establish that sound is missing.
4. Choose a permitted test recording containing names, quantities or a negation. Open **Accuracy Lens**. Select a passage and compare it with the original sound at 0.75×. Correct one word, save it and find it again in **Reviewed**. Undo that change. Show the original wording and speaker labels.
5. For a live demonstration, use the built-in practice tab. Share just that tab with its audio enabled. Leave the microphone off and speak only if a separate microphone test is planned. See the [speaker guide](SPEAKERS.md).

## To minutter på dansk

1. Åbn **Transskriber** i et separat arbejdsområde. Vælg **Prøv et lokalt eksempel**, og kør testen. Ingen mikrofon eller mødedata er nødvendige.
2. Lyt til den kanal, Voxworks beholdt. De to kanaler i eksemplet har modsat polaritet. Se, hvad der sker med stemmen, når kanalerne blandes ligeligt.
3. Lyt til det andet klip. Et stykke lyd er med vilje fjernet. Se **Første læsning**, og bemærk markeringen. I et rigtigt møde kan man ikke afgøre ud fra en pause alene, om lyden faldt ud.
4. Åbn en godkendt prøveoptagelse. Vælg **Gennemgang af genkendelse**, og tjek et navn, et beløb eller en nægtelse. Lyt ved 0,75× hastighed. Gem en rettelse. Find den under **Gennemgået**, og fortryd den.
5. Del øvelsesfanen med lyd. Slå kun mikrofonen til, når du har brug for den. Følg bankens regler for deltagernes samtykke, opbevaring og sletning.

### Skift sprog undervejs

Vælg **Sprogpar · DA ↔ EN**, før optagelsen starter. Vælg først **DA** eller **EN**. Tryk på **F8** i pausen mellem to indlæg. Du kan også klikke på det ønskede sprog. Optagelsen fortsætter, og profilen husker dit sidste valg. Hvis Teams eller videofanen har fokus, skal du først skifte tilbage til Studio. Genvejen virker uden for tekstfelter, mens du optager eller holder pause. På nogle tastaturer skal du bruge **Fn+F8**.

Ved almindelig optagelse kan du vælge **Sprog for de næste ord**. Vælg for eksempel **Svenska**, hvis du ser norsk tekst, mens en kollega taler svensk. Valget ændrer kun den aktuelle optagelse. Det ændrer hverken tidligere ord eller dit standardsprog. **Registrer automatisk · Beta** og **Dansk + engelsk · Automatisk skift · Beta** er slået fra, indtil du selv vælger dem.

## What to check in an international meeting

**Wrong language on screen?** Select **Language for next words** in the recorder. For instance, choose **Svenska** if Swedish speech starts appearing in Norwegian. You can do this while recording or paused. Words already decoded and the saved profile keep their original language. A choice made while identification is still pending also covers the short buffered opening. Choose **Auto-detect · Beta** to listen for a new language. In **Language Pair**, use **F8** between turns or select **DA** or **EN**. Keep Studio focused outside the editor. Automatic Danish and English switching is a separate Beta option.

The list contains only prepared languages. Both English preferences use the same acoustic model. Bokmål and Nynorsk are distinct writing choices. This control does not translate earlier speech. For a missed passage use **Accuracy Lens** with the corresponding audio when available.

- **Who said it?** A microphone is a sound source. Several people may share it. A shared tab can also contain multiple people. Listen to the turn, then confirm who spoke. Rename or reassign a speaker before attributing an action. Speaker labels stay in the document.
- **Was the amount right?** Compare a rate, date or amount with the original recording or meeting materials. Confirm units, currency, decimal separators and negations. Treat a flag as a prompt to listen. Calibrated word probabilities are unavailable.
- **Was it agreed?** A transcript can contain a suggestion, a quotation or a rejected proposal. Confirm each decision and owner with the participants before exporting meeting actions.
- **Which language?** Choose the language directly or enable [Language Pair](LANGUAGES.md#language-pair) and press **F8** between Danish and English turns. Only the optional Beta modes run language identification. For an automatic choice, an uncertain opening can be checked again after more speech. A manual choice takes precedence. Accuracy Lens uses the language selected for each passage when checking words such as “ikke” and “not”. A language change alone says nothing about who spoke.
- **Which terms?** Use the agenda preview for a few names or technical terms. Plain text, Markdown, SRT, VTT and the first column of CSV or TSV work locally. The preview accepts UTF-8 files up to 512 KiB. Select only the terms needed for this recording. Discard the rest.
- **Should Studio remember this?** A transcript correction affects the document. Save a separate rule only when the change should recur. For example, give the phrase “service now” the spelling “ServiceNow” only near “ticket”. The cue must appear within eight words on one side in the same sentence. A conditional rule is excluded from automatic vocabulary hints.

## When the recording clock shifts

A warning during live capture means that the audio and recording timer have drifted apart. Accuracy Lens shows the largest sustained difference in milliseconds. Timestamps always follow captured samples. Check the original source before quoting a time, especially after an interruption. This warning alone cannot tell you whether speech was lost.

Studio compares elapsed time with samples received during an uninterrupted stretch. It ignores startup and pauses. A warning requires at least half a second or 0.1% of the elapsed time, whichever is larger, for four seconds on both clocks. A delayed batch that catches up within that interval leaves no mark. Only a duration is saved.

## Choose a compute budget

| Setting | Additional decoding | Audio available for the automatic check |
| --- | --- | --- |
| Live | None | No extra review buffer |
| Balanced | One attempt with up to 4.5 seconds of work per 30 seconds | Up to 12 seconds |
| Precision | Up to three attempts with a combined 10.5 seconds per 18 seconds | Up to 20 seconds |

Recognition and capture have priority. A growing queue can cancel a retry. Low reported device memory can select Live for the recording. The speech recognizer runs on the CPU. The separate speaker performance setting controls automatic WebGPU selection for voice embeddings.

## Review and undo

Use **Filter by reason** to make a short pass through the transcript. In **Audio and speakers** you can hear potential gaps, different readings and changes of language, and check unclear speaker labels. In **Figures and intent** check values, dates, units, negations and possible commitments. To check names alone choose the name filter. All flags remain available under the individual reasons. A passage can appear in both groups.

Under the passage count, the clock shows the total length of the selected passages. It counts overlapping time once per recording. Pauses between passages and playback controls can change how long review takes. Underlines draw attention to details in both readings without changing the saved words. They carry no probability score.

Playback keeps the selected speed while the lens is open. If you navigate or close the lens while editing, choose **Keep editing** to return to the text, then save. **Discard change** abandons only the unsaved draft. An unsaved draft is held in the open editor and will be lost on reload.

- Press **Alt+Down** or **Alt+Up** in the lens to navigate. Use **Ctrl+Enter** to save an edit or confirm an unchanged reading. The previous text remains available for review.
- A second reading is an alternative from the recognizer. Selecting it fills the editor. Check the audio before saving. Untouched results can be confirmed or set aside.
- For a passage without an alternative, a manual local recheck can use a different installed language. It reads at most 20 seconds with a 10.5-second budget. Long PCM WAV files can be read by range. Whole-file decoding for a compressed source is limited to short clips of at most 120 seconds and 12 MiB. Longer compressed recordings can still be heard in the player.
- If the surrounding text has changed or repeats, a suggestion may no longer be anchored safely. Edit that passage directly in the transcript.
- A transcript survives without its sound. Audio retention is an explicit choice. Reattach the same original file to review it after a restart. If no recording exists, mark a passage for follow-up rather than guessing.

## Keep a rollback path

An older workspace can be opened in 0.3.0. Make a separate backup with Studio closed before rehearsing an upgrade. For a full rollback, use the untouched backup with its original version. A separate **Save a 0.2 copy** option under data transfer exports edited text, original words, ordinary dictionaries and speaker assignments for import in a clean 0.2 workspace. It omits recordings, alternate readings, the history of language changes, clock diagnostics, new quality settings and rules with conditions, including their undo history. This keeps a conditional correction from becoming global. Keep new work in the current workspace.

The [editable review diagram](diagrams/evidence.dd) and [comparison design](diagrams/comparison.dd) are Saydraw sources.

![Audio and review flow](diagrams/evidence.svg)

![Matched evaluation](diagrams/comparison.svg)
