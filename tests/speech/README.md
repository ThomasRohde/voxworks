# Test-only speech excerpts

See references.json for the exact source clip names, written references and local filenames. These files are excluded from both distributions.

* Danish, Finnish, Swedish, Lithuanian, Bokmål and English come from [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) test split by Conneau et al. (2022), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Text derives from FLoRes-101. The source folder is the lowercased locale with an underscore. Audio was converted from the float WAV in audio/test.tar.gz to mono signed 16-bit PCM, 16 kHz. References come from test.tsv.
* The Nynorsk clip is sentence 7638, parliamentary session of 2017-02-07, [Norwegian Parliamentary Speech Corpus](https://huggingface.co/datasets/NbAiLab/NPSC/tree/e906435cc445e38961d86f3ebf53a7b38603b903/data/test), Norwegian Language Bank, National Library of Norway, CC0 sound and transcription, dataset curation by NbAiLab (de la Rosa et al., [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)). The 16K MP3 was decoded to the same PCM format. Nynorsk is the reference orthography.

These very small samples exercise the engine and are not an estimate of field accuracy. No speaker endorsement is implied.
