# A test duo for MuScriptor: a horn melody over piano chords, 16 bars of 4/4 at 92 BPM in F major, rendered
# with FluidSynth and the FluidR3 General MIDI soundfont (real instrument samples), with the notes played
# kept as the answer. Needs: apt install fluidsynth fluid-soundfont-gm; pip install mido.
# python3 test/make-duo.py e2e/duo  →  e2e/duo.mid, e2e/duo.wav, e2e/duo.json
import json, subprocess, sys
import mido

out = sys.argv[1] if len(sys.argv) > 1 else 'e2e/duo'
BPM, PPQ = 92, 480
spb = 60 / BPM
lead = 1.0  # seconds of silence first
# horn tune: (beat, beats, pitch) over 16 bars
tune = [
  (0, 1, 65), (1, 1, 67), (2, 1.5, 69), (3.5, 0.5, 70), (4, 2, 72), (6, 1, 69), (7, 1, 65),
  (8, 1, 67), (9, 1, 69), (10, 1, 70), (11, 1, 72), (12, 3, 74), (15, 1, 72),
  (16, 1.5, 70), (17.5, 0.5, 69), (18, 1, 67), (19, 1, 65), (20, 2, 64), (22, 2, 67),
  (24, 1, 69), (25, 1, 67), (26, 1, 65), (27, 1, 64), (28, 4, 65),
  (32, 1, 72), (33, 1, 74), (34, 1.5, 76), (35.5, 0.5, 77), (36, 2, 79), (38, 1, 77), (39, 1, 76),
  (40, 1, 74), (41, 1, 72), (42, 1, 70), (43, 1, 69), (44, 3, 70), (47, 1, 69),
  (48, 1.5, 67), (49.5, 0.5, 65), (50, 1, 64), (51, 1, 62), (52, 2, 60), (54, 2, 64),
  (56, 1, 65), (57, 1, 67), (58, 1, 64), (59, 1, 60), (60, 4, 65),
]
# piano: a chord a bar, in the left hand (root) and right hand (the chord), played on beats 1 and 3
chords = [[41, 57, 60, 65], [46, 58, 62, 65], [48, 58, 60, 64], [41, 57, 60, 65],
          [46, 58, 62, 65], [43, 58, 62, 67], [48, 58, 60, 64], [41, 57, 60, 65],
          [41, 57, 60, 65], [46, 58, 62, 65], [48, 55, 60, 64], [50, 57, 62, 65],
          [46, 58, 62, 65], [48, 58, 60, 64], [48, 55, 58, 64], [41, 57, 60, 65]]
piano = []
for bar, ch in enumerate(chords):
    for half in (0, 2):
        for p in ch: piano.append((bar * 4 + half, 1.9, p))
mid = mido.MidiFile(ticks_per_beat=PPQ)
tr = mido.MidiTrack(); mid.tracks.append(tr)
tr.append(mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(BPM)))
tr.append(mido.Message('program_change', channel=0, program=60))  # French horn
tr.append(mido.Message('program_change', channel=1, program=0))   # piano
ev = []
lead_beats = lead / spb
for b, l, p in tune: ev += [(b + lead_beats, 1, 0, p, 92), (b + l - 0.04 + lead_beats, 0, 0, p, 0)]
for b, l, p in piano: ev += [(b + lead_beats, 1, 1, p, 64), (b + l + lead_beats, 0, 1, p, 0)]
ev.sort(key=lambda e: (e[0], e[1]))
now = 0
for beat, on, ch, p, v in ev:
    t = round(beat * PPQ)
    tr.append(mido.Message('note_on' if on else 'note_off', channel=ch, note=p, velocity=v, time=t - now)); now = t
mid.save(out + '.mid')
subprocess.run(['fluidsynth', '-ni', '-g', '0.8', '-F', out + '.wav', '-r', '44100', '/usr/share/sounds/sf2/FluidR3_GM.sf2', out + '.mid'], check=True, capture_output=True)
truth = {'bpm': BPM, 'lead': lead,
         'horn': [{'t0': lead + b * spb, 't1': lead + (b + l - 0.04) * spb, 'p': p} for b, l, p in tune],
         'piano': [{'t0': lead + b * spb, 't1': lead + (b + l) * spb, 'p': p} for b, l, p in piano]}
json.dump(truth, open(out + '.json', 'w'))
print(len(truth['horn']), 'horn notes,', len(truth['piano']), 'piano notes')
