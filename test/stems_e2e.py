# Stems test in Chrome: separating a short clip end to end (download, network, storing, loading into
# the player), the mixer's effect on what you hear, the mix coming back with the recording, the notes
# following a stem, exporting stems, and the downloaded model being reused.
# The weights are stand-ins in the official file format (random values), served by a local stand-in
# for Hugging Face, so what the stems contain is arbitrary: the checks compare levels against the stems'
# own data. That the network and the chunking match Demucs itself is test/stems_ref.mjs's job.
# Needs: pip install playwright numpy; npm run build; e2e/short.wav (6 s of e2e/song.wav:
#   ffmpeg -i e2e/song.wav -t 6 e2e/short.wav); stand-in weights from
#   python tools/demucs/reference.py weights /tmp/fakehf/hf   (needs torch, demucs: see tools/demucs/export.py)
# Set CHROME if Chrome isn't /usr/bin/google-chrome, HF_DIR if the weights aren't in /tmp/fakehf.
import asyncio, io, json, os, subprocess, sys, time, urllib.request, wave
import numpy as np
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
HF_DIR = os.environ.get('HF_DIR', '/tmp/fakehf')
APP_PORT, HF_PORT = 8781, 8782
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)

# Levels are compared above 40 Hz: the stand-in weights give stems with large DC offsets, which no
# player passes on (real stems have none). Both sides get the same high-pass filter.
LEVEL_JS = '''async (ms) => {
  const app = window.__chordRemote.app, out = await app.output(), ctx = out.ctx;
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 40; hp.Q.value = Math.SQRT1_2;
  const an = ctx.createAnalyser(); an.fftSize = 4096; out.gain.connect(hp); hp.connect(an);
  await new Promise((r) => setTimeout(r, 250)); // let the filter settle
  const x = new Float32Array(an.fftSize); let s = 0, n = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { await new Promise((r) => setTimeout(r, 40)); an.getFloatTimeDomainData(x); for (const v of x) { s += v * v; n++; } }
  out.gain.disconnect(hp);
  return Math.sqrt(s / n);
}'''
HP_JS = '''const hp = (x, i0, i1) => { // RBJ high-pass, 40 Hz, Q 0.707, run from the start so it has settled
  const w = 2 * Math.PI * 40 / 44100, a = Math.sin(w) / (2 * Math.SQRT1_2), c = Math.cos(w), a0 = 1 + a;
  const b0 = (1 + c) / 2 / a0, b1 = -(1 + c) / a0, b2 = b0, a1 = -2 * c / a0, a2 = (1 - a) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0; const out = new Float64Array(i1 - i0);
  for (let i = 0; i < i1; i++) { const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = y; if (i >= i0) out[i - i0] = y; }
  return out; };'''
TONES_JS = '''async () => { const c = window.__chordRemote, n = 6 * 44100, f = { drums: 200, bass: 300, other: 500, vocals: 700 }, st = {};
  for (const k in f) { const L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = R[i] = 0.2 * Math.sin(2 * Math.PI * f[k] * i / 44100); st[k] = [L, R]; }
  await c.app.stems.useForTest(st); }'''
# the output's level (dB) around each of the given frequencies
BANDS_JS = '''async ([ms, freqs]) => {
  const app = window.__chordRemote.app, out = await app.output(), ctx = out.ctx;
  const an = ctx.createAnalyser(); an.fftSize = 16384; an.smoothingTimeConstant = 0; out.gain.connect(an);
  await new Promise((r) => setTimeout(r, 350));
  const bins = new Float32Array(an.frequencyBinCount), acc = new Float64Array(an.frequencyBinCount); let n = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { await new Promise((r) => setTimeout(r, 90)); an.getFloatFrequencyData(bins); for (let i = 0; i < bins.length; i++) acc[i] += Math.pow(10, bins[i] / 10); n++; }
  out.gain.disconnect(an);
  const hz = ctx.sampleRate / an.fftSize;
  return freqs.map((f) => { let m = 0; for (let i = Math.floor((f - 6) / hz); i <= Math.ceil((f + 6) / hz); i++) m = Math.max(m, acc[i] / n); return 10 * Math.log10(m + 1e-30); });
}'''
db = lambda a, b: 20 * np.log10(max(a, 1e-9) / max(b, 1e-9))

async def wait_for(page, js, timeout, every=0.5):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = await page.evaluate(js)
        if v: return v
        await page.wait_for_timeout(int(every * 1000))
    return None

async def main():
    srv = subprocess.Popen([sys.executable, os.path.join(ROOT, 'test/stems_server.py'), str(APP_PORT), str(HF_PORT), HF_DIR, 'isolated'])
    hits = lambda: int(urllib.request.urlopen(f'http://127.0.0.1:{HF_PORT}/hits').read())
    time.sleep(1)
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=CHROME, headless=True, args=['--autoplay-policy=no-user-gesture-required'])
            ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
            page = await ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            downloads = []
            page.on('download', lambda d: downloads.append(d))
            async def fresh_page():
                await page.goto(f'http://127.0.0.1:{APP_PORT}/')
                await page.wait_for_function('window.__chordRemote')
                await page.evaluate(f"() => {{ window.__chordRemote.app.stems.modelBase = 'http://127.0.0.1:{HF_PORT}/hf/'; }}")
            await fresh_page()
            # start from nothing: no stored stems, no model, no remembered mixes
            await page.evaluate('''async () => { await window.__chordRemote.stemStore.clear(); await caches.delete('chord-remote-models-v1');
                Object.keys(localStorage).filter((k) => k.startsWith('chordRemote.doc')).forEach((k) => localStorage.removeItem(k)); }''')
            await fresh_page()
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/short.wav'))
            ok = await wait_for(page, '() => window.__chordRemote.player.has() && !!window.__chordRemote.app.stems.key', 20)
            check(bool(ok), 'a file opens and gets a place in the stems store')
            await page.evaluate("() => window.__chordRemote.app.openFx('stems')")
            check(await page.is_visible('#stemsGo') and await page.is_enabled('#stemsGo'), 'the Stems page offers to separate')

            # ---- separate
            await page.click('#stemsGo')
            seen, t0 = set(), time.time()
            while time.time() - t0 < 900:
                st = await page.evaluate('() => { const s = window.__chordRemote.app.stems, x = s.status(); return { loaded: s.loaded, job: !!s.job, text: x && x.text, chip: document.querySelector("#sStems").hidden ? null : document.querySelector("#sStems").textContent, err: s.error && s.error.msg }; }')
                if st['text']: seen.add(st['text'].split(':')[0])
                if st['chip']: seen.add('chip')
                if st['loaded'] or st['err']: break
                await page.wait_for_timeout(400)
            took = time.time() - t0
            print('    stages:', sorted(seen), f'{took:.0f} s')
            check(st['loaded'] and not st['err'], 'separation finishes and the stems load', st['err'] or f'{took:.0f} s')
            check(any(s.startswith('Downloading the model') for s in seen), 'the first run downloads the model, with progress')
            check(any(s.startswith('Separating on the processor') for s in seen), 'it says where it runs (no graphics card here)')
            check('chip' in seen, 'the status bar shows the progress')
            check(hits() == 4, 'four model files downloaded', hits())
            n = await page.evaluate("async () => (await (await caches.open('chord-remote-models-v1')).keys()).length")
            check(n == 4, 'the model is kept in the cache', n)
            check(await page.evaluate('() => window.__chordRemote.stemStore.usage().count') == 1, 'the stems are stored')
            check(await page.is_visible('#stemRows') and await page.is_hidden('#stemsGo'), 'the mixer replaces the Separate button')
            await page.screenshot(path=os.path.join(ROOT, 'e2e/stems-mixer.png'))

            # ---- with every stem at full level you hear the recording itself
            await page.evaluate('() => { const c = window.__chordRemote; c.app.setSelection({ a: 1, b: 2 }); c.player.seek(1); c.player.play(); }')
            await page.wait_for_timeout(700)
            full = await page.evaluate(LEVEL_JS, 2000)
            orig_rms = await page.evaluate('''async () => { const [L, R] = await window.__chordRemote.decode44(window.__chordRemote.app.mediaFile); ''' + HP_JS + '''
                let s = 0; for (const x of [L, R]) for (const v of hp(x, 44100, 88200)) s += v * v; return Math.sqrt(s / 88200); }''')
            check(abs(db(full, orig_rms)) < 2, 'all stems at full level: the recording plays', f'{db(full, orig_rms):+.1f} dB')
            await page.click('.stem[data-stem=other] [data-act=mute]')
            await page.wait_for_timeout(400)
            note = await page.text_content('#stemsNote')
            check(note.startswith('Playing the stems'), 'changing a stem switches to the stems', note[:40])
            await page.click('#stemsReset')
            # ---- notes from one stem
            await page.select_option('#specFrom', 'bass')
            await page.wait_for_timeout(400)
            src = await page.text_content('#specSrc')
            check('bass stem' in src, '"Notes from" analyses the chosen stem', src)
            await page.screenshot(path=os.path.join(ROOT, 'e2e/stems-notes-from.png'))
            # ---- the score can be transcribed from a stem: Parameters → From
            if await page.evaluate("() => document.querySelector('#score').hidden"): await page.click('#tScore')
            await page.click('#scParams'); await page.wait_for_selector('#pop [data-k=source]')
            opts = await page.evaluate("() => [...document.querySelectorAll('#pop [data-k=source] option')].map((o) => o.value)")
            check(opts[0] == 'mix' and set(opts[1:]) == {'vocals', 'bass', 'other'}, 'Parameters → From: the whole mix or a stem (drums aside)', opts)
            await page.select_option('#pop [data-k=source]', 'bass'); await page.keyboard.press('Escape')
            check(await page.evaluate("() => window.__chordRemote.app.transcription.settings.source") == 'bass', 'and the next transcription hears the bass stem')
            await page.click('#tScore')
            # a mix to come back later
            await page.evaluate('''() => { const r = document.querySelector('.stem[data-stem=vocals] input'); r.value = 50; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); }''')
            await page.click('.stem[data-stem=drums] [data-act=mute]')
            await page.evaluate('() => window.__chordRemote.player.pause()')
            await page.wait_for_timeout(900)  # the per-recording state is saved shortly after a change
            labels = await page.evaluate("() => { const g = window.__chordRemote.app.gestureActions; return [g.muteBass.label(), g.soloBass.label(), g.stemsFull.label()]; }")
            check(labels == ['Mute the bass on/off', 'Bass alone on/off', 'All stems back (full mix)'], 'footswitch actions for stems', labels)

            # ---- the mix comes back with the recording; the stems load from the store, nothing downloads
            await page.wait_for_timeout(900)  # the per-recording state is saved shortly after a change
            before = hits()
            await fresh_page()
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/short.wav'))
            t1 = time.time()
            ok = await wait_for(page, '() => window.__chordRemote.app.stems.loaded', 30, 0.2)
            check(bool(ok) and time.time() - t1 < 15, 'reopening the recording loads its stems without separating', f'{time.time() - t1:.1f} s')
            mix = await page.evaluate('() => window.__chordRemote.app.stems.mix')
            check(mix['vol']['vocals'] == 0.5 and mix['mute']['drums'] and mix['listen'] == 'bass', 'its mixer settings and "notes from" come back', mix)
            check(hits() == before, 'no download when reopening')
            # ---- the mixer, with stems whose content is known: a different tone in each
            await page.evaluate(TONES_JS)
            await page.evaluate('''() => { const c = window.__chordRemote; c.app.openFx('stems'); c.app.stems.fullMix(); c.app.stems.setMixState({ listen: 'mix' }); window.showSaveFilePicker = undefined;
                c.app.setSelection({ a: 1, b: 3 }); c.player.seek(1); c.player.play(); }''')
            F = {'drums': 200, 'bass': 300, 'other': 500, 'vocals': 700}
            order = ['drums', 'bass', 'other', 'vocals']
            for m in order:
                await page.click(f'.stem[data-stem={m}] [data-act=solo]')
                lv = await page.evaluate(BANDS_JS, [900, [F[k] for k in order]])
                mine = lv[order.index(m)]; rest = max(v for k, v in zip(order, lv) if k != m)
                check(mine - rest > 40, f'solo {m}: only the {m} stem', f'{mine - rest:.0f} dB above the rest')
                await page.click(f'.stem[data-stem={m}] [data-act=solo]')
            await page.click('.stem[data-stem=bass] [data-act=mute]'); await page.click('.stem[data-stem=drums] [data-act=mute]')
            await page.evaluate('''() => { const r = document.querySelector('.stem[data-stem=vocals] input'); r.value = 50; r.dispatchEvent(new Event('input', { bubbles: true })); }''')
            lv = await page.evaluate(BANDS_JS, [900, [F[k] for k in order]])
            check(max(lv[0], lv[1]) < min(lv[2], lv[3]) - 40, 'muted stems are gone, the others stay', [round(v) for v in lv])
            check(abs((lv[2] - lv[3]) - 6.0) < 1.0, 'vocals at 50 % are 6 dB down', f'{lv[2] - lv[3]:.1f} dB')
            await page.evaluate("() => { const c = window.__chordRemote; c.player.setRate(0.5); c.player.setPitch(2, 0); }")
            lv = await page.evaluate(BANDS_JS, [1500, [500 * 2 ** (2 / 12), 500]])
            check(lv[0] - lv[1] > 30, 'at half speed, up a tone, the stems move with the recording', f'{lv[0] - lv[1]:.0f} dB at 561 Hz over 500 Hz')
            await page.evaluate("() => { const c = window.__chordRemote; c.player.pause(); c.player.setRate(1); c.player.setPitch(0, 0); c.app.setSelection(null); }")
            # ---- export: one file per stem, exact at normal speed; then the stem mix as heard
            downloads.clear()
            await page.click('#exportBtn')
            await page.click('#pop [data-how=each]')
            await page.click('#pop [data-ok]')
            for _ in range(480):
                if len(downloads) >= 4: break
                await page.wait_for_timeout(250)
            await wait_for(page, '() => document.querySelector("#pop").hidden || !document.querySelector("#pop [data-how]")', 30, 0.2)
            names = sorted(d.suggested_filename for d in downloads)
            check(names == sorted(['short - vocals.wav', 'short - drums.wav', 'short - bass.wav', 'short - other.wav']), 'four WAV files, one per stem', names)
            vox = next((d for d in downloads if 'vocals' in d.suggested_filename), None)
            if vox:
                with wave.open(str(await vox.path())) as w:
                    x = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').reshape(-1, 2).astype(np.float64) / 32768
                    fmt_ok = w.getnchannels() == 2 and w.getframerate() == 44100 and w.getnframes() == 6 * 44100
                tone = 0.2 * np.sin(2 * np.pi * 700 * np.arange(len(x)) / 44100)
                err = float(np.max(np.abs(x[:, 0] - tone)))
                check(fmt_ok and err < 1e-3, 'at normal speed a stem file is the stem itself, sample for sample', f'max error {err:.1e}')
            downloads.clear()
            await page.click('#exportBtn')
            note = await page.text_content('#pop [data-what-note]')
            check('your stem mix' in note, 'export "as you hear it" names the stem mix', note)
            await page.click('#pop [data-ok]')
            for _ in range(240):
                if downloads: break
                await page.wait_for_timeout(250)
            check(bool(downloads) and downloads[0].suggested_filename == 'short (stem mix).wav', 'the stem mix exports as one file', downloads and downloads[0].suggested_filename)
            if downloads:
                with wave.open(str(await downloads[0].path())) as w:
                    x = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').reshape(-1, 2).astype(np.float64)
                X = np.abs(np.fft.rfft(x[:, 0])); hz = np.fft.rfftfreq(len(x), 1 / 44100)
                band = lambda f: 20 * np.log10(X[(hz > f - 3) & (hz < f + 3)].max() + 1e-9)
                check(band(300) < band(500) - 40 and band(200) < band(500) - 40 and abs(band(500) - band(700) - 6) < 1, 'the stem mix file has what you heard', [round(band(f)) for f in (200, 300, 500, 700)])
            await page.screenshot(path=os.path.join(ROOT, 'e2e/stems-export.png'))

            # ---- removing them, then separating again uses the kept model (cancelled once it starts)
            await page.evaluate("() => window.__chordRemote.app.openFx('stems')")
            await page.click('#stemsRemove')
            await page.wait_for_timeout(300)
            st = await page.evaluate('() => ({ loaded: window.__chordRemote.app.stems.loaded, n: window.__chordRemote.stemStore.usage().count })')
            check(not st['loaded'] and st['n'] == 0 and await page.is_visible('#stemsGo'), 'Remove stems deletes them and offers to separate again', st)
            await page.click('#stemsGo')
            ok = await wait_for(page, '() => { const j = window.__chordRemote.app.stems.job; return j && j.stage === "separate"; }', 60, 0.2)
            check(bool(ok) and hits() == before, 'the second time skips the download', hits() - before)
            await page.click('#stemsCancel')
            await page.wait_for_timeout(300)
            st = await page.evaluate('() => ({ job: !!window.__chordRemote.app.stems.job, idle: !document.querySelector("#stemsIdle").hidden })')
            check(not st['job'] and st['idle'], 'Cancel stops it', st)
            # ---- YouTube and simple mode say why there's nothing to separate
            note = await page.evaluate('''async () => { const c = window.__chordRemote; c.app.stems.render(); return document.querySelector('#stemsIdleNote').textContent; }''')
            check('few minutes' in note and 'MB' in note, 'the idle note explains time and download', note[:60])
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            await browser.close()
    finally:
        srv.terminate()
    print('\n' + ('all stems checks passed' if not failures else f'{len(failures)} check(s) failed'))
    sys.exit(1 if failures else 0)

asyncio.run(main())
