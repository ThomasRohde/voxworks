"""Independent confirmation of a fixed opening decision. No tuning.
Read only the pinned FLEURS train archive. Exclude all six-language
manifest IDs, including reserve, shared development and earlier exercises.
This private material never enters either application distribution.
"""
import argparse
import json
from pathlib import Path
import re
import tarfile
from provision import BASE, PROJECT, SHA, PROTOCOL, META, read, key, write_new

root = PROJECT / ".scratch/paired"
target = root / "northfresh"
locales = ("sv-SE", "nb-NO")
manifest = (root / "manifest.json").read_bytes()
prior = json.loads(manifest)
extra = (root / "north/manifest.json").read_bytes()
assert prior["protocol"] == SHA(META.read_bytes())
assert prior["citation"] == PROTOCOL["source"]
assert json.loads(extra)["manifest"] == SHA(manifest)
N = 160


def exclusions(earlier):
    reserved = {"1517"}
    seen = set()
    digests = set()
    names = set()
    for g in prior["groups"]:
        for r in g["records"]:
            reserved.add(str(r["id"]))
            digests.add(r["input"])
            seen.add(r["referenceHash"])
    for g in json.loads(extra)["groups"]:
        for r in g["records"]:
            reserved.add(str(r["prompt"]))
            seen.add(r["referenceHash"])
            digests.add(r["input"])
            names.add(r["source"])
    for label in [*PROTOCOL["languages"], "da-DK-train"]:
        for row in json.loads((earlier / "readers" / label / "samples.json").read_bytes()):
            reserved.add(str(row["sentence"]))
            names.add(row["filename"])
            digests.add(row["sha256"])
    for row in json.loads((PROJECT/"tests/speech/references.json").read_bytes()):
        names.add(row["source"])
        seen.add(SHA(row["expected"].encode()))
    return reserved, seen, digests, names


def prepare(locale, blocks, acquire):
    label = PROTOCOL["languages"][locale]
    reserved, seen, digests, names = blocks
    tsv = (root / "fleurs" / locale / "train.tsv").read_bytes()
    declared = next(g for g in prior["groups"] if g["locale"] == locale and g["group"] == "reserve")
    assert SHA(tsv) == declared["metadata"]
    choices = {}
    for text in tsv.decode().splitlines():
        row = text.split("\t")
        if len(row) < 3:
            continue
        prompt, name, reference = row[:3]
        if (prompt in reserved or name in names or SHA(reference.encode()) in seen or
                not re.fullmatch(r"\d+\.wav", name) or not key(reference)):
            continue
        choices[name] = (prompt, reference)
    available = len({v[0] for v in choices.values()})
    print(locale, "eligible prompts", available, flush=True)
    assert available >= N
    if not acquire:
        return
    folder = target / locale
    folder.mkdir(parents=True, exist_ok=True)
    normalized = set()
    records = []
    with read(f"{BASE}/{label}/audio/train.tar.gz") as response:
        with tarfile.open(fileobj=response, mode="r|gz", bufsize=128*1024) as archive:
            for e in archive:
                name = e.name.split("/")[-1]
                if not e.isfile() or name not in choices:
                    continue
                prompt, raw = choices[name]
                if prompt in reserved or key(raw) in normalized or name in names:
                    continue
                assert 44 < e.size <= 16_000_000
                audio = archive.extractfile(e).read()
                assert audio[:4] == b"RIFF" and audio[8:12] == b"WAVE" and len(audio) == e.size
                digest = SHA(audio)
                if digest in digests:
                    continue
                write_new(folder/name, audio)
                digests.add(digest)
                names.add(name)
                reserved.add(prompt)
                normalized.add(key(raw))
                records.append(dict(source=name, sha256=digest, id=prompt, expected=raw))
                if len(records) == N:
                    break
    assert len(records) == N
    body = dict(locale=locale, group="confirm", split="train", prior=SHA(manifest),
                dev=SHA(extra), metadata=SHA(tsv), source=PROTOCOL["source"], rows=records)
    binary = (json.dumps(body, ensure_ascii=False, sort_keys=True, indent=2)+"\n").encode()
    write_new(folder/"manifest.json", binary)
    print(locale, "fresh confirmation", len(records), SHA(binary), flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--acquire", action="store_true")
    p.add_argument("--speakers", type=Path, required=True)
    args = p.parse_args()
    blocks = exclusions(args.speakers)
    for locale in locales:
        prepare(locale, blocks, args.acquire)
