# Score test in Chrome: Find bars (one time signature, half and double time), Transcribe, the score strip
# following playback in its middle, clicking to play from a bar, dragging the strip taller, changing the
# instrument, exports, importing an edited score back, and a transcription coming back when the recording
# is opened again.
# Needs: pip install playwright; the test song (node test/make-score-song.js e2e/score-song.wav); and the
# bar finder's weights in e2e/beat-this.onnx (curl -L -o e2e/beat-this.onnx
#   https://github.com/jgorset/beat-this/releases/download/v1.0.0/beat-this.onnx), served to the page from
# here in place of the Hugging Face copy the web app downloads.
# Set CHROME if Chrome isn't /usr/bin/google-chrome. Screenshots go to e2e/score-*.png.
import asyncio, json, os, re, subprocess, sys, time, zipfile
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
            found = await page.evaluate('() => { const f = window.__chordRemote.doc.found; return f && [f.t.length, f.d.length, f.f.length]; }')
            check(found and found[0] == found[1] and found[2] >= 40, 'keeps what it heard (beats, downbeat strengths)', found)

            print('time signature, half and double time')
            bars_of = '() => { const c = window.__chordRemote, ms = c.doc.measures(c.view.duration); return ms.map((m) => m.beats); }'
            beats = await page.evaluate(bars_of)
            check(await T(page, "T.settings.barBeats === 'same'") and all(b == 4 for b in beats[1:]), 'one time signature by default: every bar after the pickup has 4 beats', beats[:6])
            async def tempo():
                return await page.evaluate('() => { const c = window.__chordRemote, g = c.doc.grid; return Math.round(60 / ((g[g.length - 1] - g[0]) / (g.length - 1))); }')
            bpm0, n0 = await tempo(), len(beats)
            await page.click('#scDouble'); await page.wait_for_timeout(400)
            b2 = await page.evaluate(bars_of)
            check(abs(len(b2) - 2 * (n0 - 1) - 1) <= 1 and all(b == 4 for b in b2[1:]) and abs(await tempo() - 2 * bpm0) <= 2, 'double time: twice the bars, still 4/4, twice the tempo', f'{n0} → {len(b2)} bars, {bpm0} → {await tempo()} BPM')
            await page.keyboard.press('Control+z'); await page.wait_for_timeout(300)
            check(len(await page.evaluate(bars_of)) == n0 and await tempo() == bpm0, 'undo puts the bars back')
            await page.click('#scHalf'); await page.wait_for_timeout(400)
            b3 = await page.evaluate(bars_of)
            check(abs(len(b3) - n0 / 2) <= 2 and all(b == 4 for b in b3[1:-1]) and abs(await tempo() - bpm0 / 2) <= 2, 'half time: half the bars, still 4/4, half the tempo', f'{n0} → {len(b3)} bars, {await tempo()} BPM')
            await page.keyboard.press('Control+z'); await page.wait_for_timeout(300)
            await page.click('#scMore'); await page.wait_for_timeout(150)
            await page.select_option('#pop [data-k=barBeats]', '3'); await page.wait_for_timeout(300)
            b4 = await page.evaluate(bars_of)
            check(all(b == 3 for b in b4[1:]), 'a chosen count: 3 beats in every bar', b4[:6])
            await page.select_option('#pop [data-k=barBeats]', 'same'); await page.wait_for_timeout(300)
            await page.keyboard.press('Escape')
            check(await page.evaluate(bars_of) == beats, 'back to one time signature: the same bars as found')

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
            mid = await page.evaluate("() => { const v = document.querySelector('#scView'); return [Math.round(new DOMMatrix(getComputedStyle(document.querySelector('#scHead')).transform).m41 - v.scrollLeft), v.clientWidth]; }")
            check(abs(mid[0] - mid[1] / 2) <= 3, 'while playing, the playhead stays in the middle of the strip', mid)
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

            print('the strip and its controls')
            fit = '''() => { const T = window.__chordRemote.app.transcription, v = document.querySelector('#scView'), ch = [...document.querySelectorAll('#scSheet .score-chunk')];
                const top = Math.min(...ch.map((c) => c.getBoundingClientRect().top)), r = v.getBoundingClientRect();
                return { h: v.clientHeight, content: Math.round(T.view.height()), above: Math.round(top - r.top), zoom: T.view.zoom }; }'''
            a = await page.evaluate(fit)
            check(a['content'] <= a['h'] + 1, 'the score fits the strip\'s height', a)
            g = await page.evaluate("() => { const b = document.querySelector('#scGrip').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }")
            await page.mouse.move(g[0], g[1]); await page.mouse.down(); await page.mouse.move(g[0], g[1] - 60, steps=5); await page.mouse.move(g[0], g[1] - 120, steps=5); await page.mouse.up()
            await page.wait_for_timeout(1500)
            dr = await page.evaluate(fit)
            below = dr['h'] - dr['above'] - dr['content']
            grew = (dr['h'] - 6) / (a['h'] - 6)
            check(dr['h'] > a['h'] + 40 and abs(dr['zoom'] / a['zoom'] - grew) < 0.08 * grew and dr['content'] <= dr['h'] + 1, 'dragging the strip taller draws the score larger with it, still fitting', f'{a["h"]} → {dr["h"]} px, zoom {a["zoom"]:.2f} → {dr["zoom"]:.2f}')
            check(abs(dr['above'] - below) <= 3 or dr['content'] >= dr['h'] - 4, 'the score sits in the middle of the strip', f'{dr["above"]} px above, {below} below')
            check(await page.evaluate('() => window.__chordRemote.app.S.scoreH > 0'), 'the strip keeps the height it was dragged to')
            await page.dblclick('#scGrip'); await page.wait_for_timeout(1200)
            check(await page.evaluate('() => !window.__chordRemote.app.S.scoreH') and (await page.evaluate(fit))['h'] < dr['h'], 'a double-click gives the strip its own height back')
            await page.set_viewport_size({'width': 1243, 'height': 760}); await page.wait_for_timeout(500)
            row = await page.evaluate('''() => ['#scGo', '#scParams', '#scBars', '#scHalf', '#scDouble', '#scInstr', '#scKey', '#scMore', '#scImport', '#scExport'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return Math.round(b.top + b.height / 2); })''')
            check(max(row) - min(row) <= 2, 'the score bar is one row at 1243 px', row)
            hdr = await page.evaluate('''() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { open: r('label[for=file]').right, url: r('#url').left, urlR: r('#url').right, load: r('#srcForm button').left, save: r('#saveProject').left }; }''')
            check(hdr['open'] < hdr['save'] < hdr['url'] and abs(hdr['load'] - hdr['urlR']) <= 1, 'the header: Open… with Save and Export, the link and its Load button together', hdr)
            check(await page.evaluate("() => !document.querySelector('#tLoop') && document.querySelector('#tVideo').disabled"), 'no Loop button; Video is there, off for a recording without a picture')
            await page.set_viewport_size({'width': 1440, 'height': 900}); await page.wait_for_timeout(400)

            print('Parameters')
            await page.click('#scParams'); await page.wait_for_selector('#pop [data-k=source]')
            pm = await page.evaluate('''() => { const p = document.querySelector('#pop'); return { head: p.querySelector('h4').textContent, from: [...p.querySelectorAll('[data-k=source] option')].map((o) => o.value), model: !!p.querySelector('[data-k=engine]'), note: p.textContent.includes('next time you transcribe') }; }''')
            check(pm['head'] == 'Parameters' and pm['from'][0] == 'mix' and not pm['model'] and pm['note'], 'Parameters holds what takes effect the next time you transcribe: From (no Model outside the desktop app)', pm)
            check(await page.evaluate("() => !document.querySelector('#scFrom') && !document.querySelector('#scEngine')"), 'and those are off the bar')
            await page.keyboard.press('Escape')

            print('swing')
            await page.click('#scMore'); await page.wait_for_selector('#pop [data-k=swing]')
            check(await page.input_value('#pop [data-k=swing]') == 'auto' and not await T(page, "/>Swing</.test(T.xml)"), 'swing: automatic, and this straight song has no Swing marking')
            await page.select_option('#pop [data-k=swing]', 'swing')
            ok = await wait_for(page, "T.settings.swing === 'swing' && />Swing</.test(T.xml)", 10)
            st = await page.inner_text('#scStatus')
            check(ok is not None and 'swung 2:1' in st, 'told it swings: a Swing marking, and the status says so', st)
            await page.select_option('#pop [data-k=swing]', 'auto')
            ok = await wait_for(page, "T.settings.swing === 'auto' && !/>Swing</.test(T.xml)", 10)
            check(ok is not None, 'back to automatic')
            await page.keyboard.press('Escape')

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

            print('importing an edited score')
            # what a notation program does to the file on its way back: other divisions, page layout, system
            # breaks, credits; and one note changed
            xml = open(E2E('score-export-xml.musicxml')).read()
            ed = xml.replace('<divisions>12</divisions>', '<divisions>480</divisions>')
            ed = re.sub(r'<duration>(\d+)</duration>', lambda m: f'<duration>{int(m.group(1)) * 40}</duration>', ed)
            ed = ed.replace('<part-list>', '<defaults><page-layout><page-height>1584</page-height><page-width>1224</page-width></page-layout></defaults><credit page="1"><credit-words>Edited</credit-words></credit><part-list>', 1)
            ed = re.sub(r'(<measure number="(\d+)"[^>]*>)', lambda m: m.group(1) + ('<print new-system="yes"/>' if int(m.group(2)) % 4 == 1 else ''), ed)
            ed = ed.replace('<step>C</step><octave>5</octave>', '<step>D</step><octave>5</octave>', 1)
            open(E2E('score-edited.musicxml'), 'w').write(ed)
            with zipfile.ZipFile(E2E('score-edited.mxl'), 'w', zipfile.ZIP_DEFLATED) as z:
                z.writestr('mimetype', 'application/vnd.recordare.musicxml', compress_type=zipfile.ZIP_STORED)
                z.writestr('META-INF/container.xml', '<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>')
                z.writestr('score.xml', ed)
            match = '''() => { const T = window.__chordRemote.app.transcription, sc = T.score, I = T.imported, bars = sc.grid.bars;
                const tAt = (pos) => { let lo = 0; for (let i = 0; i < bars.length; i++) if (bars[i].b0 <= pos) lo = i; const b = bars[lo], k = Math.min(b.beats - 1, Math.floor(pos - b.b0)), f = pos - b.b0 - k; return b.bt[k] + f * (b.bt[k + 1] - b.bt[k]); };
                let hit = 0; const used = new Set();
                for (const n of sc.played) { const t = tAt(n.on / 12); const i = I.notes.findIndex((x, j) => !used.has(j) && x.p === n.p && Math.abs(x.t0 - t) < 0.01); if (i >= 0) { used.add(i); hit++; } }
                return { want: sc.played.length, got: I.notes.length, hit, measures: I.score.count, bars: sc.bars.length }; }'''
            for f in ('score-edited.musicxml', 'score-edited.mxl'):
                await page.set_input_files('#scImportFile', E2E(f))
                ok = await wait_for(page, '!!(T.imported && T.imported.laid) && document.querySelectorAll("#scSheet svg").length > 0', 20)
                await page.wait_for_timeout(800)
                m = await page.evaluate(match)
                check(ok is not None and m['measures'] == m['bars'] and m['got'] == m['want'] and m['hit'] >= m['want'] - 1, f'{f}: every measure on its bar, every note where the score had it (but the one edited)', m)
            status = await page.inner_text('#scStatus')
            check('score-edited.mxl' in status and await page.evaluate("() => document.querySelector('#scInstr').disabled"), 'the pane says what it shows; the transcription settings wait', status)
            check(await T(page, 'T.rollNotes() === T.imported.notes'), 'the piano roll shows the imported notes')
            await page.evaluate('() => window.__chordRemote.player.seek(20)')
            await page.keyboard.press('Space'); await page.wait_for_timeout(1000); await page.keyboard.press('Space'); await page.wait_for_timeout(200)
            loc = await page.evaluate('''() => { const T = window.__chordRemote.app.transcription, c = window.__chordRemote, x = T.view.xAt(c.player.time()), g = T.view.geometry();
                const i = g.findIndex((b) => b && x >= b.x0 && x < b.x1), m = c.doc.locate(c.player.time(), c.view.duration); return [i, m && m.measure]; }''')
            check(loc[0] >= 0 and loc[0] == loc[1], 'the imported score follows playback, bar for bar', loc)
            await page.click('#scExport')
            async with page.expect_download() as dl:
                await page.click('#pop [data-x="midi"]')
            d = await dl.value
            await d.save_as(E2E('score-imported.mid'))
            check(open(E2E('score-imported.mid'), 'rb').read()[:4] == b'MThd', 'the imported score exports as MIDI')
            await page.click('#scExport'); await page.click('#pop [data-x="close"]')
            ok = await wait_for(page, '!T.imported && !!T.score && !document.querySelector("#scInstr").disabled', 10)
            check(ok is not None, 'closing it brings back the transcription')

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
            check(await page.evaluate("() => !document.querySelector('#tVideo').disabled && !document.querySelector('#videobox').hidden"), 'a video shows, with the Video button on')
            await page.click('#tVideo'); await page.wait_for_timeout(300)
            hid = await page.evaluate("() => [document.querySelector('#videobox').hidden, document.querySelector('#tVideo').getAttribute('aria-pressed'), Math.round(document.querySelector('#wave').getBoundingClientRect().height)]")
            await page.click('#tVideo'); await page.wait_for_timeout(300)
            back = await page.evaluate("() => [document.querySelector('#videobox').hidden, Math.round(document.querySelector('#wave').getBoundingClientRect().height)]")
            check(hid[0] and hid[1] == 'false' and not back[0] and hid[2] > back[1], 'Video hides the picture (the waveform takes its room) and shows it again', f'{hid} / {back}')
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
