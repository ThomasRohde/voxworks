"""Independent preflight for extra Swedish/Norwegian acoustic development.
Restrict to the Google FLEURS dev archive. No training, test or validation
prompts. Local data only under .scratch. See docs/MATCHED.md for rights.
"""
import argparse
import json
from pathlib import Path
import re
import tarfile
from provision import BASE, PROJECT, SHA, PROTOCOL, META, read, key, write_new

root = PROJECT / ".scratch/paired"
target = root / "north"
manifest = (root/"manifest.json").read_bytes()
prior = json.loads(manifest)
assert prior["protocol"] == SHA(META.read_bytes())
assert prior["citation"] == PROTOCOL["source"]


def prepare(locale, earlier, acquire):
    label = PROTOCOL["languages"][locale]
    reserved = {"1517"}
    seen = set()
    digests = set()
    names = set()
    for group in prior["groups"]:
        for r in group["records"]:
            if group["locale"] == locale or group["group"]!="development":
                reserved.add(str(r["id"]))
            digests.add(r["input"])
            seen.add(r["referenceHash"])
    for row in json.loads((earlier/"readers"/locale/"samples.json").read_bytes()):
        reserved.add(str(row["sentence"]))
        names.add(row["filename"])
        digests.add(row["sha256"])
    for row in json.loads((PROJECT/"tests/speech/references.json").read_bytes()):
        names.add(row["source"])
        seen.add(SHA(row["expected"].encode()))
    tsv = (root/"fleurs"/locale/"dev.tsv").read_bytes()
    declared = next(g for g in prior["groups"] if g["locale"]==locale and g["group"]=="development")
    assert SHA(tsv)==declared["metadata"]
    choices = {}
    for record in tsv.decode().splitlines():
        row=record.split("\t")
        if len(row)<3:
            continue
        prompt, name, text=row[:3]
        if (prompt in reserved or name in names or SHA(text.encode()) in seen or
                not re.fullmatch(r"\d+\.wav",name) or not key(text)):
            continue
        choices[name]=(prompt,SHA(text.encode()),key(text))
    available=len({v[0] for v in choices.values()})
    print(label,"eligible",available,flush=True)
    if not acquire:
        return
    assert available>=24
    folder=target/locale
    folder.mkdir(parents=True,exist_ok=True)
    used=set()
    rows=[]
    with read(f"{BASE}/{label}/audio/dev.tar.gz") as response:
        with tarfile.open(fileobj=response,mode="r|gz",bufsize=128*1024) as archive:
            for e in archive:
                name=e.name.split("/")[-1]
                if not e.isfile() or name not in choices:
                    continue
                prompt,ref,original=choices[name]
                if prompt in reserved or original in used:
                    continue
                assert 44<e.size<=16_000_000
                audio=archive.extractfile(e).read()
                assert audio[:4]==b"RIFF" and audio[8:12]==b"WAVE" and len(audio)==e.size
                digest=SHA(audio)
                if digest in digests:
                    continue
                write_new(folder/name,audio)
                digests.add(digest)
                reserved.add(prompt)
                used.add(original)
                rows.append(dict(source=name,input=digest,prompt=prompt,referenceHash=ref))
                if len(rows)>=32:
                    break
    assert len(rows)>=24
    print(locale,"development",len(rows),flush=True)
    return dict(locale=locale,tsv=SHA(tsv),records=rows)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--acquire",action="store_true")
    p.add_argument("--speakers",type=Path,required=True)
    args=p.parse_args()
    groups=[prepare(l,args.speakers,args.acquire) for l in ("sv-SE","nb-NO")]
    if args.acquire:
        body=(json.dumps(dict(group="development",split="dev",manifest=SHA(manifest),
             source=PROTOCOL["source"],groups=groups),sort_keys=True,indent=2)+"\n").encode()
        write_new(target/"manifest.json",body)
        print("Extra development lock",SHA(body))
