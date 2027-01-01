"""Separate acquisition for the original Bokmål and Nynorsk references.

Origin: Norwegian National Library, Norwegian Parliament Speech Corpus,
https://www.nb.no/sbfil/talegjenkjenning/npsc/v2_0/NPSC-documentation_v2-0.pdf
CC0. Distribution: https://huggingface.co/datasets/NbAiLab/NPSC
Only the original human sentence_text is eligible. No translated targets.
Never import this tool from the product or the offline evaluator.
"""
import argparse
import hashlib
import io
import json
import re
import shutil
import subprocess
import tarfile
import time
import urllib.request
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / ".scratch/paired/npsc"
BASE = "https://huggingface.co/datasets/NbAiLab/NPSC"
API = "https://huggingface.co/api/datasets/NbAiLab/NPSC"
DATES = ("20170207", "20171122", "20171219", "20180530")
LOCALES = ("nb-NO", "nn-NO")
SHA = lambda data: hashlib.sha256(data).hexdigest()


def source(url):
    assert url == API or url.startswith(BASE + "/resolve/")
    for attempt in range(3):
        try:
            return urllib.request.urlopen(url, timeout=100)
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2**attempt)


def persist(file, payload):
    if file.exists():
        if file.read_bytes() != payload:
            raise ValueError(f"Existing output differs at {file.name}")
    else:
        with file.open("xb") as f:
            f.write(payload)


def meta(file, info):
    persist(file, (json.dumps(info, ensure_ascii=False, sort_keys=True, indent=2)+"\n").encode())


def revision(version):
    target = ROOT / "pin.json"
    if target.is_file():
        pin = json.loads(target.read_bytes())
        assert pin["url"] == BASE and (not version or version == pin["revision"])
        version = pin["revision"]
    if version is None:
        with source(API) as response:
            public = json.loads(response.read(4_000_000))
        assert not public.get("gated") and not public.get("private")
        assert public["id"].lower() == "nbailab/npsc"
        version = public["sha"]
    assert re.fullmatch(r"[a-f0-9]{40}", version)
    pin = dict(url=BASE, revision=version, license="CC0-1.0", dates=list(DATES),
               audio="16K_mp3", split="test", reference="sentence_text")
    meta(target, pin)
    return pin


def decode(mp3, ffmpeg):
    raw = subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "mp3",
                          "-protocol_whitelist", "pipe", "-i", "pipe:0",
                          "-threads", "1", "-ac", "1", "-ar", "16000",
                          "-t", "24", "-f", "s16le", "pipe:1"],
                         check=True, input=mp3, capture_output=True, timeout=15).stdout
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(16000)
        file.writeframes(raw)
    return out.getvalue(), len(raw)//2


def run(args):
    ROOT.mkdir(parents=True, exist_ok=True)
    pin = revision(args.revision)
    print("NPSC", pin["revision"], flush=True)
    ffmpeg = shutil.which(args.ffmpeg)
    if not ffmpeg:
        raise ValueError("Provide the path to the local FFmpeg executable")
    tool = subprocess.check_output([ffmpeg, "-version"], timeout=8).splitlines()[0].decode()
    rows = {k: [] for k in LOCALES}
    words = {k: 0 for k in LOCALES}
    names = {}
    seen = set()
    hashes = {}
    recordings = set()
    counts = {}
    # Existing Nynorsk smoke audio (and any overlapping annotation or
    # alternate channel) is ineligible. Keep a one-second guard on both sides.
    intervals = {}
    smoke = json.loads((Path(__file__).resolve().parents[2]/"tests/speech/references.json").read_bytes())
    for item in smoke:
        if item["lang"] not in LOCALES:
            continue
        key = re.fullmatch(r"(\d{8})-\d+_(\d+)_(\d+)\.mp3", item["source"])
        if key:
            day, start, end = key.groups()
            intervals.setdefault(day, []).append((max(0,int(start)-1000), int(end)+1000))
            seen.add(" ".join(re.findall(r"\w+", item["expected"].casefold())))
    assert intervals
    for locale in LOCALES:
        (ROOT/locale).mkdir(exist_ok=True)

    def complete(locale):
        return len(rows[locale]) >= 110 and words[locale] >= 2050

    url = f'{BASE}/resolve/{pin["revision"]}/data/test/'
    for day in DATES:
        if all(map(complete, LOCALES)):
            break
        with source(url+day+".json") as response:
            content = response.read(32_000_001)
        assert len(content) <= 32_000_000
        hashes[day] = SHA(content)
        records = {}
        for line in content.splitlines():
            if not line.strip():
                continue
            d = json.loads(line)
            if "path" not in d or not isinstance(d.get("sentence_text"), str):
                continue
            lang = str(d.get("sentence_language_code","")).lower()
            locale = next((k for k in LOCALES if k.lower() == lang), None)
            ref = d["sentence_text"].strip()
            length = int(d["end_time"])-int(d["start_time"])
            if not locale or complete(locale) or not 2000 <= length <= 20000:
                continue
            if len(ref.split())<4 or not isinstance(d.get("speaker_id"),int) or d["speaker_id"]<0:
                continue
            key = Path(d["path"]).name.removesuffix(".mp3").removesuffix(".wav")
            records[key] = (d, locale, ref)
        if not records:
            continue
        with source(url+day+"_16K_mp3.tar.gz") as response:
            with tarfile.open(fileobj=response, mode="r|*", bufsize=128*1024) as archive:
                for entry in archive:
                    if not entry.isfile() or not entry.name.endswith(".mp3"):
                        continue
                    key = Path(entry.name).name.removesuffix(".mp3").removesuffix(".wav")
                    if key not in records:
                        continue
                    d, locale, ref = records.pop(key)
                    if complete(locale):
                        if all(map(complete, LOCALES)):
                            break
                        continue
                    speaker = d["speaker_id"]
                    index = (locale, speaker)
                    normalized = " ".join(re.findall(r"\w+", ref.casefold()))
                    start, end = int(d["start_time"]),int(d["end_time"])
                    times = intervals.setdefault(day, [])
                    if normalized in seen or counts.get(index,0) >= 20 or any(start<b and end>a for a,b in times):
                        continue
                    assert 300 < entry.size <= 2_500_000
                    mp3 = archive.extractfile(entry).read()
                    out, frames = decode(mp3, ffmpeg)
                    if abs((end-start)/1000-frames/16000)>.5:
                        raise ValueError("Unexpected NPSC segment length")
                    fingerprint = SHA(out)
                    if fingerprint in recordings:
                        continue
                    refid = int(d["sentence_id"])
                    assert refid >= 0
                    dest = str(refid)+".wav"
                    persist(ROOT/locale/dest, out)
                    seen.add(normalized)
                    times.append((start,end))
                    recordings.add(fingerprint)
                    names.setdefault(speaker, len(names)+1)
                    counts[index] = counts.get(index,0)+1
                    rows[locale].append(dict(source=dest, speaker=names[speaker], expected=ref, sha256=fingerprint,
                        id=refid, mp3=SHA(mp3), frames=frames, day=day, startMs=start, endMs=end,
                        sentence_language_code=d["sentence_language_code"]))
                    words[locale] += len(normalized.split())
                print(day, {lang:(len(rows[lang]),words[lang]) for lang in LOCALES}, flush=True)
    for locale in LOCALES:
        data = dict(source=pin, metadata=hashes, ffmpeg=tool, locale=locale, split="test",
                    wordsEstimate=words[locale], rows=rows[locale], sufficient=complete(locale))
        target = ROOT/locale/"manifest.json"
        meta(target, data)
        print(locale,len(rows[locale]),words[locale],len({r["speaker"] for r in rows[locale]}),
              "speakers", SHA(target.read_bytes()))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--acquire", action="store_true", required=True)
    ap.add_argument("--revision")
    ap.add_argument("--ffmpeg", default="ffmpeg")
    run(ap.parse_args())
