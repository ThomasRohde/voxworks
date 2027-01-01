"""Fetch only a fixed interval from CC BY 4.0 AMI meetings, keep outside source and releases.
AMI: Carletta et al. (2006). RTTM derived from manual 1.6.2 annotations by
Landini, Profant, Diez & Burget (VBx, 2021), BUTSpeechFIT AMI-diarization-setup.
Run from a research machine with Python 3.13, standard library only.
"""
import json
import hashlib
import argparse
import time
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.error import HTTPError

OUT = Path(__file__).resolve().parents[2] / '.scratch/speakers'
REF = '2509d8933721023fab4def2618aabd5c28eb82e9'
CORPUS = 'https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus'
LABELS = 'https://raw.githubusercontent.com/BUTSpeechFIT/AMI-diarization-setup/' + REF
# No selection by measured accuracy. No meeting series shared between development and test.
SPLITS = {'dev': ['ES2011a', 'TS3004b'], 'test': ['ES2004a', 'IS1009b', 'TS3003c', 'EN2002d']}
# Confirmation uses new clips from the original unseen test partition, with
# other sessions of the same series. Cross-check separately on new series from
# the published train partition. We never train on AMI but upstream models may.
EXTRA = {'dev': ['IS1008a', 'ES2011c', 'TS3004d'],
         'confirm': ['ES2004c', 'IS1009d', 'TS3003a', 'EN2002a'],
         'series': ['ES2002a', 'ES2003b', 'IS1000c', 'IS1001d', 'TS3005a', 'TS3006b']}
START, LENGTH = 60, 180


def get(url, limit, ranged=False):
    for attempt in range(4):
        try:
            headers = {'Range': f'bytes=0-{limit-1}'} if ranged else {}
            with urlopen(Request(url, headers=headers), timeout=65) as response:
                return response.read(limit)
        except OSError as exc:
            if attempt == 3 or (isinstance(exc,HTTPError) and 400<=exc.code<500 and exc.code != 429):
                raise
            print('Retrying',url,exc,flush=True)
            time.sleep(3*2**attempt)


def prepare(task):
    split, meeting, channel = task
    out = OUT / split
    out.mkdir(exist_ok=True, parents=True)
    name = f'ami-{meeting}-{channel}'
    partition = {'confirm': 'test', 'series': 'train'}.get(split,split)
    ref = f'{LABELS}/only_words/rttms/{partition}/{meeting}.rttm'
    audio = f'{CORPUS}/{meeting}/audio/{meeting}.{channel}.wav'
    existing = out/(name+'.json')
    pcmfile = out/(name+'.pcm')
    if existing.exists() and pcmfile.exists():
        saved=json.loads(existing.read_text(encoding='utf-8'))
        if (saved.get('rttm')==ref and saved.get('offset')==START and saved.get('seconds')==LENGTH and
                hashlib.sha256(pcmfile.read_bytes()).hexdigest()==saved.get('sha256')):
            return
    turns = []
    labels = {}
    raw = get(ref, 500000)
    for line in raw.decode().strip().splitlines():
        row = line.split()
        start = float(row[3]) - START
        end = start + float(row[4])
        if start >= LENGTH or end <= 0:
            continue
        who = labels.setdefault(row[7], str(len(labels)))
        turns.append(dict(start=round(max(0,start),4),end=round(min(LENGTH,end),4),speaker=who))
    data = get(audio, 65536 + 32000*(START+LENGTH), True)
    if data[:4] != b'RIFF' or data[20:28] != bytes.fromhex('01000100803e0000') or data[34:36]!=b'\x10\0':
        raise ValueError(f'Expected 16 kHz 16 bit mono PCM for {meeting}')
    first = data.index(b'data')+8+START*32000
    pcm = data[first:first+LENGTH*32000]
    assert len(pcm)==LENGTH*32000
    (out/(name+'.pcm')).write_bytes(pcm)
    meta = dict(id=name,source='AMI',lang='en',split=split,partition=partition,audio=audio,rttm=ref,offset=START,
                seconds=LENGTH,turns=turns,sha256=hashlib.sha256(pcm).hexdigest(),
                rttmSha=hashlib.sha256(raw).hexdigest())
    (out/(name+'.json')).write_text(json.dumps(meta,indent=2)+'\n',encoding='utf-8')
    print(name,len(labels),'speakers',len(turns),'segments',meta['sha256'],flush=True)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--extra',action='store_true',help='Extend dev and reserve additional series for out-of-sample checks')
    splits=EXTRA if parser.parse_args().extra else SPLITS
    errors=[]
    for s,ms in splits.items():
        for m in ms:
            for c in (['Mix-Headset','Array1-01'] if m in ('ES2011a','ES2004a') else ['Mix-Headset']):
                try:
                    prepare((s,m,c))
                except OSError as exc:
                    errors.append(m+' '+str(exc))
                    print('Failed',m,exc,flush=True)
    if errors: raise SystemExit(errors)
