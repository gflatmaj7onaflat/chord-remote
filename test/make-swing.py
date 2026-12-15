# A test tune for swing: an alto sax line over a walking bass, 16 bars of 4/4 at 140 BPM in B♭, the first eight
# swung 2:1 (the off-beat eighth two thirds of the way through the beat), the last eight straight, rendered with
# FluidSynth and the FluidR3 General MIDI soundfont, with the notes played kept as the answer.
# Needs: apt install fluidsynth fluid-soundfont-gm; pip install mido.
# python3 test/make-swing.py e2e/swing  →  e2e/swing.mid, e2e/swing.wav, e2e/swing.json
import json, subprocess, sys
import mido

out = sys.argv[1] if len(sys.argv) > 1 else 'e2e/swing'
BPM, PPQ, RATIO, SWUNG_BARS = 140, 480, 2 / 3, 8
spb = 60 / BPM
lead = 1.0  # seconds of silence first

# the line as written, in eighths: (eighth, eighths, pitch), a bar of eighths, quarters and eighths, eighths
# and a half note, in turn
B4, C5, D5, Eb5, F5, G5, A4, F4 = 70, 72, 74, 75, 77, 79, 69, 65
bars = [
  [B4, C5, D5, F5, G5, F5, D5, C5],            # eight eighths
  [(D5, 2), C5, B4, (A4, 2), C5, D5],           # quarter, two eighths, quarter, two eighths
  [Eb5, D5, C5, B4, A4, C5, Eb5, G5],
  [F5, D5, B4, C5, (D5, 4)],                    # four eighths, a half note
]
line, e = [], 0
for bar in range(16):
    pat = bars[bar % 4]
    for x in pat:
        p, n = (x if isinstance(x, tuple) else (x, 1))
        line.append((e, n, p + (5 if bar >= 8 and bar % 8 >= 4 else 0)))
        e += n
# walking bass: I vi ii V in B♭, quarter notes
walk = [[34, 38, 41, 43], [43, 46, 50, 48], [36, 39, 43, 40], [41, 45, 48, 33]]
bass = [(4 * bar + k, 1, walk[bar % 4][k]) for bar in range(16) for k in range(4)]

def played(beat):
    """A written position in beats, played: swung in the first SWUNG_BARS bars."""
    b = int(beat // 1); f = beat - b
    if b >= 4 * SWUNG_BARS or f == 0: return beat
    return b + (f * 2 * RATIO if f < 0.5 else RATIO + (f - 0.5) * 2 * (1 - RATIO))

mid = mido.MidiFile(ticks_per_beat=PPQ)
tr = mido.MidiTrack(); mid.tracks.append(tr)
tr.append(mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(BPM)))
tr.append(mido.Message('program_change', channel=0, program=65))  # alto sax
tr.append(mido.Message('program_change', channel=1, program=32))  # acoustic bass
ev, lead_beats = [], lead / spb
mel = []
for e0, n, p in line:
    s, t = played(e0 / 2), played((e0 + n) / 2) - 0.03
    mel.append((s, t, p))
    ev += [(s + lead_beats, 1, 0, p, 96), (t + lead_beats, 0, 0, p, 0)]
for b, l, p in bass: ev += [(b + lead_beats, 1, 1, p, 100), (b + l - 0.08 + lead_beats, 0, 1, p, 0)]
ev.sort(key=lambda x: (x[0], x[1]))
now = 0
for beat, on, ch, p, v in ev:
    t = round(beat * PPQ)
    tr.append(mido.Message('note_on' if on else 'note_off', channel=ch, note=p, velocity=v, time=t - now)); now = t
mid.save(out + '.mid')
subprocess.run(['fluidsynth', '-ni', '-g', '0.8', '-F', out + '.wav', '-r', '44100', '/usr/share/sounds/sf2/FluidR3_GM.sf2', out + '.mid'], check=True, capture_output=True)
truth = {'bpm': BPM, 'lead': lead, 'ratio': RATIO, 'swungBars': SWUNG_BARS,
         'bars': [lead + 4 * k * spb for k in range(17)],
         'melody': [{'t0': lead + s * spb, 't1': lead + t * spb, 'p': p} for s, t, p in mel],
         'bass': [{'t0': lead + b * spb, 't1': lead + (b + l - 0.08) * spb, 'p': p} for b, l, p in bass]}
json.dump(truth, open(out + '.json', 'w'))
print(len(truth['melody']), 'melody notes,', len(truth['bass']), 'bass notes')
