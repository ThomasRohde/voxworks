"""Maintainer-only evaluation of public meeting speech, with no redistribution.

FT Speech by Kirkedal, Stepanović & Plank, hosted by the Alexandra Institute.
Terms: https://ftspeech.github.io/ and https://www.ft.dk/da/aktuelt/tv-fra-folketinget/deling-og-rettigheder
Use Python 3.13 with pyarrow 21.0.0. Neither is used by Voxworks.
"""
import hashlib
import io
import json
import re
import sys
import time
from pathlib import Path
from urllib.request import urlopen

REV = "e1b7096db63c7d996a8220b13780a547a88a9af0"
DATASET = "alexandrainst/ftspeech"
BASE = "https://huggingface.co/"
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".scratch/accuracy/da-DK"
# Independent from recognition results. Sample every fourth shard and include
# a mix of subject matter and general speech. Do not select by WER.
TOPICS = re.compile(
    r"finans|pengeinstitut|bank(?:en|er|erhverv|sektor)?\b|kredit|udlån|indlån|"
    r"\blån|rente|investering|regnskab|tilsyn|gæld|hvidvask|økonomi|betaling|"
    r"digital|it[- ]system|teknologi|datasikkerhed|persondata|cyber|digitalisering|"
    r"databeskyttelse|informationsteknologi|software|infrastruktur|risiko|erhvervsliv",
    re.IGNORECASE,
)


def get(url, limit):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=100) as response:
                data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Unexpected response size")
            return data
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2)


def main():
    if (ROOT / ".scratch/arrow").exists():
        sys.path.insert(0, str(ROOT / ".scratch/arrow"))
    import pyarrow.parquet as pq

    split = sys.argv[1] if len(sys.argv)>1 else "ft-test"
    offset = {"ft-test": 0, "ft-confirm": 2}[split]
    target = OUT / split
    target.mkdir(parents=True, exist_ok=True)
    tree = json.loads(get(f"{BASE}api/datasets/{DATASET}/tree/{REV}/data?limit=1000", 8_000_000))
    files = sorted((x for x in tree if x["path"].startswith("data/test_balanced-")),
                   key=lambda r: r["path"])
    assert len(files) == 24
    seen = set()
    if offset:
        seen.update(r["expected"] for r in json.loads((OUT / "ft-test/manifest.json").read_bytes()))
    rows = []
    for shard in files[offset::4]:
        body = get(f"{BASE}datasets/{DATASET}/resolve/{REV}/{shard['path']}", 95_000_000)
        assert hashlib.sha256(body).hexdigest() == shard["lfs"]["oid"]
        data = pq.ParquetFile(io.BytesIO(body)).read().to_pylist()
        used = {True: 0, False: 0}
        for row in data:
            text = row["sentence"].strip()
            key = row["utterance_id"]
            clip = row["audio"]["bytes"]
            if not clip or clip[:4] != b"RIFF":
                raise ValueError("Expected complete unmodified WAVE samples")
            if text in seen or not 8 <= len(text.split()) <= 60:
                continue
            topic = bool(TOPICS.search(text))
            if used[topic] >= (12 if topic else 4):
                continue
            used[topic] += 1
            seen.add(text)
            name = f"{len(rows) + 1}.wav"
            (target / name).write_bytes(clip)
            rows.append(dict(id=key, source=name, expected=text, topic=topic,
                             sha256=hashlib.sha256(clip).hexdigest()))
        print(shard["path"], used, flush=True)
    manifest = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (target / "manifest.json").write_bytes(manifest)
    print(len(rows), len({r["id"].split("_")[0] for r in rows}),
          hashlib.sha256(manifest).hexdigest(), flush=True)


if __name__ == "__main__":
    main()
