"""Scheduled Danish/English 4- and 6-person stress tests, not meetings.

Use consecutive pairs of natural dialogues from Sørensen, Fereczkowski &
MacDonald, DTU (2018), doi:10.5281/zenodo.1204951, CC BY 4.0. No recording,
isolated microphone, activity trace or speaker identifier is distributed.
The published archive contains only pairs who agreed to sharing. Fetch its
two-channel edition only, via the same range reader and checks as dtu.py.
"""
import argparse
import json
from urllib.request import urlopen
from zipfile import ZipFile

import numpy as np
import dtu
from dtu import RATE, STORE, digest
from mixes import try_opus
from vox import RangeFile

DEST = STORE / 'panels'
EXTRA = STORE / 'panel-input'
BASE = STORE / 'dtu'
LANGUAGES = [('L1', 'da'), ('L2', 'en')]
CONDITIONS = ['quiet', 'noise']


def members(pair):
    for condition in CONDITIONS:
        for recording, tag in LANGUAGES:
            path = f'pair{pair}/pair{pair}_{recording}-{condition}_rep1.wav'
            yield path, f'dtu-{pair}-{condition}-{tag}'


def acquire():
    EXTRA.mkdir(parents=True, exist_ok=True)
    with urlopen(dtu.BASE + 'readme.txt?download=1', timeout=95) as f:
        assert digest(f.read(8000)) == 'cdafbcc7a6b11ffaaa630d031eb81af590bd9153b06d3e06885577ee438e7911'
    with ZipFile(RangeFile(dtu.BASE + dtu.FILE + '?download=1', dtu.SIZE)) as z:
        files = set(z.namelist())
        # Keep the existing paired benchmark intact. Take the next six
        # complete published pairs, before score or model inspection.
        selected = [i for i in range(5, 21) if all(f in files for f, _ in members(i))][:6]
        assert len(selected) == 6
        print('Selected published pairs', selected, flush=True)
        old = dtu.OUT
        try:
            dtu.OUT = EXTRA
            for pair in selected:
                for path, name in members(pair):
                    dtu.process(z, path, name)
        finally:
            dtu.OUT = old
    (EXTRA / 'selection.txt').write_text(','.join(map(str, selected)), 'utf8')


def source(pair, condition, language):
    directory = BASE if pair <= 4 else EXTRA
    name = f'dtu-{pair}-{condition}-{language}'
    data = (directory / (name + '.pcm')).read_bytes()
    meta = json.loads((directory / (name + '.json')).read_text('utf8'))
    assert meta['id'] == name and meta['sha256'] == digest(data)
    assert meta['silero'] == dtu.pin and meta['offset'] == 30
    assert {t['speaker'] for t in meta['turns']} == {'0', '1'}
    return np.frombuffer(data, dtype='<i2'), meta


def panel(group, condition, pairs):
    # Alternate which language each pair speaks, and let every pair return
    # after other people. No utterance repeats within a constructed stream.
    name = f'panel-{2*len(pairs)}-{group}-{condition}'
    pieces = {(p, lang): source(p, condition, lang) for p in pairs for _, lang in LANGUAGES}
    spans, audio, order = [], bytearray(), []
    fade = np.linspace(0., 1., RATE // 100)
    for part in range(3):
        for half in range(2):
            for i, pair in enumerate(pairs):
                lang = LANGUAGES[(i + half) % 2][1]
                data, meta = pieces[pair, lang]
                a, b = [len(data) * n // 3 for n in [part, part + 1]]
                if audio:
                    audio.extend(bytes(2 * RATE // 4))
                offset = len(audio) // 2
                for t in meta['turns']:
                    left = max(a, round(t['start'] * RATE))
                    right = min(b, round(t['end'] * RATE))
                    if left < right:
                        spans.append(dict(start=(offset + left - a) / RATE, end=(offset + right - a) / RATE,
                                          speaker=str(i * 2 + int(t['speaker']))))
                block = data[a:b].copy()
                block[:len(fade)] = np.rint(block[:len(fade)] * fade)
                block[-len(fade):] = np.rint(block[-len(fade):] * fade[::-1])
                audio.extend(block.tobytes())
                order.append((meta['id'], a, b, meta['sha256']))
    assert len({t['speaker'] for t in spans}) == len(pairs) * 2
    for codec, suffix, encoded in [('PCM', '', bytes(audio)), ('Opus 18k', '-opus', try_opus(bytes(audio)))]:
        key = name + suffix
        raw = dict(id=key, source='DTU scheduled channel proxy', split='panels', parts=order, codec=codec,
                   seconds=len(encoded)/(2*RATE), sha256=digest(encoded), turns=spans)
        (DEST / (key + '.pcm')).write_bytes(encoded)
        (DEST / (key + '.json')).write_text(json.dumps(raw, indent=2)+'\n', 'utf8')
        print(key, raw['seconds'], 'seconds', len(spans), 'proxy turns', raw['sha256'], flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--acquire', action='store_true', help='Fetch selected extra DTU archive members')
    if cli.parse_args().acquire:
        acquire()
    selected = list(map(int, (EXTRA / 'selection.txt').read_text('utf8').split(',')))
    assert len(set(selected)) == len(selected) == 6 and all(5 <= n <= 20 for n in selected)
    DEST.mkdir(parents=True, exist_ok=True)
    for condition in CONDITIONS:
        for index, pairs in enumerate([[1, 2], [3, 4], selected[:3], selected[3:]]):
            panel('ab'[index % 2], condition, pairs)
