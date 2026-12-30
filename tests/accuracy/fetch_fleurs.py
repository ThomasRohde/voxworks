"""Optional maintainer benchmark only. No installation or runtime hooks."""

import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path
from urllib.request import urlopen

REV = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
BASE = f"https://huggingface.co/datasets/google/fleurs/resolve/{REV}/data"
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".scratch" / "accuracy"
SMOKE = json.loads((ROOT / "tests/speech/references.json").read_text(encoding="utf-8"))


def collect(language, group, count):
    dest = OUT / language / group
    split = "test" if group=="confirm" else group
    dest.mkdir(parents=True, exist_ok=True)
    url = f"{BASE}/{language.lower().replace('-', '_')}"
    with urlopen(f"{url}/{split}.tsv", timeout=60) as f:
        rows = [s.split("\t") for s in f.read().decode("utf-8").splitlines()]
    meta = {r[1]: r for r in rows if len(r) >= 3}
    seen = {meta[s["source"]][0] for s in SMOKE
            if s["lang"] == language and s["source"] in meta}
    if group == "confirm":
        seen.update(r["id"] for r in json.loads((dest.parent / "test/manifest.json").read_bytes()))
    samples = []
    with urlopen(f"{url}/audio/{split}.tar.gz", timeout=120) as body:
        # Stop the stream as soon as we have the first N unique sentence IDs.
        # No archive-provided paths, permissions, symlinks or executables.
        with tarfile.open(fileobj=body, mode="r|gz", bufsize=1024 * 128) as tar:
            for entry in tar:
                name = entry.name.split("/")[-1]
                if not entry.isfile() or not re.fullmatch(r"[0-9]+\.wav", name) or name not in meta:
                    continue
                key, _, expected = meta[name][:3]
                if key in seen:
                    continue
                if not expected.strip() or not (44 < entry.size <= 16_000_000):
                    raise ValueError(f"Bad sample {name}")
                audio = tar.extractfile(entry).read()
                if audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
                    raise ValueError(f"Bad audio {name}")
                (dest / name).write_bytes(audio)
                seen.add(key)
                samples.append(dict(id=key, source=name, expected=expected,
                                    sha256=hashlib.sha256(audio).hexdigest()))
                if len(samples) == count:
                    break
    if len(samples) != count:
        raise ValueError(f"Found only {len(samples)} samples in {language}/{split}")
    manifest = json.dumps(samples, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (dest / "manifest.json").write_bytes(manifest)
    print(language, group, count, hashlib.sha256(manifest).hexdigest(), flush=True)


if __name__ == "__main__":
    for split, count in (("dev", 48), ("test", 128), ("confirm", 96)):
        for language in ("da-DK", "en-US"):
            if len(sys.argv) == 1 or split in sys.argv[1:]:
                collect(language, split, count)
