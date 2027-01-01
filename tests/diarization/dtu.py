"""Sørensen, Fereczkowski & MacDonald, DTU (2018), doi:10.5281/zenodo.1204951.
CC BY 4.0. Maintainer evaluation only. Public, consented two-mic conversations.
Slice, resample, mix and score separately from human annotations. Silero on
isolated channels supplies proxy activity labels, never inputs to Voxworks.
"""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from urllib.request import urlopen
import gzip
import hashlib
import json
import numpy as np
import onnxruntime as ort
from scipy.signal import resample_poly
import soundfile as sf
from vox import RangeFile

ROOT = Path(__file__).resolve().parents[2]
BASE = 'https://zenodo.org/records/1204951/files/'
FILE = 'Recordings_2channel_22050Hz_16bit.zip'
SIZE = 3210753048
STORE = ROOT/'.scratch/speakers'
OUT = STORE/'dtu'
START = 30
LENGTH = 90
RATE = 16000
SESSION = ort.SessionOptions()
SESSION.intra_op_num_threads = 1
VAD = ROOT/'packages/voxworks-engine/silero_vad.onnx.gz'
pin = json.loads((ROOT/'shared/assets.json').read_text('utf8'))['files'][VAD.name]['sha256']
digest = lambda b: hashlib.sha256(b).hexdigest()
assert digest(VAD.read_bytes()) == pin
net = ort.InferenceSession(gzip.decompress(VAD.read_bytes()), SESSION, providers=['CPUExecutionProvider'])


def activity(speech, speaker):
    # Process each original close-mic track independently. This cannot tell
    # us how a human would annotate breaths, laughter or very short replies.
    samples = np.pad(speech, (64, 512))
    state = np.zeros((2, 1, 128), dtype=np.float32)
    rows = []
    left, right = None, None
    for i in range(0, len(speech), 512):
        probability, state = net.run(None, {'input': samples[i:i+576][None, :], 'state': state,
                                            'sr': np.array(RATE, dtype=np.int64)})
        p = float(probability[0, 0])
        if p >= .5 and left is None:
            left = i
        if left is not None and p >= .35:
            right = min(i+512, len(speech))
        if left is not None and (i+512 >= len(speech) or i+512-right >= .16*RATE):
            if right-left >= .096*RATE:
                rows.append(dict(start=max(0, left/RATE-.032), end=min(len(speech)/RATE, right/RATE+.032),
                                 speaker=str(speaker)))
            left, right = None, None
    return rows


def process(z, member, name):
    item = z.getinfo(member)
    path = OUT/(name+'.pcm')
    record = OUT/(name+'.json')
    if path.exists() and record.exists():
        ref = json.loads(record.read_text('utf8'))
        if (ref.get('member') == member and ref.get('crc32') == item.CRC and ref.get('silero') == pin
                and ref.get('method') == digest(Path(__file__).read_bytes().replace(b'\r\n', b'\n'))
                and digest(path.read_bytes()) == ref['sha256']):
            return path.read_bytes(), ref
    raw = z.read(item)
    with sf.SoundFile(BytesIO(raw)) as f:
        assert (f.channels, f.samplerate, f.subtype) == (2, 22050, 'PCM_16')
        f.seek(START*22050)
        audio = f.read(LENGTH*22050, dtype='float32')
    assert len(audio) > 30*22050
    two = resample_poly(audio, 320, 441, axis=0)
    # A single common gain keeps the microphone balance intact.
    gain = min(.9/np.max(np.abs(two)), 8.)
    turns = sorted(activity(two[:, 0]*gain, 0)+activity(two[:, 1]*gain, 1), key=lambda r: r['start'])
    mono = two.mean(axis=1)*gain
    data = np.rint(mono.clip(-1, 1)*32767).astype('<i2').tobytes()
    meta = dict(id=name, source='DTU isolated-channel proxy', split='dtu', member=member,
                crc32=item.CRC, archive=BASE+FILE, offset=START, seconds=len(mono)/RATE, sha256=digest(data),
                silero=pin, wav=digest(raw), method=digest(Path(__file__).read_bytes().replace(b'\r\n', b'\n')),
                turns=turns)
    path.write_bytes(data)
    record.write_text(json.dumps(meta, indent=2)+'\n', 'utf8')
    print(name, meta['seconds'], 'seconds', len(turns), 'proxy turns', meta['sha256'], flush=True)
    return data, meta


def join(pair, condition, parts):
    # Construct a single shared source. Include a short break, retain both
    # per-channel identities across conditions as an explicit assumption.
    source = b''
    turns = []
    for data, ref in parts:
        if source:
            source += bytes(RATE*2)
        offset = len(source)/(RATE*2)
        turns.extend(dict(start=t['start']+offset, end=t['end']+offset, speaker=t['speaker']) for t in ref['turns'])
        source += data
    name = f'dtu-{pair}-{condition}-switch'
    meta = dict(id=name, source='DTU joined channel proxy', split='bilingual', seconds=len(source)/(2*RATE),
                parts=[ref['id'] for _, ref in parts], sha256=digest(source), turns=turns)
    folder = STORE/'bilingual'
    folder.mkdir(exist_ok=True, parents=True)
    (folder/(name+'.pcm')).write_bytes(source)
    (folder/(name+'.json')).write_text(json.dumps(meta, indent=2)+'\n', 'utf8')


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True, parents=True)
    # This record excludes the conversations for which speakers withheld consent.
    with urlopen(BASE+'readme.txt?download=1', timeout=95) as f:
        assert digest(f.read(8000)) == 'cdafbcc7a6b11ffaaa630d031eb81af590bd9153b06d3e06885577ee438e7911'
    with ZipFile(RangeFile(BASE+FILE+'?download=1', SIZE)) as z:
        for i in range(1, 5):
            for condition in ['quiet', 'noise']:
                items = [process(z, f'pair{i}/pair{i}_{lang}-{condition}_rep1.wav', f'dtu-{i}-{condition}-{loc}')
                         for lang, loc in [('L1', 'da'), ('L2', 'en')]]
                join(i, condition, items if i % 2 else items[::-1])
