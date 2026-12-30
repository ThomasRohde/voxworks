# Studio design notes

The page is a work surface. Controls stay in reach when a long note scrolls.

| Surface | Colour | Purpose |
| --- | --- | --- |
| Paper | #fcfbf8 | Main light canvas |
| Porcelain | #efefea | Recessed navigation |
| Carbon | #202322 | Recorder housing and ink |
| Slate | #626762 | Secondary labels |
| Signal | #ff5425 | Recording key, active level, brand |
| Pine | #27634c | On-device status |

Use IBM Plex Sans for controls, Source Serif 4 for prose and IBM Plex Mono for counters. Left align text and centre the width-limited page and transport within the workspace.

![Dictate at laptop resolution with the writing surface above the recorder](screenshots/studio.png)

The recording deck combines calibration marks with real signal history. The same deck follows the speaker through interviews and debriefs. On narrow screens the rail becomes a dismissible drawer. Focus mode removes the rail and secondary actions. The meter stays still until the microphone receives audio.

![Saydraw sequence of the events reflected in the recorder and document](diagrams/speech.svg)

The [editable sequence](diagrams/speech.dd) shows which events update the text. [Compare the live capture](screenshots/streaming.png) with [the correction lens](screenshots/lens.png).

## International meetings

The [meeting setup panel](screenshots/vocab-setup.png) keeps permanent profile choices apart from names for one recording. [The agenda picker](screenshots/vocab-agenda.png) shows suggestions as buttons. It never silently selects attendees. The [live recorder](screenshots/vocab-live-mobile.png) keeps DA, EN and Auto within reach. [Soundcheck](screenshots/soundcheck.png) exercises the recognizer without changing the open document.

The [meeting review](screenshots/meeting-review.png) shows complete excerpts and a count by filter, including negations and questions. A timestamp becomes a play button only when the matching audio is present. Selection stays in source order across filters. At [360 pixels](screenshots/meeting-review-mobile.png) the filter buttons wrap so their text stays legible.
