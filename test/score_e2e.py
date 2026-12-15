# Score test in Chrome: Find bars, Transcribe, the score strip following playback, clicking to play from a
# bar, changing the instrument, exports, and a transcription coming back when the recording is opened again.
# Needs: pip install playwright; the test song (node test/make-score-song.js e2e/score-song.wav); and the
# bar finder's weights in e2e/beat-this.onnx (curl -L -o e2e/beat-this.onnx
#   https://github.com/jgorset/beat-this/releases/download/v1.0.0/beat-this.onnx), served to the page from
# here in place of the Hugging Face copy the web app downloads.
# Set CHROME if Chrome isn't /usr/bin/google-chrome. Screenshots go to e2e/score-*.png.
import asyncio, json, os, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
E2E = lambda f: os.path.join(ROOT, 'e2e', f)
PORT = 8769
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)

MODEL = {'url': f'http://127.0.0.1:{PORT}/e2e/beat-this.onnx', 'size': 83008106,
         'sha256': '5d8a94ce99fb33a6b26df6f6d8076decd52b8fd9439e3206d9b8bcdb1c2881bd', 'cache': True, 'host': 'the test server'}

async def T(page, expr):
    return await page.evaluate('() => { const T = window.__chordRemote.app.transcription, c = window.__chordRemote; return ' + expr + '; }')

async def wait_for(page, expr, timeout=240):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if await T(page, expr): return time.time() - t0
        await page.wait_for_timeout(250)
    return None

async def open_file(page, f):
    await page.set_input_files('#file', f)
    for _ in range(80):
        await page.wait_for_timeout(200)
        if await page.evaluate("() => window.__chordRemote.player.has() && document.querySelector('#empty').hidden"): return True
    return False

async def main():
    truth = json.load(open(E2E('score-song.json')))
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True,
                                        args=['--autoplay-policy=no-user-gesture-required'])
            ctx = await b.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
            page = await ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto(f'http://127.0.0.1:{PORT}/app/')
            await page.evaluate('''async () => { localStorage.clear(); const r = await navigator.storage.getDirectory();
                for await (const k of r.keys()) await r.removeEntry(k, { recursive: true }); for (const k of await caches.keys()) await caches.delete(k); }''')
            await page.reload()
            await page.evaluate('(m) => { window.__chordRemote.app.transcription.beatModel = m; }', MODEL)

            print('the score pane')
            check(await open_file(page, E2E('score-song.wav')), 'opens the test song')
            await page.click('#tScore')
            check(await page.evaluate("() => !document.querySelector('#score').hidden"), 'Score shows the pane')
            empty = await page.inner_text('#scEmpty')
            check('Transcribe' in empty, 'an empty pane says what to do', empty)

            print('Find bars')
            await page.click('#scBars')
            took = await wait_for(page, '!T.job && c.doc.measures(c.view.duration).length > 10 || /Couldn/.test(document.querySelector("#scStatus").textContent)')
            ms = await page.evaluate('() => { const c = window.__chordRemote; return c.doc.measures(c.view.duration).map((m) => ({ t: m.t0, beats: m.beats })); }')
            status = await page.inner_text('#scStatus')
            check(took is not None and len(ms) > 10, 'finds the bars (downloads the bar finder first)', f'{len(ms)} measures in {took and round(took)} s; {status}')
            hits = sum(1 for t in truth['bars'] if any(abs(m['t'] - t) < 0.03 for m in ms))
            check(hits == len(truth['bars']), 'a measure marker on every bar', f'{hits}/{len(truth["bars"])}')
            check(ms and abs(ms[0]['t'] - truth['pickup']) < 0.04 and ms[0]['beats'] == 1 and ms[1]['beats'] == 4, 'the pickup beat is a one-beat measure', ms[:2])
            grid = await page.evaluate('() => window.__chordRemote.doc.grid.length')
            check(grid >= 60, 'keeps the beats it heard', grid)
            cached = await page.evaluate("async () => !!(await (await caches.open('chord-remote-models-v1')).match(window.__chordRemote.app.transcription.beatModel.url))")
            check(cached, 'keeps the downloaded bar finder in the cache')

            print('Transcribe')
            t0 = time.time()
            await page.click('#scGo')
            took = await wait_for(page, '!T.job && !!T.score || /Couldn/.test(document.querySelector("#scStatus").textContent)')
            status = await page.inner_text('#scStatus')
            check(took is not None and await T(page, '!!T.score'), 'hears the notes and writes the score', f'{took and round(took, 1)} s; {status}')
            notes = await T(page, 'T.notes')
            def recall(played, tol=0.06):
                used, hit = set(), 0
                for n in played:
                    for i, f in enumerate(notes):
                        if i not in used and f['p'] == n['p'] and abs(f['t0'] - n['t0']) < tol: used.add(i); hit += 1; break
                return hit / len(played)
            rm, rb = recall(truth['melody']), recall(truth['bass'])
            check(rm > 0.9, 'melody notes heard (right pitch, start within 60 ms)', f'{rm:.0%}')
            check(rb > 0.85, 'bass notes heard', f'{rb:.0%}')
            svg = await page.evaluate("() => document.querySelectorAll('#scSheet svg').length")
            check(svg >= 1, 'the score is engraved', svg)
            xml = await T(page, 'T.xml')
            check('<measure number="0" implicit="yes">' in xml, 'the pickup is measure 0')
            # the melody's rhythm on the score: melody notes (above middle C) against what was played, bar by bar
            played = await T(page, 'T.score.played.map((n) => [n.on, n.off, n.p])')
            b0 = await T(page, 'T.score.grid.bars[T.score.start + 1].b0 * 12')
            mel = [x for x in played if x[2] >= 60]
            want = [(round((n['t0'] - truth['bars'][0]) / (60 / truth['bpm']) * 12), n['p']) for n in truth['melody']]
            got = {(x[0] - b0, x[2]) for x in mel}
            exact = sum(1 for w in want if w in got)
            check(exact / len(want) > 0.9, 'melody rhythm on the score: starts on the right sixteenth or triplet', f'{exact}/{len(want)}')
            trip = xml.count('<tuplet type="start"')
            check(trip >= 8, 'the played triplets are triplets', trip)
            await page.screenshot(path=E2E('score-strip.png'))
            # a long score is engraved in stretches side by side: every bar placed, left to right
            geo = await T(page, 'T.view.geometry().map((g) => g && [Math.round(g.x0), Math.round(g.x1)])')
            chunks = await page.evaluate("() => document.querySelectorAll('#scSheet .score-chunk').length")
            placed = all(g for g in geo) and all(geo[i][1] <= geo[i + 1][0] + 1 for i in range(len(geo) - 1))
            check(chunks >= 2 and placed, 'a long score: every bar placed, in order, across stretches', f'{len(geo)} bars in {chunks} stretches')
            join = await page.evaluate('''() => { const T = window.__chordRemote.app.transcription, g = T.view.geometry(), v = document.querySelector('#scView');
                v.scrollLeft = g[24].x0 - v.clientWidth / 2; return v.scrollLeft; }''')
            await page.wait_for_timeout(200)
            await page.screenshot(path=E2E('score-join.png'))

            print('following playback')
            await page.evaluate('() => window.__chordRemote.player.seek(8)')
            await page.wait_for_timeout(300)
            x1 = await page.evaluate("() => new DOMMatrix(getComputedStyle(document.querySelector('#scHead')).transform).m41")
            await page.keyboard.press('Space'); await page.wait_for_timeout(1500); await page.keyboard.press('Space')
            await page.wait_for_timeout(200)
            x2 = await page.evaluate("() => new DOMMatrix(getComputedStyle(document.querySelector('#scHead')).transform).m41")
            shown = await page.evaluate("() => !document.querySelector('#scHead').hidden")
            check(shown and x2 > x1 + 20, 'the playhead moves through the bars', f'{round(x1)} → {round(x2)} px')
            # click the score where the bar after next begins: playback jumps there
            target = await page.evaluate('''() => { const c = window.__chordRemote, ms = c.doc.measures(c.view.duration), t = c.player.time();
                const m = ms.find((x) => x.t0 > t + 2.5); return m ? m.t0 : null; }''')
            at = await page.evaluate('''(t) => { const T = window.__chordRemote.app.transcription, r = document.querySelector('#scSheet').getBoundingClientRect(),
                v = document.querySelector('#scView').getBoundingClientRect(); return { x: r.left + T.view.xAt(t + 0.01), y: v.y + v.height * 0.55, w: v.right }; }''', target)
            check(at['x'] < at['w'], 'the next bars are in view', round(at['x']))
            await page.mouse.click(at['x'] + 1, at['y'])
            await page.wait_for_timeout(200)
            after = await page.evaluate('() => window.__chordRemote.player.time()')
            check(abs(after - target) < 0.15, 'a click on a bar of the score plays from there', f'bar at {target:.2f} s, now {after:.2f} s')

            print('settings')
            n_auto = len(notes)
            await page.select_option('#scInstr', 'bass')
            ok = await wait_for(page, "T.settings.instrument === 'bass' && /<clef-octave-change>-1/.test(T.xml)", 10)
            n_bass = await T(page, 'T.notes.length')
            high = await T(page, 'T.notes.filter((n) => n.p > 67).length')
            check(ok is not None and high == 0 and n_bass < n_auto, 'Bass: bass clef 8vb, only the bass range, decoded again without the network', f'{n_auto} → {n_bass} notes')
            await page.select_option('#scInstr', 'auto')
            await page.select_option('#scKey', '-1,major')
            ok = await wait_for(page, "/<fifths>-1<\\/fifths>/.test(T.xml)", 10)
            check(ok is not None, 'a chosen key goes into the score')
            await page.select_option('#scKey', 'auto')
            await wait_for(page, "/<fifths>0<\\/fifths>/.test(T.xml)", 10)

            print('exports')
            await page.evaluate('() => { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; }')
            for what, ext in (('xml', 'musicxml'), ('midi', 'mid'), ('played', 'mid')):
                await page.click('#scExport')
                async with page.expect_download() as dl:
                    await page.click(f'#pop [data-x="{what}"]')
                d = await dl.value
                path = E2E(f'score-export-{what}.{ext}')
                await d.save_as(path)
                data = open(path, 'rb').read()
                if ext == 'musicxml':
                    wf = subprocess.run(['xmllint', '--noout', path], capture_output=True).returncode == 0
                    check(wf and b'<score-partwise' in data, 'MusicXML export is a well-formed score', len(data))
                else:
                    check(data[:4] == b'MThd' and b'MTrk' in data and len(data) > 500, f'MIDI export ({what})', len(data))

            print('kept for next time')
            await page.reload()
            await page.evaluate('(m) => { window.__chordRemote.app.transcription.beatModel = m; }', MODEL)
            t0 = time.time()
            check(await open_file(page, E2E('score-song.wav')), 'opens the song again')
            back = await wait_for(page, '!!T.score && !T.job', 20)
            n_back = await T(page, 'T.notes.length')
            check(back is not None and n_back == n_auto, 'the transcription comes back without transcribing again', f'{n_back} notes in {back and round(back, 1)} s')
            ms2 = await page.evaluate('() => { const c = window.__chordRemote; return c.doc.measures(c.view.duration).length; }')
            check(ms2 == len(ms), 'and so do the bars', ms2)
            await page.keyboard.press('Control+z')
            await page.wait_for_timeout(300)
            check(await page.evaluate('() => window.__chordRemote.doc.markers.length') <= len(ms), 'undo is available after reopening')

            print('a video, in a smaller window')
            # the waveform used to spill over the Score pane's buttons once a video took its share of a short window
            check(await open_file(page, E2E('song.mp4')), 'opens a video file')
            for h, spec in ((640, False), (727, True)):
                await page.set_viewport_size({'width': 1243, 'height': h})
                if await page.evaluate("() => document.querySelector('#spec').hidden") == spec: await page.click('#tSpec')
                await page.wait_for_timeout(400)
                reach = await page.evaluate('''() => ['#scGo', '#scBars', '#scInstr', '#scExport', '#statusbar'].map((s) => { const el = document.querySelector(s), b = el.getBoundingClientRect();
                    const h = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return h === el || el.contains(h); })''')
                sizes = await page.evaluate('''() => ['#work', '#videobox', '#wave', '#scView'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().height))''')
                check(all(reach) and sizes[1] + 7 + sizes[2] <= sizes[0] + 1, f'video and score{" and spectrum" if spec else ""} in 1243×{h}: every control reachable, the waveform fits', f'{reach}, work/video/wave/score {sizes}')
            await page.click('#scGo')
            took = await wait_for(page, '!T.job && !!T.score || /Couldn/.test(document.querySelector("#scStatus").textContent)', 180)
            n = await T(page, 'T.notes ? T.notes.length : 0')
            check(took is not None and n > 20, 'a video file transcribes (bars found first)', f'{n} notes in {took and round(took)} s')

            check(not errors, 'no page errors', errors[:4])
            await b.close()
    finally:
        srv.terminate()
    print('FAILED: ' + ', '.join(failures) if failures else 'all score checks passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
