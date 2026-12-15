# Decode random token streams with muscriptor's own decoder (events.py), for test/mt3.mjs to compare against.
# python3 test/mt3_ref.py <a clone of github.com/muscriptor/muscriptor> test/mt3-cases.json   (needs: pip install mido)
import sys, types, json, random
R = sys.argv[1].rstrip('/') + '/muscriptor' if len(sys.argv) > 1 else 'muscriptor/muscriptor'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'test/mt3-cases.json'
for name, path in (('muscriptor', R), ('muscriptor.utils', R + '/utils'), ('muscriptor.tokenizer', R + '/tokenizer')):
    m = types.ModuleType(name); m.__path__ = [path]; sys.modules[name] = m  # the packages without their torch-importing __init__
sys.modules['muscriptor.utils.beats'] = types.SimpleNamespace(BAR_OFFSET_MARKER='bar_offset')
from muscriptor.events import decode_model_tokens, ChunkBoundary, NoteStartEvent, NoteEndEvent
from muscriptor.tokenizer.notes import build_event_vocab
vocab = build_event_vocab(1001)
idx = {(e.type, e.value): i for i, e in enumerate(vocab)}
def stream(rng, chunks):
    out = []
    for c in range(chunks):
        out.append({'seek': c * 5.0, 'next': (c + 1) * 5.0 if c + 1 < chunks else None})
        # a prologue: some programs and pitches, usually closed by tie (sometimes malformed)
        for _ in range(rng.randint(0, 3)):
            out.append(idx[('program', rng.choice([0, 33, 60, 24, 128]))])
            for _ in range(rng.randint(0, 3)): out.append(idx[('pitch', rng.randint(30, 90))])
        r = rng.random()
        if r < 0.85: out.append(idx[('tie', 0)])
        elif r < 0.93: out.append(idx[('shift', rng.randint(0, 50))])
        t = 0
        for _ in range(rng.randint(0, 60)):
            k = rng.random()
            if k < 0.25: t = min(1000, t + rng.randint(0, 40)); out.append(idx[('shift', t if rng.random() > 0.05 else 0)])
            elif k < 0.35: out.append(idx[('program', rng.choice([0, 33, 60, 24, 66]))])
            elif k < 0.5: out.append(idx[('velocity', rng.randint(0, 1))])
            elif k < 0.9: out.append(idx[('pitch', rng.randint(30, 90))])
            elif k < 0.97: out.append(idx[('drum', rng.randint(35, 60))])
            else: out.append(idx[('shift', rng.randint(400, 1000))])
    return out
cases = []
for seed in range(300):
    rng = random.Random(seed)
    s = stream(rng, rng.randint(1, 5))
    items = [ChunkBoundary(x['seek'], x['next']) if isinstance(x, dict) else x for x in s]
    evs = []
    for e in decode_model_tokens(iter(items), vocab, lambda p: str(p)):
        if isinstance(e, NoteStartEvent): evs.append(['s', e.index, e.instrument, e.pitch, round(e.start_time, 6)])
        elif isinstance(e, NoteEndEvent): evs.append(['e', e.start_event.index, round(e.end_time, 6)])
    cases.append({'stream': s, 'events': evs})
json.dump(cases, open(OUT, 'w'))
print(len(cases), sum(len(c['events']) for c in cases))
