# MuScriptor in the packaged desktop app: the horn and piano duo (test/make-duo.py) with Horn and Piano chosen,
# the model downloaded through the app after its terms are shown (from a local stand-in for Hugging Face
# serving e2e/muscriptor/<size>/*.onnx, the files of fpp-ableton/muscriptor-onnx) and kept with the app's
# data, transcribed in a worker thread with progress, written as two parts (the horn in F over a piano grand
# staff), kept for next time, and stopped part way.
# Needs: npm run dist:linux; pip install playwright; python3 test/make-duo.py e2e/duo; the model files in
# e2e/muscriptor; Xvfb when there is no display (xvfb-run python3 test/desktop_muscriptor_e2e.py).
# Deletes the app's kept MuScriptor files first, to download them again. SIZE=small tries the small model.
import asyncio, glob, json, os, re, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
SIZE = os.environ.get('SIZE', 'medium')
PORT, SRV = 9339, 8797
FLAGS = ['--remote-debugging-port=%d' % PORT] + (['--no-sandbox'] if os.geteuid() == 0 else [])
KEPT = os.path.join(os.path.expanduser('~'), '.config', 'Chord Feature', 'models')
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)
def wait_for_devtools(timeout=25):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/json/version' % PORT, timeout=1) as r: return json.load(r)
        except Exception: time.sleep(0.3)
    raise SystemExit('the app did not open its DevTools port')
async def T(page, expr):
    return await page.evaluate('() => { const T = window.__chordRemote.app.transcription, c = window.__chordRemote; return ' + expr + '; }')
async def wait_for(page, expr, timeout=900, seen=None):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if seen is not None: seen.add(await page.inner_text('#scStatus'))
        if await T(page, expr): return time.time() - t0
        await page.wait_for_timeout(400)
    return None

async def open_file(page, f):
    cdp = await page.context.new_cdp_session(page)
    docnode = await cdp.send('DOM.getDocument')
    node = await cdp.send('DOM.querySelector', {'nodeId': docnode['root']['nodeId'], 'selector': '#file'})
    await cdp.send('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [f]})
    for _ in range(60):
        await page.wait_for_timeout(250)
        if await page.evaluate("() => window.__chordRemote.player.has() && document.querySelector('#empty').hidden"): return True
    return False

async def main():
    truth = json.load(open(os.path.join(ROOT, 'e2e/duo.json')))
    for f in glob.glob(os.path.join(KEPT, 'muscriptor-*')): os.remove(f)
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(SRV), '-d', os.path.join(ROOT, 'e2e/muscriptor')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    env = dict(os.environ, CHORD_FEATURE_MUSCRIPTOR_URL=f'http://127.0.0.1:{SRV}/', CHORD_FEATURE_MODEL_URL=f'http://127.0.0.1:{SRV + 1}/')
    beat = subprocess.Popen([sys.executable, '-m', 'http.server', str(SRV + 1), '-d', os.path.join(ROOT, 'e2e')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    app = subprocess.Popen([APP] + FLAGS, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    try:
        wait_for_devtools()
        async with async_playwright() as p:
            browser = await p.chromium.connect_over_cdp('http://127.0.0.1:%d' % PORT)
            ctx = browser.contexts[0]
            page = None
            for _ in range(100):
                page = next((pg for pg in ctx.pages if pg.url.startswith('http://127.0.0.1')), None)
                if page: break
                await asyncio.sleep(0.2)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.wait_for_selector('#scGo', state='attached')
            await page.evaluate("(s) => { const a = window.__chordRemote.app; a.S.muscriptorSize = s; a.save(); }", SIZE)
            await page.click('#tab-track')
            check(await open_file(page, os.path.join(ROOT, 'e2e/duo.wav')), 'opens the duo')
            await page.evaluate('async () => { const c = window.__chordRemote; c.doc.clearMarkers(); await c.app.transcription.clearKept(); }')
            if await page.evaluate("() => document.querySelector('#score').hidden"): await page.click('#tScore')

            print('choosing the instruments')
            # (the app's settings carry over from other tests, which may have picked Basic Pitch)
            await page.click('#scParams'); await page.wait_for_selector('#pop [data-k=engine]')
            await page.select_option('#pop [data-k=engine]', 'muscriptor')
            eng = await page.evaluate("() => { const p = document.querySelector('#pop'), e = p.querySelector('[data-k=engine]'), z = p.querySelector('[data-k=size]'); return [!!e && e.value, !!z && !z.closest('label').hidden && z.value]; }")
            check(eng == ['muscriptor', SIZE], 'Parameters: the model, MuScriptor, and its size (desktop app)', eng)
            await page.keyboard.press('Escape')
            opts = await page.evaluate("() => [...document.querySelectorAll('#scInstr option')].map((o) => o.textContent)")
            check(opts[0] == 'Every instrument' and 'Horn in F' in opts and 'Piano' in opts and opts[-1] == 'Several…', 'Instrument lists every instrument, each one, and several', f'{len(opts)} choices')
            await page.select_option('#scInstr', 'several')
            await page.wait_for_selector('#pop .pop-list')
            for g in (22, 0): # the horn, the (acoustic) piano
                await page.click(f'#pop .pop-list input[value="{g}"]')
            await page.click('#pop [data-ok]')
            shown = await page.evaluate("() => document.querySelector('#scInstr').selectedOptions[0].textContent")
            check(await T(page, 'JSON.stringify(T.settings.groups)') == '[0,22]' and shown == 'Piano, Horn in F', 'Several…: Horn and Piano', shown)

            print('the first time: its terms, then the download')
            await page.click('#scGo')
            await page.wait_for_selector('#pop [data-ok]')
            terms = await page.inner_text('#pop')
            check('non-commercial' in terms and 'rights to the music' in terms and 'MB' in terms, 'says what it downloads and on what terms before it does', terms[:80])
            await page.click('#pop [data-ok]')
            seen = set()
            t0 = time.time()
            took = await wait_for(page, '!T.job && !!T.score || /Couldn/.test(document.querySelector("#scStatus").textContent)', seen=seen)
            status = await page.inner_text('#scStatus')
            check(took is not None and await T(page, '!!T.score'), 'transcribes', f'{took and round(took)} s; {status}')
            check(any('Downloading MuScriptor' in x for x in seen) and any('hearing every instrument' in x for x in seen), 'shows the download and the progress', [x[:60] for x in seen if 'MuScriptor' in x][:3])
            sizes = {'medium': (25121019, 315231060), 'small': (23565559, 108492863)}[SIZE]
            kept = [os.path.join(KEPT, f'muscriptor-{SIZE}-cond.onnx'), os.path.join(KEPT, f'muscriptor-{SIZE}-lm-int8.onnx')]
            check(all(os.path.exists(f) for f in kept) and [os.path.getsize(f) for f in kept] == list(sizes) and not glob.glob(os.path.join(KEPT, '*.part')), 'keeps the checked model with the app’s data')

            print('two parts')
            parts = await T(page, 'T.score.parts.map((p) => [p.name, p.clefs.join("+"), p.src.length])')
            check([p[0] for p in parts] == ['Horn in F', 'Piano'] and parts[0][1] == 'G' and parts[1][1] == 'G+F', 'the horn over a piano grand staff', parts)
            notes = await T(page, 'T.notes.map((n) => [n.t0, n.p, n.g])')
            def hits(want, g):
                used, hit = set(), 0
                for n in want:
                    for i, x in enumerate(notes):
                        if i not in used and x[2] == g and x[1] == n['p'] and abs(x[0] - n['t0']) < 0.08: used.add(i); hit += 1; break
                return hit
            hh, ph = hits(truth['horn'], 22), hits(truth['piano'], 0)
            check(hh >= 0.9 * len(truth['horn']) and ph >= 0.9 * len(truth['piano']), 'the horn’s notes in the horn part, the piano’s in the piano part', f'horn {hh}/{len(truth["horn"])}, piano {ph}/{len(truth["piano"])}')
            xml = await T(page, 'T.xml')
            check(len(re.findall('<score-part ', xml)) == 2 and '<transpose><diatonic>-4</diatonic><chromatic>-7</chromatic></transpose>' in xml, 'MusicXML: two parts, the horn written in F')
            check('Horn in F' in status and 'Piano' in status, 'the pane says what it wrote', status)
            check(await page.evaluate("() => document.querySelectorAll('#scSheet svg').length") >= 1, 'the score is drawn')
            await page.screenshot(path=os.path.join(ROOT, 'e2e/desktop-muscriptor.png'))

            print('kept for next time')
            await page.evaluate("() => window.__chordRemote.app.transcription.restore(null)")
            await page.wait_for_timeout(300)
            check(await open_file(page, os.path.join(ROOT, 'e2e/duo.wav')), 'opens it again')
            back = await wait_for(page, '!!T.score && T.meta && T.meta.engine === "muscriptor"', 20)
            check(back is not None and await T(page, 'T.score.parts.length') == 2, 'MuScriptor’s parts come back without transcribing again', back and round(back, 1))

            print('one part out of them')
            await page.select_option('#scInstr', 'g22')
            one = await wait_for(page, '!!T.score && T.score.parts.length === 1', 10)
            status = await page.inner_text('#scStatus')
            check(one is not None and await T(page, 'T.score.parts[0].name') == 'Horn in F' and 'ranscribe again' not in status, 'choosing the horn alone narrows the score to it, with nothing to transcribe again', status[:90])
            await page.select_option('#scInstr', 'g19')
            gone = await wait_for(page, '!T.score && T.why === "parts"', 10)
            msg, status = await page.inner_text('#scEmpty'), await page.inner_text('#scStatus')
            check(gone is not None and 'didn’t write any notes as Trumpet in B♭' in msg and 'Horn in F (48)' in msg and 'Piano (' in msg and 'No bars' not in msg,
                  'an instrument it didn’t write: the pane says so and what it did write (no talk of bars)', msg)
            check('To hear Trumpet in B♭, choose Several…, tick it with everything else that plays' in status, 'and the status says how to hear it', status[-110:])
            print('Several…: the ticks hold however the list closes')
            await page.select_option('#scInstr', 'several'); await page.wait_for_selector('#pop .pop-list')
            for v in ('22', '0', '19'): await page.click(f'#pop input[value="{v}"]')
            await page.keyboard.press('Escape')
            back = await wait_for(page, '!!T.score && T.score.parts.length === 2', 10)
            check(back is not None and await T(page, 'T.settings.groups') == [0, 22] and await page.evaluate("() => document.querySelector('#scInstr').selectedOptions[0].textContent") == 'Piano, Horn in F',
                  'ticked horn and piano, unticked trumpet, closed with Esc: both parts', await T(page, 'T.settings.groups'))

            print('stopping')
            await page.select_option('#scInstr', 'all')
            await page.click('#scGo')
            ok = await wait_for(page, 'T.job && T.job.stage === "run"', 120)
            await page.click('#scGo') # Stop
            stopped = await wait_for(page, '!T.job', 10)
            status = await page.inner_text('#scStatus')
            check(ok is not None and stopped is not None and 'Couldn' not in status and await T(page, 'T.score.parts.length') == 2, 'Stop ends it at once and keeps what was there', status[:80])
            check(not errors, 'no page errors', errors[:3])
            await browser.close()
    finally:
        app.terminate()
        try: app.wait(5)
        except subprocess.TimeoutExpired: app.kill()
        srv.terminate(); beat.terminate()
    print('\n' + ('all MuScriptor checks passed' if not failures else '%d check(s) failed' % len(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
