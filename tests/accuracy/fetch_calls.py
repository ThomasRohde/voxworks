"""Short public international call excerpts for maintainer evaluation only.

Earnings-22 by Rev, CC BY-SA 4.0. Transcoded, clipped and paired with the
aligned transcript. Do not copy this corpus into the application or its npm packages.
"""
import hashlib
import json
import subprocess
import sys
import wave
from pathlib import Path
from urllib.request import Request, urlopen

REV = "c05ab6fd8b4b627d123c922a22a39e993dd37635"
REPO = f"revdotcom/speech-datasets/{REV}/earnings22"
OUT = Path(__file__).resolve().parents[2] / ".scratch/accuracy/en-US"
# Country labels refer to the company ticker, not the speaker's origin.
SPLITS = {
    "calls-dev": ["4483733", "4482264", "4481221"],
    "calls-test": ["4483297", "4479741", "4479944", "4423872", "4483338", "4420696", "4483589"],
    "calls-confirm": ["4470595", "4448760", "4468715", "4480850", "4484146", "4483912", "4474955", "4467434"],
}


def collect(folder, key):
    dest = OUT / folder
    dest.mkdir(parents=True, exist_ok=True)
    text_url = f"https://raw.githubusercontent.com/{REPO}/transcripts/force_aligned_nlp_references/{key}.aligned.nlp"
    audio_url = f"https://media.githubusercontent.com/media/{REPO}/media/{key}.mp3"
    with urlopen(text_url, timeout=60) as f:
        rows = [s.split("|") for s in f.read().decode("utf-8").splitlines()[1:] if s]
    # Use the same window for every call. Include unaligned tokens between
    # aligned endpoints, otherwise difficult words disappear from the reference.
    start = next(i for i, row in enumerate(rows) if row[2] and float(row[2]) >= 90)
    end = next(i for i, row in enumerate(rows) if row[2] and float(row[2]) >= 180)
    left = round(16000 * float(rows[start][2]))
    right = round(16000 * float(rows[end][2]))
    expected = " ".join(row[0] for row in rows[start:end])
    if sum(bool(r[2]) for r in rows[start:end]) < .85 * (end - start):
        raise ValueError(f"Sparse timestamp coverage for {key}")
    if not expected or not 0 < left < right <= 190 * 16000:
        raise ValueError(f"Bad time alignment for {key}")
    with urlopen(Request(audio_url, headers={"Range": "bytes=0-5242879"}), timeout=80) as f:
        data = f.read(5242880)
    decoded = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-f", "mp3", "-i", "pipe:0",
         "-t", "190", "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1"],
        input=data, capture_output=True, check=True, timeout=45,
    ).stdout
    if len(decoded) < right * 2:
        raise ValueError(f"Short MP3 prefix for {key}")
    name = f"{key}.wav"
    with wave.open(str(dest / name), "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", "NONE"))
        w.writeframes(decoded[left * 2:right * 2])
    print(folder, key, len(expected.split()), flush=True)
    return dict(id=key, source=name, expected=expected, left=left, right=right,
                sha256=hashlib.sha256((dest / name).read_bytes()).hexdigest())


if __name__ == "__main__":
    for folder, keys in SPLITS.items():
        if len(sys.argv)>1 and folder not in sys.argv[1:]:
            continue
        manifest=[]
        for key in keys:
            try:
                manifest.append(collect(folder, key))
            except ValueError as exc:
                if "Sparse timestamp" not in str(exc):
                    raise
                print(exc, flush=True)
        (OUT / folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
