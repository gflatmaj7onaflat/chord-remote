# Track screen test in Chrome: opens real files and checks what a Transcribe!-style player must do.
# Needs: pip install playwright; the test media made by
#   node test/make-song.js e2e/song.wav
#   ffmpeg -f lavfi -i testsrc=duration=32:size=640x360:rate=25 -i e2e/song.wav -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest e2e/song.mp4
#   ffmpeg -f lavfi -i "sine=frequency=220:duration=12:sample_rate=44100" -ac 2 e2e/tone.wav
# Set CHROME if Chrome isn't /usr/bin/google-chrome. Needs numpy for the exported-audio checks.
import asyncio, json, math, os, struct, subprocess, sys, time, wave
import numpy as np
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
E2E = lambda f: os.path.join(ROOT, 'e2e', f)
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)

PITCH_JS = '''async () => {
  const app = window.__chordRemote.app, out = await app.output();
  const an = out.ctx.createAnalyser(); an.fftSize = 8192; out.gain.connect(an);
  await new Promise((r) => setTimeout(r, 900));
  const x = new Float32Array(an.fftSize); an.getFloatTimeDomainData(x);
  out.gain.disconnect(an);
  const sr = out.ctx.sampleRate, n = 4096;
  let best = 0, lag = 0;
  const r = (L) => { let s = 0, a = 0, b = 0; for (let i = 0; i < n; i++) { s += x[i] * x[i + L]; a += x[i] * x[i]; b += x[i + L] * x[i + L]; } return s / Math.sqrt(a * b + 1e-12); };
  const lo = Math.floor(sr / 1000), hi = Math.floor(sr / 60), vals = [];
  for (let L = lo; L <= hi; L++) vals[L] = r(L);
  for (let L = lo + 1; L < hi; L++) if (vals[L] > 0.8 && vals[L] >= vals[L - 1] && vals[L] >= vals[L + 1]) { lag = L; best = vals[L]; break; }
  if (!lag) return { hz: 0, rms: Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) };
  const a = vals[lag - 1], b = vals[lag], c = vals[lag + 1], d = (a - c) / (2 * (a - 2 * b + c));
  return { hz: sr / (lag + d), corr: best };
}'''

LEVELS_JS = '''async (ms) => {
  const app = window.__chordRemote.app, out = await app.output(), ctx = out.ctx;
  const sp = ctx.createChannelSplitter(2), an = [ctx.createAnalyser(), ctx.createAnalyser()];
  out.gain.connect(sp);
  an.forEach((a, i) => { a.fftSize = 8192; a.smoothingTimeConstant = 0; sp.connect(a, i); });
  const acc = an.map(() => ({ ms: 0, lo: 0, hi: 0 })), bin = ctx.sampleRate / 8192;
  const f = new Float32Array(4096), x = [new Float32Array(8192), new Float32Array(8192)];
  // the difference between the channels, measured in the audio graph so the two sides line up exactly
  const dg = ctx.createGain(), inv = ctx.createGain(), dan = ctx.createAnalyser();
  inv.gain.value = -1; dan.fftSize = 8192; sp.connect(dg, 0); sp.connect(inv, 1); inv.connect(dg); dg.connect(dan);
  const d = new Float32Array(8192);
  let n = 0, xy = 0, xx = 0, yy = 0, dd = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    await new Promise((r) => setTimeout(r, 110));
    an.forEach((a, i) => {
      a.getFloatTimeDomainData(x[i]);
      let s = 0; for (const v of x[i]) s += v * v; acc[i].ms += s / 8192;
      a.getFloatFrequencyData(f);
      for (let k = 1; k < f.length; k++) { const p = Math.pow(10, f[k] / 10), hz = k * bin; if (hz < 250) acc[i].lo += p; else if (hz > 500) acc[i].hi += p; }
    });
    for (let k = 0; k < 8192; k++) { xy += x[0][k] * x[1][k]; xx += x[0][k] * x[0][k]; yy += x[1][k] * x[1][k]; }
    dan.getFloatTimeDomainData(d); for (const v of d) dd += v * v;
    n++;
  }
  out.gain.disconnect(sp);
  const db = (v) => Math.round(10 * Math.log10(v / n + 1e-30) * 10) / 10;
  return { L: { rms: Math.sqrt(acc[0].ms / n), lo: db(acc[0].lo), hi: db(acc[0].hi) }, R: { rms: Math.sqrt(acc[1].ms / n), lo: db(acc[1].lo), hi: db(acc[1].hi) },
    corr: Math.round(xy / Math.sqrt(xx * yy + 1e-20) * 1000) / 1000,
    same: Math.sqrt(dd / n / 8192) / Math.max(Math.sqrt(acc[0].ms / n), Math.sqrt(acc[1].ms / n), 1e-9) };
}'''

async def levels(page, at=0.2):
    '''play from `at` for a moment and measure each output channel'''
    await page.evaluate('(t) => { const P = window.__chordRemote.player; P.seek(t); P.play(); }', at)
    await page.wait_for_timeout(350)
    r = await page.evaluate(LEVELS_JS, 1200)
    await page.evaluate('() => window.__chordRemote.player.pause()')
    return r

def write_sharp_wav(path, hz=446.0, secs=6, sr=44100):
    '''an A played 23 cents sharp of A = 440, with a few harmonics'''
    t = np.arange(int(secs * sr)) / sr
    x = sum(a * np.sin(2 * np.pi * hz * h * t) for h, a in ((1, 0.5), (2, 0.25), (3, 0.12), (4, 0.06)))
    x *= np.minimum(1, t / 0.02) * np.minimum(1, (secs - t) / 0.05)
    pcm = (np.clip(x, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(np.repeat(pcm, 2).tobytes())

def read_wav(path):
    with wave.open(path, 'rb') as w:
        sr, ch, n = w.getframerate(), w.getnchannels(), w.getnframes()
        x = np.frombuffer(w.readframes(n), dtype='<i2').astype(np.float64).reshape(-1, ch) / 32768
    return sr, x

def peak_hz(x, sr):
    seg = x[: 1 << int(math.log2(len(x)))]
    mag = np.abs(np.fft.rfft(seg * np.hanning(len(seg))))
    k = int(np.argmax(mag[1:])) + 1
    a, b, c = np.log(mag[k - 1:k + 2] + 1e-12)
    return (k + 0.5 * (a - c) / (a - 2 * b + c)) * sr / len(seg)

SPEC_PITCH_JS = '''async () => {
  // the peak of the spectrum summed over a few seconds: at 5% speed the stretch smears each moment's
  // pitch on purpose, so this measures where the sound is centred, as the ear does
  const app = window.__chordRemote.app, out = await app.output(), ctx = out.ctx;
  const an = ctx.createAnalyser(); an.fftSize = 32768; an.smoothingTimeConstant = 0; out.gain.connect(an);
  const f = new Float32Array(an.frequencyBinCount), sum = new Float64Array(an.frequencyBinCount), bin = ctx.sampleRate / an.fftSize;
  await new Promise((r) => setTimeout(r, 800));
  for (let k = 0; k < 10; k++) {
    an.getFloatFrequencyData(f);
    for (let i = 0; i < f.length; i++) sum[i] += Math.pow(10, f[i] / 10);
    await new Promise((r) => setTimeout(r, 300));
  }
  out.gain.disconnect(an);
  let best = 0, at = 0;
  for (let i = Math.floor(50 / bin); i < 1000 / bin; i++) if (sum[i] > best) { best = sum[i]; at = i; }
  const a = Math.log(sum[at - 1]), b = Math.log(sum[at]), c = Math.log(sum[at + 1]);
  return { hz: (at + 0.5 * (a - c) / (a - 2 * b + c)) * bin };
}'''

async def state(page):
    return await page.evaluate('''() => { const c = window.__chordRemote; return { kind: c.player.kind, has: c.player.has(), t: c.player.time(), d: c.player.duration(),
        playing: c.player.playing(), rate: c.player.rate, semis: c.player.semis, cents: c.player.cents,
        loop: c.player.loop, sel: c.view.sel, markers: c.doc.markers.length, texts: c.doc.texts.length, loops: c.doc.loops.length }; }''')

async def open_file(page, f):
    await page.set_input_files('#file', f)
    for _ in range(60):
        await page.wait_for_timeout(200)
        st = await state(page)
        if st['has'] and not await page.evaluate("() => !document.querySelector('#empty').hidden"): return st
    return await state(page)

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8767', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True,
                                        args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream',
                                              '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + E2E('tone.wav')])
            ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
            page = await ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto('http://127.0.0.1:8767/app/')

            print('pitch and speed (tone.wav, 220 Hz)')
            st = await open_file(page, E2E('tone.wav'))
            check(st['kind'] == 'audio' and abs(st['d'] - 12) < 0.05, 'decodes a WAV into the stretch player', st['d'])
            await page.keyboard.press('Space'); await page.wait_for_timeout(400)
            r = await page.evaluate(PITCH_JS)
            check(abs(r['hz'] - 220) < 2, 'plays at the original pitch', round(r.get('hz', 0), 1))
            await page.keyboard.press('Control+Digit2'); await page.wait_for_timeout(300)
            r = await page.evaluate(PITCH_JS)
            check(abs(r['hz'] - 220) < 2, 'half speed keeps the pitch', round(r.get('hz', 0), 1))
            a = await state(page); w = time.time(); await page.wait_for_timeout(2000); b2 = await state(page)
            ratio = (b2['t'] - a['t']) / (time.time() - w)
            check(abs(ratio - 0.5) < 0.05, 'half speed advances at half speed', round(ratio, 3))
            await page.keyboard.press('Alt+ArrowUp'); await page.keyboard.press('Alt+ArrowUp'); await page.wait_for_timeout(300)
            r = await page.evaluate(PITCH_JS)
            check(abs(r['hz'] - 246.94) < 2.5, '+2 semitones sounds a whole tone higher', round(r.get('hz', 0), 1))
            await page.evaluate('() => window.__chordRemote.player.setPitch(0, 50)'); await page.wait_for_timeout(300)
            r = await page.evaluate(PITCH_JS)
            check(abs(r['hz'] - 226.45) < 2, '+50 cents of fine tuning', round(r.get('hz', 0), 1))
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setPitch(-12, 0); P.setRate(0.05); }'); await page.wait_for_timeout(500)
            r = await page.evaluate(SPEC_PITCH_JS)
            check(abs(r['hz'] - 110) < 3, '5% speed and an octave down at once (the stretch smears pitch a little this slow)', round(r['hz'], 1))
            a = await state(page); w = time.time(); await page.wait_for_timeout(2000); b2 = await state(page)
            ratio = (b2['t'] - a['t']) / (time.time() - w)
            check(abs(ratio - 0.05) < 0.01, '5% speed advances at a twentieth', round(ratio, 4))
            await page.keyboard.press('Space')

            print('markers, selection and loops (song.wav, 120 bpm)')
            st = await open_file(page, E2E('song.wav'))
            check(st['kind'] == 'audio' and abs(st['rate'] - 1) < 1e-6 and st['semis'] == 0, 'a new recording starts at normal speed and pitch', (st['rate'], st['semis']))
            # tap S M M M on bar lines while playing (bars are 2 s long)
            await page.evaluate('() => window.__chordRemote.player.seek(1.7)')
            await page.keyboard.press('Space')
            for i, k in enumerate(['s', 'm', 'm', 'm']):
                target = 2.0 + 2 * i
                while (await state(page))['t'] < target - 0.01:
                    await page.wait_for_timeout(5)
                await page.keyboard.press(k)
            await page.keyboard.press('Space')
            d = await page.evaluate('() => window.__chordRemote.doc.data()')
            ts = [m['t'] for m in d['markers']]
            check([m['type'] for m in d['markers']] == ['S', 'M', 'M', 'M'] and all(abs(t - (2 + 2 * i)) < 0.12 for i, t in enumerate(ts)), 'S and M while playing drop markers at the playhead', [round(t, 2) for t in ts])
            beats = await page.evaluate('() => window.__chordRemote.doc.beatTimes(32).length')
            check(beats == 12, 'four beats per measure are filled in (the last measure borrows the length of the one before)', beats)
            await page.evaluate('() => window.__chordRemote.player.seek(5.0)')
            await page.keyboard.press('Control+BracketRight'); s1 = await state(page)
            await page.keyboard.press('Control+BracketLeft'); s2 = await state(page)
            await page.keyboard.press('Control+BracketLeft'); s3 = await state(page)
            check(abs(s1['t'] - 6) < 0.15 and abs(s2['t'] - 4) < 0.15 and abs(s3['t'] - 2) < 0.15, 'Ctrl+] and Ctrl+[ step between measures', [round(x['t'], 2) for x in (s1, s2, s3)])
            await page.keyboard.press('BracketRight'); s4 = await state(page)
            check(abs(s4['t'] - 2.5) < 0.15, '] steps to the next beat', round(s4['t'], 2))
            await page.wait_for_timeout(150)
            bpm = await page.text_content('#sBpm')
            check(bpm.endswith('bpm') and abs(float(bpm.split()[0]) - 120) < 5, 'the status bar shows the tempo the measure implies', bpm)
            # double-click between markers selects that stretch, and it loops
            box = await page.locator('#wave').bounding_box()
            x = await page.evaluate('() => window.__chordRemote.view.x(5.2)')
            await page.mouse.dblclick(box['x'] + x, box['y'] + box['height'] * 0.4)
            st = await state(page)
            check(st['sel'] and abs(st['sel']['a'] - 5.0) < 0.15 and abs(st['sel']['b'] - 5.5) < 0.15, 'double-click selects between the nearest marks', st['sel'])
            # drag a selection over 4.0-6.0 s and let it loop
            x0 = await page.evaluate('() => window.__chordRemote.view.x(4.0)'); x1 = await page.evaluate('() => window.__chordRemote.view.x(6.0)')
            await page.mouse.move(box['x'] + x0, box['y'] + box['height'] * 0.4); await page.mouse.down()
            await page.mouse.move(box['x'] + (x0 + x1) / 2, box['y'] + box['height'] * 0.4, steps=4)
            await page.mouse.move(box['x'] + x1, box['y'] + box['height'] * 0.4, steps=4); await page.mouse.up()
            st = await state(page)
            check(st['loop'] and abs(st['loop']['a'] - 4) < 0.1 and abs(st['loop']['b'] - 6) < 0.1, 'dragging selects a passage and loops it', st['loop'])
            await page.evaluate('() => window.__chordRemote.player.play()')
            ts = []
            for _ in range(28):
                await page.wait_for_timeout(100); ts.append((await state(page))['t'])
            await page.evaluate('() => window.__chordRemote.player.pause()')
            check(min(ts) >= 3.95 and max(ts) < 6.06 and any(t2 < t1 for t1, t2 in zip(ts, ts[1:])), 'playback stays inside the loop and wraps', (round(min(ts), 2), round(max(ts), 2)))
            await page.screenshot(path=E2E('t-loop.png'))
            # stored loop
            await page.click('#openFx'); await page.click('.fx-tabs [data-page=misc]'); await page.click('#storeLoop')
            st = await state(page)
            check(st['loops'] == 1, 'the selection can be stored as a named loop', st['loops'])
            await page.screenshot(path=E2E('t-fx-loops.png'))
            await page.click('.fx-tabs [data-page=speed]'); await page.screenshot(path=E2E('t-fx-speed.png'))
            await page.click('.fx-tabs [data-page=tuning]'); await page.screenshot(path=E2E('t-fx-tuning.png'))
            await page.click('#fxClose')
            # text note
            await page.evaluate('() => window.__chordRemote.player.seek(8.2)')
            await page.keyboard.press('Control+KeyT'); await page.wait_for_timeout(150)
            await page.keyboard.type('Bass walks up here')
            await page.click('#pop [data-ok]'); await page.wait_for_timeout(150)
            notes = await page.locator('.tnote').count()
            st = await state(page)
            check(st['texts'] == 1 and notes == 1, 'Ctrl+T adds a text note that shows under the waveform', (st['texts'], notes))
            # marker editing: rename the section via its popover
            xs = await page.evaluate('() => window.__chordRemote.view.x(2.0)')
            await page.mouse.click(box['x'] + xs, box['y'] + 12); await page.wait_for_timeout(150)
            await page.screenshot(path=E2E('t-popover.png'))
            await page.fill('#pop input[type=text]', 'Verse')
            await page.click('#pop [data-ok]')
            lab = await page.evaluate('() => window.__chordRemote.doc.markers[0].label')
            check(lab == 'Verse', 'clicking a marker opens it for naming', lab)
            await page.keyboard.press('m')  # at the playhead (8.2 s)
            n1 = (await state(page))['markers']
            await page.keyboard.press('Control+KeyZ')
            n2 = (await state(page))['markers']
            check(n1 == 5 and n2 == 4, 'Ctrl+Z undoes the last marker', (n1, n2))
            # zoom
            pps0 = await page.evaluate('() => window.__chordRemote.view.pps')
            await page.keyboard.press('Control+ArrowRight'); await page.keyboard.press('Control+ArrowRight')
            pps1 = await page.evaluate('() => window.__chordRemote.view.pps')
            check(pps1 > pps0 * 2, 'Ctrl+→ zooms in', (round(pps0, 1), round(pps1, 1)))
            await page.screenshot(path=E2E('t-zoomed.png'))
            await page.keyboard.press('Control+ArrowLeft'); await page.keyboard.press('Control+ArrowLeft')

            print('remembers work per recording')
            await page.evaluate('() => window.__chordRemote.player.setRate(0.75)')
            await page.wait_for_timeout(900)
            await page.reload(); await page.wait_for_timeout(500)
            st = await open_file(page, E2E('song.wav'))
            d = await page.evaluate('() => window.__chordRemote.doc.data()')
            check(len(d['markers']) == 4 and d['markers'][0].get('label') == 'Verse' and len(d['texts']) == 1 and len(d['loops']) == 1, 'markers, notes and stored loops come back when the file is opened again', (len(d['markers']), len(d['texts']), len(d['loops'])))
            check(abs(st['rate'] - 0.75) < 1e-6, 'so does the speed', st['rate'])

            print('project files')
            proj = E2E('song-test.chordremote')
            with open(proj, 'w') as f:
                json.dump({'app': 'Chord Remote', 'format': 1, 'media': {'kind': 'file', 'name': 'song.wav', 'size': os.path.getsize(E2E('song.wav'))},
                           'doc': {'markers': [{'t': 1.0, 'type': 'S', 'label': 'Intro'}, {'t': 3.0, 'type': 'M'}], 'texts': [{'t': 2, 'text': 'from the project'}]},
                           'fx': {'rate': 0.6, 'semis': -2, 'cents': 0}}, f)
            await page.set_input_files('#file', proj)
            await page.wait_for_timeout(400)
            prompt = await page.evaluate("() => !document.querySelector('#empty').hidden && document.querySelector('#empty h1').textContent")
            check(prompt == 'Find song.wav', 'opening a project in the browser asks for its recording', prompt)
            st = await open_file(page, E2E('song.wav'))
            d = await page.evaluate('() => window.__chordRemote.doc.data()')
            check([m.get('label') for m in d['markers']] == ['Intro', None] and d['texts'][0]['text'] == 'from the project' and abs(st['rate'] - 0.6) < 1e-6 and st['semis'] == -2,
                  'then the project’s markers, notes, speed and pitch apply', (len(d['markers']), st['rate'], st['semis']))
            os.remove(proj)

            print('spectrum, notes and chords (song.wav: Am Dm E Am, two seconds a bar)')
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setRate(1); P.setPitch(0, 0); }')
            async def chord_at(a, b):
                await page.evaluate('([a, b]) => window.__chordRemote.app.setSelection({ a, b })', [a, b])
                await page.wait_for_timeout(350)
                return await page.evaluate("() => [document.querySelector('#specChord').textContent, document.querySelector('#specNotes').textContent]")
            c1, c2, c3 = await chord_at(0.05, 1.9), await chord_at(2.05, 3.9), await chord_at(4.05, 5.9)
            check([c1[0], c2[0], c3[0]] == ['Am', 'Dm', 'E'], 'names the chord in each bar', [c1, c2, c3])
            check('G♯' in c3[1] and 'A♭' not in c3[1], 'spells the notes the way the chord does (G♯ in E major)', c3[1])
            await page.evaluate('() => window.__chordRemote.player.setPitch(-2, 0)')
            c4 = await chord_at(0.05, 1.9)
            check(c4[0] == 'Gm', 'follows the pitch shift: Am two semitones down is Gm', c4)
            await page.evaluate('() => window.__chordRemote.player.setPitch(0, 0)')
            await page.click('#openFx'); await page.click('.fx-tabs [data-page=tuning]')
            await page.select_option('#transpose', 'Bb')
            c5 = await chord_at(0.05, 1.9)
            await page.select_option('#transpose', 'C')
            check(c5[0] == 'Bm', 'names chords for B♭ instruments: concert Am reads Bm', c5)
            await page.click('#fxClose')
            await page.screenshot(path=E2E('t-spectrum.png'))
            await page.click('#tRoll')
            roll = None
            for _ in range(80):
                await page.wait_for_timeout(250)
                roll = await page.evaluate('''() => { const r = window.__chordRemote.app.roll; if (!r) return null;
                    const at = (t) => r.frames[Math.round((t - r.offset) / r.hop)].map((x) => x[0] % 12);
                    return { n: r.frames.length, e: [...new Set([4.4, 4.8, 5.2].flatMap(at))], a: [...new Set([0.4, 0.8, 1.2].flatMap(at))] }; }''')
                if roll: break
            check(roll and roll['n'] > 500 and {4, 8, 11} <= set(roll['e']) and {9, 0, 4} <= set(roll['a']), 'the piano roll finds the notes of E and Am', roll)
            await page.screenshot(path=E2E('t-roll.png'))
            await page.click('#tRoll')

            print('tuning (an A played 23 cents sharp)')
            write_sharp_wav(E2E('sharp.wav'))
            st = await open_file(page, E2E('sharp.wav'))
            await page.click('#openFx'); await page.click('.fx-tabs [data-page=tuning]'); await page.click('#findTuning')
            msg = await page.text_content('#tuneResult')
            check('23 cents sharp' in msg or '24 cents sharp' in msg or '22 cents sharp' in msg, 'finds how far off A = 440 the recording is', msg)
            await page.click('#applyTuning'); await page.click('#fxClose')
            await page.evaluate('() => { const P = window.__chordRemote.player; P.seek(1); P.play(); }'); await page.wait_for_timeout(400)
            r = await page.evaluate(PITCH_JS)
            await page.evaluate('() => window.__chordRemote.player.pause()')
            check(abs(r['hz'] - 440) < 1.5, 'and can retune playback to A = 440', round(r.get('hz', 0), 2))

            print('mix and EQ (song.wav: bass mostly left, chords mostly right)')
            st = await open_file(page, E2E('song.wav'))
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setRate(1); P.setPitch(0, 0); window.__chordRemote.app.setSelection(null); }')
            stereo = await levels(page)
            check(stereo['L']['lo'] - stereo['L']['hi'] > stereo['R']['lo'] - stereo['R']['hi'] + 6 and stereo['same'] > 0.5, 'stereo plays the two channels as they are', stereo)
            await page.keyboard.press('Shift+KeyL'); left = await levels(page)
            check(left['same'] < 1e-3 and abs((left['R']['lo'] - left['R']['hi']) - (stereo['L']['lo'] - stereo['L']['hi'])) < 3, 'Shift+L plays the left channel on both speakers', left)
            await page.keyboard.press('Shift+KeyR'); right = await levels(page)
            check(right['same'] < 1e-3 and abs((right['L']['lo'] - right['L']['hi']) - (stereo['R']['lo'] - stereo['R']['hi'])) < 3, 'Shift+R plays the right channel on both', right)
            await page.click('#openFx'); await page.click('.fx-tabs [data-page=mix]')
            await page.screenshot(path=E2E('t-fx-mix.png'))
            await page.click('#mixMode [data-mode=stereo]')
            await page.click('.fx-tabs [data-page=eq]')
            await page.select_option('#eqPreset', 'isoBass')
            await page.screenshot(path=E2E('t-fx-eq.png'))
            eq = await levels(page)
            check(stereo['R']['hi'] - eq['R']['hi'] > 30 and abs(stereo['L']['lo'] - eq['L']['lo']) < 8, 'the “bass alone” EQ cuts everything above the bass', {'hi drop': round(stereo['R']['hi'] - eq['R']['hi'], 1), 'lo change': round(eq['L']['lo'] - stereo['L']['lo'], 1)})
            # drag the EQ bars flat again by hand: a sweep along the 0 dB line
            box = await page.locator('#eqCanvas').bounding_box()
            y0 = await page.evaluate('''() => { const c = document.querySelector('#eqCanvas'), H = c.clientHeight, top = 14, bot = H - 20; return top + (12 / 42) * (bot - top); }''')
            await page.mouse.move(box['x'] + 3, box['y'] + y0); await page.mouse.down()
            await page.mouse.move(box['x'] + box['width'] - 3, box['y'] + y0, steps=12); await page.mouse.up()
            gains = await page.evaluate('() => window.__chordRemote.app.fxState.eq.gains')
            check(all(g == 0 for g in gains) and len(gains) == 31, 'dragging across the bars sets all 31 bands', gains[:6])
            await page.click('#fxClose')
            st = await open_file(page, E2E('tone.wav'))
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setRate(1); P.setPitch(0, 0); }')
            loud = await levels(page, 1)
            await page.keyboard.press('Shift+KeyK')
            await page.evaluate('() => { const a = window.__chordRemote.app; a.fxState.mix.keepLow = false; a.applyEffects(); }')
            kar = await levels(page, 1)
            check(kar['L']['rms'] < loud['L']['rms'] * 0.01, 'karaoke cancels what is in the centre', (round(loud['L']['rms'], 4), round(kar['L']['rms'], 5)))
            await page.keyboard.press('Shift+KeyS')

            print('export (tone.wav, 2-4 s at half speed, an octave up)')
            await page.evaluate('''() => { const c = window.__chordRemote; c.player.setRate(0.5); c.player.setPitch(12, 0); c.app.setSelection({ a: 2, b: 4 });
                window.showSaveFilePicker = undefined; }''')
            await page.click('#exportBtn'); await page.wait_for_timeout(150)
            await page.screenshot(path=E2E('t-export.png'))
            async with page.expect_download(timeout=30000) as dl:
                await page.click('#pop [data-ok]')
            out = E2E('export.wav')
            await (await dl.value).save_as(out)
            sr, x = read_wav(out)
            dur = len(x) / sr
            check(abs(dur - 4.0) < 0.02, 'the selection comes out twice as long at half speed', round(dur, 3))
            hz = peak_hz(x[int(0.5 * sr):int(3.5 * sr), 0], sr)
            check(abs(hz - 440) < 1.5, 'and an octave up', round(hz, 2))
            mid = np.sqrt(np.mean(x[int(1.5 * sr):int(2.5 * sr), 0] ** 2)); head = np.sqrt(np.mean(x[int(0.02 * sr):int(0.15 * sr), 0] ** 2))
            check(head > mid * 0.5, 'with no gap at the start', (round(float(head), 4), round(float(mid), 4)))
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setRate(1); P.setPitch(0, 0); }')

            print('record (the fake microphone plays tone.wav)')
            await page.click('#recordBtn')
            await page.wait_for_selector('#pop [data-ok]:not([disabled])', timeout=8000)
            await page.screenshot(path=E2E('t-record.png'))
            await page.click('#pop [data-ok]')
            await page.wait_for_timeout(2200)
            label = await page.text_content('#recordText')
            await page.click('#recordBtn')
            for _ in range(50):
                await page.wait_for_timeout(200)
                name = await page.evaluate('() => window.__chordRemote.app.media && window.__chordRemote.app.media.name')
                if name and name.startswith('Recording'): break
            st = await state(page)
            check(label.startswith('Stop 0:0') and name and name.startswith('Recording') and 1.9 < st['d'] < 2.8, 'records from an input and opens it as a new track', (label, name, round(st['d'], 2)))
            await page.evaluate('() => { const P = window.__chordRemote.player; P.seek(0.5); P.play(); }'); await page.wait_for_timeout(400)
            r = await page.evaluate(PITCH_JS)
            await page.evaluate('() => window.__chordRemote.player.pause()')
            check(abs(r['hz'] - 220) < 2, 'the recording plays back what came in', round(r.get('hz', 0), 1))

            print('video file (song.mp4)')
            st = await open_file(page, E2E('song.mp4'))
            check(st['kind'] == 'audio', 'the video’s sound goes through the stretch player', st['kind'])
            vis = await page.evaluate("() => !document.querySelector('#videobox').hidden")
            check(vis, 'the picture shows above the waveform')
            await page.evaluate('() => { const P = window.__chordRemote.player; P.setRate(0.5); P.seek(10); P.play(); }')
            await page.wait_for_timeout(2500)
            sync = await page.evaluate('() => { const v = document.querySelector("video"), P = window.__chordRemote.player; return { v: v.currentTime, a: P.time(), paused: v.paused, rate: v.playbackRate }; }')
            check(abs(sync['v'] - sync['a']) < 0.2 and not sync['paused'] and abs(sync['rate'] - 0.5) < 0.01, 'the picture follows the audio at half speed', sync)
            await page.evaluate('() => window.__chordRemote.player.setRate(0.05)'); await page.wait_for_timeout(1500)
            sync = await page.evaluate('() => { const v = document.querySelector("video"), P = window.__chordRemote.player; return { v: v.currentTime, a: P.time() }; }')
            check(abs(sync['v'] - sync['a']) < 0.15, 'and at 5% speed, stepped', sync)
            await page.evaluate('() => window.__chordRemote.player.pause()')
            await page.screenshot(path=E2E('t-video.png'))

            print('footswitches tab')
            await page.click('#tab-pedals'); await page.wait_for_timeout(300)
            await page.screenshot(path=E2E('t-pedals.png'))
            opts = await page.evaluate("() => [...document.querySelector('#board select.act').options].map(o => o.value)")
            check('nextSection' in opts and 'loopMeasure' in opts and 'jumpNote' in opts and 'jump5' in opts, 'gestures can jump between sections, loop measures and jump to tenths', len(opts))
            await page.click('#tab-track')

            print('number keys, like YouTube')
            dur = await page.evaluate('() => window.__chordRemote.player.duration()')
            await page.keyboard.press('Digit7'); await page.wait_for_timeout(120)
            t7 = await page.evaluate('() => window.__chordRemote.player.time()')
            await page.keyboard.press('Digit0'); await page.wait_for_timeout(120)
            t0 = await page.evaluate('() => window.__chordRemote.player.time()')
            check(abs(t7 - 0.7 * dur) < 0.05 and t0 < 0.05, '7 jumps to 70%, 0 to the start', (round(t7, 2), round(t0, 2), round(dur, 2)))

            print('colours')
            await page.click('#openSettings'); await page.wait_for_timeout(300)
            await page.screenshot(path=E2E('t-settings.png'))
            keys = await page.locator('#keys button').count()
            check(keys >= 40, 'every shortcut is listed and can be changed', keys)
            css = lambda name: page.evaluate(f"() => getComputedStyle(document.documentElement).getPropertyValue('{name}').trim()")
            await page.click('#themes [data-theme=mpc]'); await page.wait_for_timeout(150)
            check(await css('--wave-bg') == '#c3cdb4' and await css('--coat') == '#b5b7b5', 'the MPC2000XL scheme: grey case, green LCD screens', (await css('--coat'), await css('--wave-bg')))
            await page.click('#themes [data-theme=custom]'); await page.wait_for_timeout(150)
            check(not await page.is_hidden('#themeCustom') and await page.locator('#tcGrid input[type=color]').count() == 8, 'Your own: eight colours to pick, starting from the MPC ones', await page.locator('#tcGrid input').count())
            await page.evaluate('''() => { const i = document.querySelector('#tcGrid input[data-k=ink]'); i.value = '#a0a0a0'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }''')
            await page.wait_for_timeout(150)
            warn = await page.text_content('#tcWarn')
            check(await css('--ink') == '#a0a0a0' and 'Hard to read' in warn, 'a picked colour applies at once, and poor contrast is pointed out', warn)
            await page.reload(); await page.wait_for_timeout(1200)
            first = await page.evaluate("() => JSON.parse(localStorage.getItem('chordRemote.themeVars'))['--ink']")
            check(await css('--ink') == '#a0a0a0' and first == '#a0a0a0', 'the scheme is back after a reload, before the app script runs', first)
            await page.click('#openSettings'); await page.wait_for_timeout(200)
            await page.click('#themes [data-theme=classic]'); await page.wait_for_timeout(150)
            check(await css('--coat') == '#1d2c52', 'and back to the Chord Feature colours', await css('--coat'))
            await page.click('#closeSettings')

            check(not errors, 'no page errors', '; '.join(errors[:3]))
            await b.close()
    finally:
        srv.terminate()
    print('\n' + ('all checks passed' if not failures else '%d check(s) failed' % len(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
