# Voxworks Studio · A two-minute rehearsal

For a quick demo, run `npx voxworks` and go straight to [Soundcheck](#open-with-a-microphone-free-demonstration). This opens your everyday workspace. Use the isolated rehearsal below when presenting to colleagues so your personal notes stay out of view.

For a demonstration of speaker labels, language review and the stereo example, follow the [0.3.0 walkthrough in English and Danish](REVIEWING.md). Use a separate rehearsal home. Soundcheck works in the public release.

## Rehearse offline in a separate workspace

For an offline rehearsal, keep the release folder intact on a trusted device with Node.js 22.18+ and npm installed. Use Edge or Chrome. No account or network connection is needed for the rehearsal.

From the release folder in PowerShell, run

```powershell
node .\demo.mjs
```

From the built source workspace, `npm run demo` runs the same command. It verifies all ten release archives, installs from them with lifecycle scripts disabled and runs the installed application through npx in offline mode. It opens [the rehearsal workspace](http://127.0.0.1:47383/). Leave the terminal running. If the browser does not open, use that link. Close with Ctrl+C. A second launch opens the same rehearsal data under `~/.voxworks/candidates/0.3.0/rehearsal`. Use a fresh, approved profile for a presentation. Notes from earlier rehearsals can appear.

The preview uses a temporary installation and keeps rehearsal documents separate from your everyday Voxworks home. A custom `VOXWORKS_HOME` also gets a separate `rehearsal` subfolder. Check your organisation's rules before copying the release folder to a managed laptop.

## Rehearse a shared browser tab offline

This uses a recording that ships with the **0.3.0 release**. No real call, account, microphone or video service is needed. The sample plays aloud. For Pages, prepare Danish and English before disconnecting.

1. Open a new Dictate note. In **Meeting setup** enable **Language Pair** and save. Select **DA** on the recorder. Switch on **Speakers** and choose **System audio**.
2. Select **Open practice tab**. Leave the sample paused and return to Studio.
3. Press **Record**. In the browser picker select **Voxworks · Practice tab** and turn on **Share tab audio**. Share that tab alone.
4. Select **Play sample** there and return to Studio. Press **F8** in the pause after the Danish sentence. Watch **EN** light up, then wait for the English turn and press **Stop**. Select a speaker to filter their words and use **All** to return. Review the labels and language switches together.

The practice tab plays the same attributed FLEURS exercise as Soundcheck. This path records a real note and respects your normal retention settings. Soundcheck itself discards its test results. A successful practice run verifies browser sharing independently of any third-party player.

## Show speaker labels in one minute

Start with Voxworks 0.3.0 or a separate rehearsal workspace. Use an approved recording or two volunteers and made-up figures. Keep the projector on fictional content.

1. Choose **Dictate → Meeting setup → Language Pair**. Enable **Banking** and **IT & security**, save, then select **DA** and switch on **Speakers** below the recorder. Leave **Keep recordings** off.
2. With permission, record two voices. Ask one person to say “Vi gennemgår risikoen ved den nye betalingsløsning på fredag.” With Studio in focus outside the editor, press **F8**. Ask the other to say “The API review is still open. We have not approved the release.” Press **F8** again and have the first person return with “Vi venter på den sidste test.”
3. Watch for live words, a provisional label and the returning voice. Open a speaker name and give it a fictional name. Select that speaker’s time to find their contributions. If a label is wrong, correct it after Stop.
4. Open **Meeting review**. Check that the denial stays intact and leave it as **Excerpt only**. Make a separate note only after someone confirms the wording. Point out the active backend and the offline status.

For a remote demo, use a permitted video with two speakers. Open Studio and the video in one browser profile, choose **System audio**, share only the video tab with audio, and press Play. If a player error appears, test playback separately. [Speaker guide](SPEAKERS.md) in the source docs covers limitations and recovery.

## Open with a microphone-free demonstration

1. **Show the baseline.** Keep the laptop disconnected from external networks. Point out the six installed languages. Choose **Dictate → Meeting setup → Soundcheck → Play sample**. Two real people speak about AI, first in Danish and then in English. The sample plays aloud for about 20 seconds. The words appear as local WebAssembly processes the audio. The microphone stays off.
2. **Hand it to a colleague.** In **Read aloud**, select **Test microphone** and allow access. Read both lines below with a three-second pause. Select **Stop**. Compare the transcript with the script. The score is a word edit count for this short exercise. Neither example uses a dictionary, meeting names or a prewritten transcript as a recognition hint. Leaving Soundcheck discards the result.
3. **Make it relevant.** Return to **Meeting setup**, switch on **Language Pair** and choose **Banking** and **IT & security** for each language. Open **Pick from agenda or file** in the candidate. In 0.1.0 use **Danish + English** and **Pick from agenda**. Paste the fictional example below. Pick two or three terms, choose **Done**, then **Save**.
4. **Take a real note.** With permission, press **Record**. Ask a colleague to choose their own words. Pause between languages. Click **DA** or **EN** as the conversation changes. If you prefer automatic switching, select **Danish + English · Auto-switch · Beta** in Meeting setup before a new take. Stop, correct a project name if needed and use **Remember** to decide its scope. Inspect the result in **Correction lens**.
5. **Show why the wording matters.** Open **Meeting review** after stopping. Choose **Figures** or **Decision cues**. Read the full sentence and replay it if available. Select two excerpts and choose **Create note**. Reopen the original under **Documents**. No account is necessary for any step.

If you have only 30 seconds, do step 1. For a shorter mic test, speak in one language in Dictate and select it directly. In Read aloud, the score compares both lines and counts omissions.

## Read aloud

**Dansk**

Vi skal opdatere vores kreditpolitik for erhvervskunder inden næste kvartal.

**English**

Our security team is reviewing privileged access and identity management.

## Fictional agenda

```text
Project Nordlys · Mette Østergaard, Faisal Khan
KYC, realkreditlån, Azure DevOps, adgangsstyring
Next steps for the API gateway and payment reconciliation
```

## For a permitted Teams meeting

Choose **Mic + system audio**, use headphones and select the Teams tab with its audio in the share picker. On Windows the browser may also offer a window or the entire screen with audio. Full system sound can include notifications and other applications. Check both meters. Muting Teams leaves the Voxworks microphone active. Obtain participants' permission and follow bank policy. The recorder cannot notify participants. Use fictional information in demonstrations.

## Show the review without recording anyone

In a new **Dictate** document, paste the following fictional discussion. Explain that this part tests review, separately from live recognition.

```text
Vi har ikke godkendt ændringen på 2,75 procent.
We agreed to pilot the new API gateway in Aarhus.
Mette will send the updated risk assessment by Friday.
Hvem følger op på adgangen til Azure DevOps?
Vi afventer svar fra sikkerhedsteamet.
The first group includes 25 colleagues.
```

Open **Meeting review → Decision cues**. Point to *ikke* in the Danish line. No approval was given. Select that sentence, choose **Follow-ups** and add Mette’s sentence. Check **Selected → Create note**. You should see just those two sentences, in order. Pasted text has no recording and no invented timestamps.

Numbers, names and commitments always need a human check. In the speech tests, taking a little longer to identify the language helped Danish more than English. A short demo cannot predict performance on a real Teams call.

## Dansk introduktion

Skift sprog under **Settings** ved at vælge **Dansk** som brugerfladesprog. Vælg **Diktér → Mødeopsætning → Lydprøve → Afspil prøve**. Vis derefter **Dansk + engelsk** og **Vælg fra dagsorden eller fil** i den lokale prøveversion. Indsæt kun fiktive navne. I **Mødegennemgang** kan I vælge **Beslutningsord** og se, om det lille »ikke« er kommet med, før I vælger **Opret note**.

»Vi kører talegenkendelsen lokalt på en almindelig arbejdscomputer. Først lytter vi til to korte optagelser. Bagefter kan en af jer prøve med egne ord. Vi kan skifte mellem dansk og engelsk efter en pause, vælge fagudtryk til dagens møde og gennemgå rettelserne sammen. Vi skal stadig kontrollere navne, beløb og aftaler.«
