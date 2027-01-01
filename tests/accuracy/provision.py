"""Separate opt-in data preparation for the six-language, CPU-only comparison.

Only standard-library HTTPS and explicitly allowed FLEURS entries. No model or
application code runs here. Offline checks and measurements never import this
script. Training data is reserved for confirmation only, never mixed with test.
"""
import argparse
import hashlib
import json
import re
import tarfile
import time
import unicodedata
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
META = HERE / "protocol.json"
PROTOCOL = json.loads(META.read_bytes())
REV = PROTOCOL["source"]["revision"]
BASE = f"https://huggingface.co/datasets/google/fleurs/resolve/{REV}/data"
SHA = lambda data: hashlib.sha256(data).hexdigest()


def key(text):
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold()))


def read(url):
    if not url.startswith(BASE + "/"):
        raise ValueError(url)
    for attempt in range(3):
        try:
            return urllib.request.urlopen(url, timeout=100)
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2**attempt)


def write_new(path, contents):
    if path.exists():
        if contents != path.read_bytes():
            raise ValueError(f"Data changed, create a fresh output directory for {path.name}")
        return
    with path.open("xb") as f:
        f.write(contents)


def reserved(destination):
    # A translated development prompt cannot also become a validation
    # example in another locale. Assign it once on first use.
    taken = {}
    for lang in PROTOCOL["languages"]:
        for stage in ("development","validation"):
            path = destination / lang / stage / "manifest.json"
            if path.exists():
                for x in json.loads(path.read_bytes())["rows"]:
                    assert taken.setdefault(x["id"], stage) == stage
    return taken


def prepare(locale, groups, old, destination):
    base = BASE + "/" + PROTOCOL["languages"][locale]
    dest = destination / locale
    dest.mkdir(parents=True, exist_ok=True)
    partition = reserved(destination)
    exclusions = [
        row for row in json.loads((PROJECT/"tests/speech/references.json").read_bytes())
        if row["lang"][:2] == locale[:2] or (locale == "nb-NO" and row["lang"] == "nn-NO")
    ]
    # These are also the source recordings of the 0.2 controlled pairs,
    # combined-source soaks and derived quiet and overlapping mixtures.
    for readers in [locale]+(["da-DK-train"] if locale=="da-DK" else []):
        recordings = json.loads((old.parent/"speakers/readers"/readers/"samples.json").read_bytes())
        assert recordings
        for r in recordings:
            exclusions.append(dict(source=r["filename"],expected=r["reference"],
                                   id=r["sentence"],sha256=r["sha256"]))
    for split in ("dev", "test", "confirm"):
        path = old / locale / split / "manifest.json"
        if path.exists():
            exclusions.extend(json.loads(path.read_bytes()))
        elif locale in ("en-US", "da-DK"):
            # Earlier clean-up can remove the copies of the original
            # recordings. Use the retained audio and prompt digests in
            # the official historical report, then independently verify
            # the source-to-ID mapping against its pinned TSV below.
            evidence = old.parent.parent / "artifacts/accuracy" / f"{locale}-{split}-live.json"
            record = json.loads(evidence.read_bytes())
            assert split == "confirm" and len(record["results"]) == 96
            pin = {"da-DK":"5fe771c4aa9ba518926127cd1970891db799c68c05db209ae503185f9ca85a15",
                   "en-US":"5ef5c14190a67b1630fb03a50e3350524a9107a41b3d89e57c0eb7e5c1951d4a"}
            assert record["manifest"] == pin[locale]
            exclusions.extend(dict(id=v["id"],source=v["source"],sha256=v["sha256"],
                                   expected="",check_split="test") for v in record["results"])
    used_id = {str(r["id"]) for r in exclusions if "id" in r}
    used_text = {key(r["expected"]) for r in exclusions}
    used_sha = {r["sha256"] for r in exclusions if "sha256" in r}
    used_files = {r["source"] for r in exclusions}
    # Both original voices and every soundcheck derivative use this prompt.
    used_id.add("1517")
    used_files.update(["10598537490073721096.wav", "10885549230041454053.wav"])
    for group, rule in PROTOCOL["splits"].items():
        out = dest / group
        manifest = out / "manifest.json"
        if manifest.exists():
            done = json.loads(manifest.read_bytes())
            assert done["protocol"] == SHA(META.read_bytes())
            for row in done["rows"]:
                assert row["id"] not in used_id and row["sha256"] not in used_sha
                assert key(row["expected"]) not in used_text
                assert re.fullmatch(r"[0-9]+\.wav", row["source"])
                assert SHA((out/row["source"]).read_bytes()) == row["sha256"]
                used_id.add(row["id"])
                used_files.add(row["source"])
                used_text.add(key(row["expected"]))
                used_sha.add(row["sha256"])
            continue
        if group not in groups:
            continue
        if group == "validation" and not (dest/"development/manifest.json").is_file():
            raise ValueError("Create development before validation")
        split = rule["split"]
        out.mkdir(exist_ok=True)
        meta = dest / (split + ".tsv")
        if not meta.exists():
            with read(f"{base}/{split}.tsv") as response:
                raw = response.read(8000001)
            assert len(raw) <= 8000000
            write_new(meta, raw)
        raw = meta.read_bytes()
        rows = [r.split("\t") for r in raw.decode("utf8").splitlines()]
        lookup = {r[1]: r for r in rows if len(r) >= 3 and re.fullmatch(r"[0-9]+\.wav",r[1])}
        assert len(lookup) >= 20
        for prev in exclusions:
            if prev.get("check_split") == split:
                ref = lookup[prev["source"]]
                assert ref[0] == str(prev["id"])
                used_text.add(key(ref[2]))
        used_id.update(r[0] for source,r in lookup.items() if source in used_files or key(r[2]) in used_text)
        samples = []
        total = 0
        with read(f"{base}/audio/{split}.tar.gz") as response:
            with tarfile.open(fileobj=response, mode="r|gz", bufsize=128*1024) as archive:
                for entry in archive:
                    name = entry.name.split("/")[-1]
                    if not entry.isfile() or name not in lookup or name in used_files:
                        continue
                    prompt, _, expected = lookup[name][:3]
                    if split == "dev" and partition.get(prompt, group) != group:
                        continue
                    normalized = key(expected)
                    if prompt in used_id or normalized in used_text or not normalized:
                        continue
                    if not (44 < entry.size <= 16_000_000):
                        raise ValueError("Unexpected entry size")
                    audio = archive.extractfile(entry).read()
                    if audio[:4] != b"RIFF" or audio[8:12] != b"WAVE" or len(audio)!=entry.size:
                        raise ValueError("Invalid WAVE")
                    digest = SHA(audio)
                    if digest in used_sha:
                        continue
                    write_new(out / name, audio)
                    used_id.add(prompt)
                    if split == "dev":
                        partition[prompt] = group
                    used_files.add(name)
                    used_text.add(normalized)
                    used_sha.add(digest)
                    samples.append(dict(id=prompt, source=name, expected=expected, sha256=digest))
                    total += len(normalized.split())
                    if len(samples) >= rule["min"] and total >= rule.get("minWords",0):
                        break
        enough = len(samples)>=rule["min"] and total>=rule.get("minWords",0)
        data = dict(protocol=SHA(META.read_bytes()), source=PROTOCOL["source"], locale=locale, split=split,
                    group=group, metadata=SHA(raw), sufficient=enough, wordsEstimate=total, rows=samples)
        write_new(manifest, (json.dumps(data,ensure_ascii=False,separators=(",",":"))+"\n").encode())
        print(locale,group,len(samples),total,"OK" if enough else "COVERAGE GAP",SHA(manifest.read_bytes()),flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--acquire", action="store_true", required=True)
    ap.add_argument("--locale", choices=list(PROTOCOL["languages"]), action="append")
    ap.add_argument("--group", choices=list(PROTOCOL["splits"]), action="append")
    ap.add_argument("--earlier", type=Path, required=True)
    args = ap.parse_args()
    for lang in (args.locale or PROTOCOL["languages"]):
        prepare(lang, args.group or ["development","validation","evaluation"],
                args.earlier.resolve(strict=True), PROJECT / ".scratch/paired/fleurs")
