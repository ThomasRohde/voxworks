"""VoxConverse (Chung et al., Interspeech 2020) research evaluation only.
Use the authors' CC BY 4.0 audio archive and manual RTTM, never fetch a source video.
Only selected members are read. The local .scratch directory is excluded from distribution.
"""
from io import BytesIO, RawIOBase
from urllib.request import urlopen, Request
from pathlib import Path
from zipfile import ZipFile
from collections import Counter
import json
import wave
import time
import hashlib
import argparse

REV = '24bf60be297701cd7e4ef18550c6d390c1b87365'
RTTM = 'https://codeload.github.com/joonson/voxconverse/zip/' + REV
ROOT = 'https://mm.kaist.ac.kr/datasets/voxconverse/data/'
OUT = Path(__file__).resolve().parents[2] / '.scratch/speakers'


class RangeFile(RawIOBase):
    def __init__(self,url,length=None):
        self.url = url
        self.length = length
        if not length:
            with urlopen(Request(url,method='HEAD'),timeout=30) as f:
                self.length = int(f.headers['Content-Length'])
        self.pos = self.start = 0
        self.buf = b''

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = [0, self.pos, self.length][whence] + offset
        return self.pos

    def read(self, n=-1):
        end = self.length if n<0 else min(self.length,self.pos+n)
        if self.pos >= end:
            return b''
        if not (self.start <= self.pos and end <= self.start+len(self.buf)):
            left = max(0,self.pos-262144) if end==self.length else self.pos
            right = min(self.length,max(left+65536,end))
            if right-left > 40000000:
                raise ValueError('Unexpected member size')
            for retry in range(4):
                try:
                    with urlopen(Request(self.url,headers={'Range':f'bytes={left}-{right-1}'}),timeout=180) as f:
                        if f.status != 206 or not f.headers['Content-Range'].startswith(f'bytes {left}-'):
                            raise ValueError('Expected a verified range response')
                        self.buf = f.read(right-left)
                        if len(self.buf) != right-left:
                            raise ValueError('Incomplete data')
                        self.start = left
                        break
                except OSError:
                    if retry==3: raise
                    time.sleep(retry+2)
        data = self.buf[self.pos-self.start:end-self.start]
        self.pos=end
        return data


def prepare(split, labels, extra, long):
    dest = 'long' if long else 'confirm' if extra and split=='test' else split
    path=OUT/dest
    path.mkdir(parents=True,exist_ok=True)
    url=ROOT+f'voxconverse_{split}_wav.zip'
    with ZipFile(RangeFile(url)) as archive:
        files={Path(x).stem:x for x in archive.namelist() if x.endswith('.wav') and not Path(x).name.startswith('.')}
        print(split,len(files),'recordings',flush=True)
        picked=Counter()
        initial=1 if split=='dev' else 3
        count=3 if long else (2 if split=='dev' else 6) if extra else initial
        seen=Counter()
        for line in sorted(labels.namelist()):
            if f'/{split}/' not in line or not line.endswith('.rttm'):
                continue
            key=Path(line).stem
            if key not in files: continue
            raw=labels.read(line)
            turns=[]
            people={}
            durations=Counter()
            for item in raw.decode().strip().splitlines():
                row=item.split()
                start,duration=map(float,row[3:5])
                who=people.setdefault(row[7],str(len(people)))
                durations[who]+=duration
                turns.append(dict(speaker=who,start=start,end=round(start+duration,5)))
            k=len(people)
            if k not in (2,4,6) or picked[k]>=count or min(durations.values())<4: continue
            length=archive.getinfo(files[key]).file_size/32000
            if long:
                if k!=6 or not 300<length<=1201: continue
            elif not 75<=length<=300: continue
            seen[k]+=1
            if extra and seen[k]<=initial: continue
            name='vox-'+key
            meta_path=path/(name+'.json')
            audio_path=path/(name+'.pcm')
            if meta_path.exists() and audio_path.exists():
                prior=json.loads(meta_path.read_text('utf8'))
                if (prior.get('audio')==url and prior.get('member')==files[key] and
                        prior.get('rttmSha')==hashlib.sha256(raw).hexdigest() and
                        prior.get('sha256')==hashlib.sha256(audio_path.read_bytes()).hexdigest()):
                    picked[k]+=1
                    continue
            with wave.open(BytesIO(archive.read(files[key]))) as f:
                assert (f.getnchannels(),f.getsampwidth(),f.getframerate())==(1,2,16000)
                audio=f.readframes(f.getnframes())
            (path/(name+'.pcm')).write_bytes(audio)
            meta=dict(id=name,source='VoxConverse',split=dest,partition=split,audio=url,member=files[key],rttm=RTTM,
                seconds=len(audio)/32000,turns=turns,sha256=hashlib.sha256(audio).hexdigest(),
                rttmSha=hashlib.sha256(raw).hexdigest())
            (path/(name+'.json')).write_text(json.dumps(meta,indent=2)+'\n',encoding='utf-8')
            picked[k]+=1
            print(name,k,len(audio)/32000,meta['sha256'],flush=True)
            if sum(picked.values())==(count if long else 3*count):break
        print('Selection',split,picked,flush=True)
        assert picked


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group()
    group.add_argument('--extra', action='store_true', help='Extend dev and reserve subsequent test recordings for confirmation')
    group.add_argument('--long', action='store_true', help='Additional 5–20 minute six-person test recordings')
    args=parser.parse_args()
    with urlopen(RTTM,timeout=60) as f:
        labels=f.read(16000000)
    with ZipFile(BytesIO(labels)) as z:
        for split in (('test',) if args.long else ('dev','test')):
            prepare(split,z,args.extra,args.long)
