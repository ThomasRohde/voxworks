"""Make synthetic schedules from permitted, held-out readings or installed
Windows voices. This is separate from the human-annotated conversation test.
Files stay in .scratch. No speaker vectors or audio go into published reports.
"""
from pathlib import Path
import hashlib
import json
import math
import subprocess
import numpy as np
from scipy.signal import resample_poly
import soundfile as sf

RATE = 16000
ROOT = Path(__file__).resolve().parents[2] / '.scratch' / 'speakers'
OUT = ROOT / 'mix'


def read(path, digest):
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
    pcm, sr = sf.read(path, dtype='float32')
    if pcm.ndim != 1:
        pcm = pcm.mean(1)
    if sr != RATE:
        g = math.gcd(RATE, sr)
        pcm = resample_poly(pcm, RATE//g, sr//g)
    # Trim edges by 10-ms RMS relative to peak. Unannotated within-sentence
    # breaths and pauses remain part of the scheduled talker's interval.
    blocks = pcm[:len(pcm)//160*160].reshape(-1, 160)
    rms = np.sqrt(np.mean(blocks**2, axis=1))
    active = np.flatnonzero(rms > rms.max() * .025)
    pcm = pcm[active[0]*160:(active[-1]+1)*160]
    return pcm * (.43 / np.abs(pcm).max())


def try_opus(data):
    def ff(buf, options):
        return subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', *options, 'pipe:1'],
                              input=buf, check=True, stdout=subprocess.PIPE).stdout
    raw = ['-ar', '16000', '-ac', '1', '-f', 's16le']
    coded = ff(data, [*raw, '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '18k',
                      '-application', 'voip', '-f', 'ogg'])
    decoded = ff(coded, ['-i', 'pipe:0', *raw])
    assert len(decoded) == len(data), 'Codec delay must be trimmed by Ogg'
    return decoded


def case(name, events, source, opus=False, duration=0):
    end = max((i + len(x) for i, _, x in events), default=0)
    audio = np.zeros(max(duration*RATE, end+RATE), dtype='float32')
    turns = []
    for i, speaker, clip in events:
        audio[i:i+len(clip)] += clip
        turns.append(dict(start=i/RATE, end=(i+len(clip))/RATE, speaker=str(speaker)))
    data = np.rint(audio.clip(-1, 1)*32767).astype('<i2').tobytes()
    if opus:
        data = try_opus(data)
    meta = dict(id=name, source=source, split='mix', seconds=len(audio)/RATE, turns=turns,
                sha256=hashlib.sha256(data).hexdigest(), codec='Opus 18k' if opus else 'PCM')
    (OUT / (name+'.pcm')).write_bytes(data)
    (OUT / (name+'.json')).write_text(json.dumps(meta, indent=2)+'\n', 'utf-8')
    print(name, meta['seconds'], 'seconds', len(turns), 'turns', meta['sha256'])


def readers(lang):
    path = ROOT/'readers'/lang
    rows = json.loads((path/'samples.json').read_text('utf8'))
    return [read(path/row['filename'], row['sha256']) for row in rows]


def schedule(name, audio, overlap=False):
    # Revisit each source with a different part of its sentence, then return
    # to the opening. The final round repeats material and is not independent.
    events, start = [], RATE
    for j in [0, 1, 0]:
        for who, sample in enumerate(audio):
            half = (len(sample)//320)*160
            clip = sample[:half] if j == 0 else sample[half:]
            events.append((start, who, clip))
            gap = [-.91, .32, -1.32, .52, .12, -.77][(len(events)-1) % 6] if overlap else .65
            start += len(clip) + round(gap*RATE)
    case(name, events, 'FLEURS schedule')
    case(name+'-opus', events, 'FLEURS schedule', True)


def switches():
    # One timbre stays constant through a language change, then the second
    # synthetic voice changes language. These are not natural bilinguals.
    pair = []
    for lang in ['da-DK', 'en-US']:
        path = ROOT/'switch'/lang/'voices-test'
        if not (path/'manifest.json').exists():
            print('No local Windows speech fixtures. Bilingual simulation skipped.')
            return
        rows = json.loads((path/'manifest.json').read_text('utf-8-sig'))
        pair.append([read(path/r['source'], r['sha256']) for r in rows])
    events, start = [], RATE
    for i in range(0, 8, 2):
        for who, samples in enumerate(pair):
            for k in (i, i+1):
                clip = samples[k]
                events.append((start, who, clip))
                start += len(clip)+round(RATE*(.18 if k == i else .63))
    case('switch-da-en', events, 'Windows Helle and Zira switching languages')
    case('switch-da-en-opus', events, 'Windows Helle and Zira switching languages', True)


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True, parents=True)
    danish = readers('da-DK') + readers('da-DK-train')
    english = readers('en-US')
    all_six = [readers(lang)[0] for lang in ['da-DK','sv-SE','nb-NO','lt-LT','fi-FI','en-US']]
    schedule('clean-da', danish)
    schedule('clean-en', english)
    schedule('four-da-en', [danish[0], english[1], danish[1], english[0]], True)
    schedule('six-languages', all_six, True)
    case('silence', [], 'Digital silence', duration=30)
    switches()
