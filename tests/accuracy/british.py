"""Independent maintainer-only OpenSLR 83 UK English evaluation inputs.

Source https://www.openslr.org/83/ (Demirsahin et al., LREC 2020).
Creative Commons Attribution-ShareAlike 4.0. Preserve the licence and
credits. No research file belongs in the runtime, npm packages or demo.
Run --metadata first, then --acquire. Use unmodified archive members.
"""
import argparse
import hashlib
import io
import json
import re
import time
import urllib.request
import zipfile
from pathlib import Path

TARGET = Path(__file__).resolve().parents[2] / ".scratch/paired/british"
INDEX = "line_index_all.csv"
FILES = (INDEX, "LICENSE", "dialect_info.txt")
BASE = "https://openslr.elda.org/resources/83/"
REGIONS = ("midlands", "northern", "scottish", "southern", "welsh")
ARCHIVES = [region + "_english_" + group + ".zip"
            for region in REGIONS for group in ("female", "male")]


def fingerprint(data):
    return hashlib.sha256(data).hexdigest()


def persist(file, data):
    if file.exists():
        if fingerprint(file.read_bytes()) != fingerprint(data):
            raise ValueError(f"Existing pinned file changed {file.name}")
    else:
        with file.open("xb") as out:
            out.write(data)


def log(file, obj):
    persist(file, (json.dumps(obj, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode())


def read_remote(name, limit, start=None, end=None):
    if name not in FILES and name not in ARCHIVES:
        raise ValueError("Unrecognised source")
    headers = {"Accept-Encoding": "identity"}
    if start is not None:
        assert end is not None and 0 <= start <= end and end-start < limit
        headers["Range"] = f"bytes={start}-{end}"
    for attempt in range(3):
        try:
            request = urllib.request.Request(BASE + name, headers=headers)
            with urllib.request.urlopen(request, timeout=60) as r:
                if not r.url.startswith(BASE):
                    raise ValueError("Unexpected data host")
                size = 0
                if start is not None:
                    match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", r.getheader("Content-Range", ""))
                    if r.status != 206 or not match or [start,end] != list(map(int,match.groups()[:2])):
                        raise ValueError("Server did not return the requested OpenSLR archive range")
                    size = int(match[3])
                    assert size > end
                body = r.read(limit+1)
                if len(body)>limit or (start is not None and len(body)!=end-start+1):
                    raise ValueError("Unexpected content length")
                return body, size
        except OSError:
            if attempt==2:
                raise
            time.sleep(2**attempt)


def metadata():
    TARGET.mkdir(parents=True,exist_ok=True)
    sources={}
    for name in FILES:
        path=TARGET/name
        data=path.read_bytes() if path.exists() else read_remote(name, 3_000_000)[0]
        if b"<html" in data[:1024].lower() or len(data)<500:
            raise ValueError(name)
        if name=="LICENSE":
            assert b"Attribution-ShareAlike 4.0" in data
        persist(path,data)
        sources[name]=fingerprint(data)
        print(name,len(data),sources[name],flush=True)
    log(TARGET/"source.json",dict(id="OpenSLR/83",url="https://www.openslr.org/83/",
        mirror=BASE,license="CC-BY-SA-4.0",revision=sources[INDEX],files=sources,
        credit="Demirsahin et al., Open-source Multi-speaker Corpora of the English Accents in the British Isles, LREC 2020"))


class PublicArchive(io.RawIOBase):
    """Ask the public mirror for just the index and selected members."""
    def __init__(self,name):
        super().__init__()
        self.name=name
        _,self.size=read_remote(name,1,0,0)
        self.position=0
        self.offset=-1
        self.buf=b""
        self.total=0

    def seekable(self):
        return True

    def readable(self):
        return True

    def seek(self,offset,whence=0):
        pos=[0,self.position,self.size][whence]+offset
        if pos<0:
            raise ValueError("Seek before start")
        self.position=pos
        return pos

    def tell(self):
        return self.position

    def read(self,n=-1):
        if self.position>=self.size or n==0:
            return b""
        count=min(self.size-self.position,n) if n>=0 else self.size-self.position
        if count>6_000_000:
            raise ValueError("Oversize member or central directory")
        j=self.position-self.offset
        if not (0<=j and j+count<=len(self.buf)):
            self.offset=self.position
            end=min(self.size,self.offset+max(count,512*1024))
            self.buf,length=read_remote(self.name,6_000_000,self.offset,end-1)
            assert self.size==length
            self.total+=len(self.buf)
            j=0
        result=self.buf[j:j+count]
        self.position+=len(result)
        return result


def catalogue(archive):
    with PublicArchive(archive) as source:
        with zipfile.ZipFile(source) as handle:
            infos=[i for i in handle.infolist() if not i.is_dir() and
                   not i.filename.startswith("__MACOSX/") and i.filename.lower().endswith(".wav")]
            assert infos and all(i.file_size<=6_000_000 and i.compress_size<=6_000_000 for i in infos)
            assert len({Path(i.filename).name for i in infos})==len(infos)
            print(archive,source.size,len(infos),Path(infos[0].filename).name,flush=True)
            return infos


def entries():
    metadata()
    signature = fingerprint((TARGET/INDEX).read_bytes())
    assert signature == "c4edc0328629278b1ba4288eec8615ba2bdff43137c88823629a56171a404da3"
    raw = (TARGET/INDEX).read_text(encoding="utf-8-sig").splitlines()
    assert len(raw) == 17877
    prompts, unique = set(), set()
    for archive in ARCHIVES:
        region, _, group = archive.removesuffix(".zip").split("_")
        prefix = region[:2]+group[0]
        slots = {}
        for record in raw:
            prompt, key, words = (s.strip() for s in record.split(",",2))
            if not key.startswith(prefix+"_"):
                continue
            assert re.fullmatch(r"[a-z]{3}_\d+_\d+",key)
            if not 11<=len(words.split())<=27:
                continue
            # This is a conservative grouping by FileID prefix, not a
            # verified participant identity. No reference enters the product.
            pseudonym=key.rsplit("_",1)[0]
            slots.setdefault(pseudonym,[]).append((prompt,key,words))
        assert slots
        for items in slots.values():
            items.sort(key=lambda t:fingerprint(("UK-2026-"+t[1]).encode()))
        chosen={}
        while slots and len(chosen)<18:
            for pseudonym in sorted(slots,key=lambda x:fingerprint(x.encode())):
                items=slots[pseudonym]
                while items:
                    prompt, key, text=items.pop()
                    normal=" ".join(re.findall(r"\w+",text.casefold()))
                    if prompt in prompts or normal in unique:
                        continue
                    assert key not in chosen
                    prompts.add(prompt)
                    unique.add(normal)
                    chosen[key]=dict(reference=prompt,expected=text,region=region,
                                     group=fingerprint(pseudonym.encode())[:16])
                    break
                if not items:
                    del slots[pseudonym]
                if len(chosen)==18:
                    break
        assert len(chosen)==18
        yield archive,chosen


def acquire():
    import binascii
    directory=TARGET/"en-GB"
    directory.mkdir(exist_ok=True,parents=True)
    records, catalogues = [], {}
    seen=set()
    for archive,chosen in entries():
        with PublicArchive(archive) as source, zipfile.ZipFile(source) as handle:
            files={Path(i.filename).stem:i for i in handle.infolist()
                   if not i.is_dir() and not i.filename.startswith("__MACOSX/")
                   and i.filename.lower().endswith(".wav")}
            assert set(chosen)<=set(files)
            manifest=[(i.filename,i.CRC,i.compress_size,i.file_size) for i in files.values()]
            catalogues[archive]=dict(bytes=source.size,sha256=fingerprint(json.dumps(manifest).encode()))
            for key,detail in sorted(chosen.items(),key=lambda z:files[z[0]].header_offset):
                info=files[key]
                assert 8000<info.file_size<=5_000_000 and 0<info.compress_size<=5_000_000
                slot=str(len(records)+1)+".wav"
                dest=directory/slot
                if dest.exists():
                    data=dest.read_bytes()
                else:
                    source.seek(info.header_offset)
                    source.read(info.compress_size+1024)
                    # ZipFile verifies each member CRC. Never extract paths.
                    data=handle.read(info)
                assert data[:4]==b"RIFF" and data[8:12]==b"WAVE"
                assert len(data)==info.file_size and binascii.crc32(data)==info.CRC
                digest=fingerprint(data)
                assert digest not in seen
                seen.add(digest)
                persist(dest,data)
                records.append(dict(source=slot,sha256=digest,archive=archive,
                                    member=fingerprint(key.encode()),crc32=info.CRC,**detail))
            print(archive,len(chosen),source.total,flush=True)
    assert len(records)==180
    output=dict(source=json.loads((TARGET/"source.json").read_bytes()),archives=catalogues,rows=records,
                copyright="Copyright 2018 and 2019 Google, Inc.")
    log(directory/"manifest.json",output)
    print("Recordings",len(records),"FileID groups",len({r["group"] for r in records}),
          "words",sum(len(r["expected"].split()) for r in records))


if __name__=="__main__":
    p=argparse.ArgumentParser()
    option=p.add_mutually_exclusive_group(required=True)
    option.add_argument("--metadata",action="store_true")
    option.add_argument("--index",action="store_true")
    option.add_argument("--acquire",action="store_true")
    args=p.parse_args()
    if args.acquire:
        acquire()
    else:
        metadata()
    if args.index:
        catalogue(ARCHIVES[0])
