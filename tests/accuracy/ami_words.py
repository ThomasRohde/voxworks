"""Attach AMI manual words to the already provisioned 180 second clips.
Meeting IDs, participant codes and spoken text stay in private scratch.
Carletta et al. AMI Meeting Corpus, manual annotations release 1.6.2.
https://groups.inf.ed.ac.uk/ami/corpus/license.shtml (CC BY 4.0)
https://groups.inf.ed.ac.uk/ami/download/
"""
import argparse
import hashlib
import io
import json
import re
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parents[2] / ".scratch/paired/ami"
ANNOTATIONS = "https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip"
SHA = lambda x: hashlib.sha256(x).hexdigest()


def records(labels, clip):
    meeting = clip["id"].split("-")[1]
    assert re.fullmatch(r"[A-Z]{2}\d{4}[a-z]", meeting)
    at = float(clip["offset"])
    until = at + float(clip["seconds"])
    assert (at,until) == (60,240)
    words = []
    digests = []
    for member in sorted(labels.namelist()):
        if not re.fullmatch(r"(?:.*/)?words/"+meeting+r"\.[A-Z]\.words\.xml", member):
            continue
        assert labels.getinfo(member).file_size < 4_000_000
        buf = labels.read(member)
        if b"<!ENTITY" in buf.upper():
            raise ValueError("Unexpected XML declarations")
        speaker = len(digests)
        digests.append(SHA(buf))
        for item in ET.fromstring(buf).iter():
            if item.tag.split("}")[-1] != "w":
                continue
            if not {"starttime","endtime"} <= set(item.attrib):
                continue
            start = float(item.attrib["starttime"])
            end = float(item.attrib["endtime"])
            token = (item.text or "").strip()
            if token and any(c.isalnum() for c in token) and at <= (start+end)/2 < until:
                words.append(dict(start=max(0,start-at),end=min(end,until)-at,who=speaker,word=token))
    if len(digests)<2 or len(words)<20:
        raise ValueError(f"No usable AMI annotation for {meeting}")
    words.sort(key=lambda w:(w["start"],w["end"],w["who"]))
    return dict(id=clip["id"],split=clip["split"],seconds=clip["seconds"],sha256=clip["sha256"],
                xml=digests,rttm=clip["rttmSha"],words=words)


def run(args):
    with urllib.request.urlopen(ANNOTATIONS,timeout=120) as response:
        payload = response.read(32_000_001)
    assert len(payload) <= 32_000_000
    if args.sha256 and SHA(payload)!=args.sha256:
        raise ValueError("AMI annotation digest changed")
    result = dict(license="CC-BY-4.0",revision="1.6.2",source=ANNOTATIONS,
                  digest=SHA(payload),rows=[])
    with zipfile.ZipFile(io.BytesIO(payload)) as labels:
        assert len(labels.namelist())<100_000
        for group in ("dev","test","confirm","series"):
            for path in sorted((args.speakers/group).glob("ami-*-Mix-Headset.json")):
                clip = json.loads(path.read_bytes())
                assert clip["split"]==group and clip["source"]=="AMI"
                assert SHA(path.with_suffix(".pcm").read_bytes())==clip["sha256"]
                result["rows"].append(records(labels,clip))
    assert len(result["rows"])>0
    HERE.mkdir(parents=True,exist_ok=True)
    data = (json.dumps(result,ensure_ascii=False,sort_keys=True)+"\n").encode()
    dest = HERE/"manifest.json"
    if dest.exists():
        assert dest.read_bytes()==data
    else:
        with dest.open("xb") as f:
            f.write(data)
    print("AMI",len(result["rows"]),"clips",SHA(payload),SHA(data))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--acquire",action="store_true",required=True)
    ap.add_argument("--speakers",type=Path,required=True)
    ap.add_argument("--sha256")
    run(ap.parse_args())
