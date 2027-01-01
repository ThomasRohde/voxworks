"""Acquire public test-only source sentences under CC BY 4.0 from Google
FLEURS, Conneau et al. 2022. Download only the beginning of each pinned
archive, using TSV metadata to select distinct readers for the controlled
Danish and English pairs. This is a maintainer task, never run by npm."""
from urllib.request import urlopen
from pathlib import Path
import hashlib
import json
import tarfile
import re
import time

REVISION='70bb2e84b976b7e960aa89f1c648e09c59f894dd'
BASE='https://huggingface.co/datasets/google/fleurs/resolve/'+REVISION+'/data/'
ROOT=Path(__file__).resolve().parents[2]
STORE=ROOT/'.scratch/speakers/readers'
EXCLUDE={x['source'] for x in json.loads((ROOT/'tests/speech/references.json').read_text('utf-8'))}


def get(url):
    for attempt in range(4):
        try:return urlopen(url,timeout=100)
        except OSError:
            if attempt==3:raise
            time.sleep(attempt+1)


def collect(lang,split='test'):
    url=BASE+lang.lower().replace('-','_')
    path=STORE/(lang if split=='test' else lang+'-'+split)
    path.mkdir(parents=True,exist_ok=True)
    with get(url+'/'+split+'.tsv') as doc:
        table=doc.read().decode('utf-8').splitlines()
    rows={r[1]:r for line in table if len(r:=line.split(chr(9)))==7}
    groups=['FEMALE'] if split=='train' else ['FEMALE','MALE'] if lang=='en-US' else ['ANY']
    chosen=[]
    with get(url+'/audio/'+split+'.tar.gz') as response, tarfile.open(mode='r|gz',fileobj=response,bufsize=128*1024) as stream:
        for entry in stream:
            name=Path(entry.name).name
            if (not entry.isfile() or not re.fullmatch(r'[0-9]+\.wav',name) or
                name in EXCLUDE or name not in rows or not 64000<entry.size<2500000):continue
            row=rows[name]
            which='ANY' if groups==['ANY'] else row[-1]
            if which not in groups or int(row[-2])<16000*9:continue
            if any(item['sentence']==row[0] for item in chosen):continue
            groups.remove(which)
            buf=stream.extractfile(entry).read()
            assert buf[:4]==b'RIFF' and buf[8:12]==b'WAVE'
            (path/name).write_bytes(buf)
            chosen.append(dict(filename=name,split=split,sentence=row[0],reference=row[2],sha256=hashlib.sha256(buf).hexdigest()))
            print(lang,name,row[-2],flush=True)
            if not groups:break
    if groups:raise RuntimeError('No matching reader')
    (path/'samples.json').write_text(json.dumps(chosen,indent=2,ensure_ascii=False)+'\n','utf-8')


if __name__=='__main__':
    for lang in ['da-DK','en-US','nb-NO','sv-SE','fi-FI','lt-LT']:collect(lang)
    # Danish test and dev contain only male readers. FLEURS has disjoint
    # speakers between train and test. No fitting uses this synthetic mix.
    collect('da-DK','train')
