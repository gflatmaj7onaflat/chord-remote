# Makes src/stems/htdemucs.onnx and src/stems/htdemucs.json: the HTDemucs network (Demucs v4) as an
# ONNX graph without its weights, plus a manifest of where each weight goes. The app downloads the
# official htdemucs_ft weights (safetensors, from the Demucs author's Hugging Face repositories) and
# lays them out with the manifest, so no weights are shipped or re-hosted.
#
# The graph covers HTDemucs.forward between the STFT and the inverse STFT (src/js/demucs.js does
# those, the chunking and the normalisation, as demucs/apply.py does). Inputs: mix (1, 2, 343980),
# spec (1, 4, 2048, 336) = the complex spectrogram as channels, pick (k) = which sources to output.
# Outputs: freq (1, k, 4, 2048, 336) and time (1, k, 2, 343980), both already de-normalised.
#
#   python -m venv venv && venv/bin/pip install torch onnx einops julius pyyaml tqdm safetensors
#   venv/bin/pip install --no-deps demucs==4.1.0
#   venv/bin/python tools/demucs/export.py
#
# htdemucs_ft.kwargs.json is the "kwargs" of adefossez/HTDemucs-ft (identical for its four models).
import json, math, os, sys
import torch, onnx
from torch import nn
from einops import rearrange
from onnx import TensorProto, helper, numpy_helper
from demucs.hf import _decode_json
from demucs.htdemucs import HTDemucs

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
KWARGS = os.path.join(HERE, 'htdemucs_ft.kwargs.json')
OUT_GRAPH = os.path.join(ROOT, 'src', 'stems', 'htdemucs.onnx')
OUT_MANIFEST = os.path.join(ROOT, 'src', 'stems', 'htdemucs.json')


class Core(nn.Module):
    """HTDemucs.forward from the spectrogram on, without _spec, _mask and _ispec."""
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, mix, mag, pick):
        m = self.m
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)
        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = rearrange(x, "b c f t-> b c (f t)")
                x = m.channel_upsampler(x)
                x = rearrange(x, "b c (f t)-> b c f t", f=f)
                xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                x = rearrange(x, "b c f t-> b c (f t)")
                x = m.channel_downsampler(x)
                x = rearrange(x, "b c (f t)-> b c f t", f=f)
                xt = m.channel_downsampler_t(xt)
        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)
        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T)
        x = x * std[:, None] + mean[:, None]
        xt = xt.view(B, S, -1, mix.shape[-1])
        xt = xt * stdt[:, None] + meant[:, None]
        return x.index_select(1, pick), xt.index_select(1, pick)


def export(path):
    kw = _decode_json(json.load(open(KWARGS)))
    model = HTDemucs(**kw).eval()
    torch.manual_seed(0)
    with torch.no_grad():  # all weights distinct, or the exporter merges equal ones into one initializer
        for p in model.parameters():
            p.add_(torch.randn_like(p) * 1e-2)
    L = int(model.segment * model.samplerate)
    T = math.ceil(L / model.hop_length)
    args = (torch.randn(1, 2, L), torch.randn(1, 4, model.nfft // 2, T), torch.tensor([0, 1, 2, 3]))
    torch.backends.mha.set_fastpath_enabled(False)  # the fused attention kernel has no ONNX export
    with torch.no_grad():
        torch.onnx.export(Core(model).eval(), args, path, dynamo=False, opset_version=17, do_constant_folding=False,
                          input_names=['mix', 'spec', 'pick'], output_names=['freq', 'time'],
                          dynamic_axes={'pick': {0: 'k'}, 'freq': {1: 'k'}, 'time': {1: 'k'}})
    return set(model.state_dict().keys())


def strip(src, keys):
    m = onnx.load(src)
    g = m.graph
    # big all-zero constants (the 2-D position embedding starts as one) become ConstantOfShape
    for i, node in enumerate(list(g.node)):
        if node.op_type != 'Constant' or not node.attribute or not node.attribute[0].t.dims:
            continue
        arr = numpy_helper.to_array(node.attribute[0].t)
        if arr.nbytes > 65536 and not arr.any():
            shape = helper.make_tensor(node.output[0] + '_shape', TensorProto.INT64, [arr.ndim], list(arr.shape))
            g.initializer.append(shape)
            value = helper.make_tensor('value', node.attribute[0].t.data_type, [1], [0])
            g.node.remove(node)
            g.node.insert(i, helper.make_node('ConstantOfShape', [shape.name], list(node.output), value=value))
    entries, off = [], 0
    for t in g.initializer:
        if t.data_type == TensorProto.INT64:
            continue
        key = t.name[2:] if t.name.startswith('m.') else t.name
        assert key in keys and t.data_type == TensorProto.FLOAT, t.name
        n = 1
        for d in t.dims:
            n *= d
        entries.append({'key': key, 'shape': list(t.dims), 'offset': off})
        t.ClearField('raw_data')
        t.data_location = TensorProto.EXTERNAL
        del t.external_data[:]
        for k, v in (('location', 'weights.bin'), ('offset', str(off)), ('length', str(n * 4))):
            e = t.external_data.add(); e.key = k; e.value = v
        off += (n * 4 + 63) // 64 * 64
    assert {e['key'] for e in entries} == keys, 'every weight must have its own initializer'
    m.doc_string = 'HTDemucs (Demucs v4) without its weights; Chord Feature fills them in from the official safetensors.'
    onnx.save(m, OUT_GRAPH)
    manifest = {'model': 'htdemucs_ft', 'file': 'weights.bin', 'bytes': off,
                'kwargs': json.load(open(KWARGS)), 'tensors': entries}
    with open(OUT_MANIFEST, 'w') as f:
        json.dump(manifest, f, separators=(',', ':'))
    print(f'{OUT_GRAPH}: {os.path.getsize(OUT_GRAPH)} bytes; {len(entries)} weights, {off} bytes as float32')


if __name__ == '__main__':
    tmp = OUT_GRAPH + '.full'
    keys = export(tmp)
    strip(tmp, keys)
    os.remove(tmp)
