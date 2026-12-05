# Reference material for checking the app's separation against Demucs itself.
#   python tools/demucs/reference.py weights DIR
#       four stand-in htdemucs_ft files (random weights) in the official format, as
#       huggingface.co/adefossez/HTDemucs-ft serves them: f16 tensors, class and settings as metadata
#   python tools/demucs/reference.py stems SECONDS PREFIX DIR
#       a synthetic stereo signal (PREFIX_mix.f32, planar) and the stems demucs 4.1 makes of it with
#       DIR's four networks (PREFIX_stems.f32, 4 x 2 x n float32), using demucs' own BagOfModels,
#       apply_model (shifts=1, overlap 0.25) and the track normalisation of demucs.api
# Then: node test/stems_ref.mjs PREFIX DIR. Needs torch and demucs as in export.py, plus safetensors.
import json, os, random, sys
import numpy as np, torch

HERE = os.path.dirname(os.path.abspath(__file__))
SIGS = ['f7e0c4bc', 'd12395a8', '92cfc3b6', '04573f0d']
SHIFT = 11025  # the app's fixed shift (src/js/demucs.js); demucs draws one at random


def weights(out):
    from safetensors.torch import save_file
    from demucs.hf import _decode_json
    from demucs.htdemucs import HTDemucs
    text = open(os.path.join(HERE, 'htdemucs_ft.kwargs.json')).read()
    kw = _decode_json(json.loads(text))
    os.makedirs(out, exist_ok=True)
    for i, sig in enumerate(SIGS):
        torch.manual_seed(100 + i)
        m = HTDemucs(**kw)
        with torch.no_grad():
            for p in m.parameters():
                p.add_(torch.randn_like(p) * 2e-2)
        sd = {k: v.detach().half().contiguous() for k, v in m.state_dict().items()}
        save_file(sd, os.path.join(out, sig + '.safetensors'), metadata={'klass': 'demucs.htdemucs.HTDemucs', 'args': '[]', 'kwargs': json.dumps(json.loads(text))})
    print('stand-in weights in', out)


def stems(secs, prefix, wdir):
    from demucs.hf import load_safetensors_model
    from demucs.apply import apply_model, BagOfModels
    torch.backends.mha.set_fastpath_enabled(False)
    random.randint = lambda a, b: SHIFT
    models = [load_safetensors_model(os.path.join(wdir, s + '.safetensors')).eval() for s in SIGS]
    bag = BagOfModels(models, [[1., 0, 0, 0], [0, 1., 0, 0], [0, 0, 1., 0], [0, 0, 0, 1.]])
    sr = 44100; n = int(secs * sr); t = np.arange(n) / sr
    rng = np.random.default_rng(7)
    L = 0.3 * np.sin(2 * np.pi * 55 * t) + 0.2 * np.sin(2 * np.pi * 440 * t) * (np.sin(2 * np.pi * 0.5 * t) > 0) + 0.05 * rng.standard_normal(n)
    R = 0.3 * np.sin(2 * np.pi * 55 * t) + 0.15 * np.sin(2 * np.pi * 660 * t) + 0.05 * rng.standard_normal(n)
    wav = torch.tensor(np.stack([L, R]), dtype=torch.float32)
    ref = wav.mean(0); mean = ref.mean(); std = ref.std() + 1e-8
    with torch.no_grad():
        res = apply_model(bag, ((wav - mean) / std)[None], shifts=1, split=True, overlap=0.25)
    res = res * std + mean
    wav.numpy().astype(np.float32).tofile(prefix + '_mix.f32')
    res[0].numpy().astype(np.float32).tofile(prefix + '_stems.f32')
    print('reference stems', tuple(res.shape[1:]), '->', prefix + '_stems.f32')


if __name__ == '__main__':
    if sys.argv[1:2] == ['weights']:
        weights(sys.argv[2])
    elif sys.argv[1:2] == ['stems']:
        stems(float(sys.argv[2]), sys.argv[3], sys.argv[4])
    else:
        sys.exit(__doc__ or 'usage: reference.py weights DIR | stems SECONDS PREFIX DIR')
