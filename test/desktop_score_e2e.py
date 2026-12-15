# The score in the desktop app: the bar finder's weights come through the app (a web page can't read
# GitHub's downloads), are checked and kept with the app's data, and are served from there afterwards;
# then Transcribe, and MusicXML, MIDI and PDF saved to disk.
# Runs the packaged build with CHORD_FEATURE_MODEL_URL pointing at a local stand-in for GitHub (serving
# e2e/beat-this.onnx, see score_e2e.py) and CHORD_FEATURE_SAVE_DIR so the save dialogs don't ask.
# Needs: npm run dist:linux; pip install playwright; node test/make-score-song.js e2e/score-song.wav;
# Xvfb when there is no display (xvfb-run python3 test/desktop_score_e2e.py). APP=... picks another binary.
# Deletes the app's kept bar finder first, to download it again.
import asyncio, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
PORT, SRV = 9335, 8793
OUT = tempfile.mkdtemp(prefix='cf-score-')
FLAGS = ['--remote-debugging-port=%d' % PORT] + (['--no-sandbox'] if os.geteuid() == 0 else [])
KEPT = os.path.join(os.path.expanduser('~'), '.config', 'Chord Feature', 'models')
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)

def wait_for_devtools(timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/json/version' % PORT, timeout=1) as r:
                return json.load(r)
        except Exception:
            time.sleep(0.3)
    raise SystemExit('the app did not open its DevTools port')

async def T(page, expr):
    return await page.evaluate('() => { const T = window.__chordRemote.app.transcription, c = window.__chordRemote; return ' + expr + '; }')

async def wait_for(page, expr, timeout=300):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if await T(page, expr): return time.time() - t0
        await page.wait_for_timeout(300)
    return None

async def main():
    shutil.rmtree(KEPT, ignore_errors=True)
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(SRV), '-d', os.path.join(ROOT, 'e2e')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    env = dict(os.environ, CHORD_FEATURE_MODEL_URL=f'http://127.0.0.1:{SRV}/', CHORD_FEATURE_SAVE_DIR=OUT)
    app = subprocess.Popen([APP] + FLAGS, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env)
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
            await page.click('#tab-track')
            cdp = await page.context.new_cdp_session(page)
            docnode = await cdp.send('DOM.getDocument')
            node = await cdp.send('DOM.querySelector', {'nodeId': docnode['root']['nodeId'], 'selector': '#file'})
            await cdp.send('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [os.path.join(ROOT, 'e2e/score-song.wav')]})
            await page.wait_for_timeout(3000)
            # start from nothing: no bars, no kept transcription
            await page.evaluate('async () => { const c = window.__chordRemote; c.doc.clearMarkers(); await c.app.transcription.clearKept(); }')
            if await page.evaluate("() => document.querySelector('#score').hidden"): await page.click('#tScore')

            print('the bar finder, through the app')
            await page.click('#scBars')
            took = await wait_for(page, '!T.job && c.doc.measures(c.view.duration).length > 10 || /Couldn/.test(document.querySelector("#scStatus").textContent)')
            n = await page.evaluate('() => { const c = window.__chordRemote; return c.doc.measures(c.view.duration).length; }')
            status = await page.inner_text('#scStatus')
            check(took is not None and n >= 40, 'finds the bars with weights downloaded through the app', f'{n} measures in {took and round(took)} s {status}')
            kept = os.path.join(KEPT, 'beat-this.onnx')
            check(os.path.exists(kept) and os.path.getsize(kept) == 83008106 and not os.path.exists(kept + '.part'), 'the app keeps the checked file with its data')
            cached = await page.evaluate("async () => !!(await caches.match(location.origin + '/downloads/beat-this.onnx'))")
            check(not cached, 'not kept a second time in the page’s cache storage', cached)
            # served from the kept file now, even with the stand-in gone
            srv.terminate(); srv.wait(5)
            r = await page.evaluate("async () => { const r = await fetch('/downloads/beat-this.onnx'); const b = await r.arrayBuffer(); return [r.status, b.byteLength]; }")
            check(r == [200, 83008106], 'and serves it from there afterwards', r)
            r = await page.evaluate("async () => (await fetch('/downloads/other.onnx')).status")
            check(r == 404, 'only the known models are served', r)

            print('Transcribe and save')
            # Basic Pitch here (under Parameters); MuScriptor has a test of its own
            await page.click('#scParams'); await page.wait_for_selector('#pop [data-k=engine]')
            await page.select_option('#pop [data-k=engine]', 'basic'); await page.keyboard.press('Escape')
            await page.click('#scGo')
            took = await wait_for(page, '!T.job && !!T.score')
            check(took is not None, 'transcribes and writes the score', took and round(took, 1))
            await page.evaluate("() => window.__chordRemote.app.transcription.view && 0")
            for what, name in (('xml', 'score-song.musicxml'), ('midi', 'score-song.mid'), ('pdf', 'score-song.pdf')):
                await page.click('#scExport')
                await page.click(f'#pop [data-x="{what}"]')
                f = os.path.join(OUT, name)
                for _ in range(60):
                    if os.path.exists(f) and os.path.getsize(f) > 0: break
                    await page.wait_for_timeout(250)
                data = open(f, 'rb').read() if os.path.exists(f) else b''
                head = {'xml': b'<?xml', 'midi': b'MThd', 'pdf': b'%PDF'}[what]
                check(data.startswith(head) and len(data) > 1000, f'{name} saved', len(data))
            pdf = open(os.path.join(OUT, 'score-song.pdf'), 'rb').read()
            pages = pdf.count(b'/Type /Page') - pdf.count(b'/Type /Pages')
            check(2 <= pages <= 12, 'the PDF is the score on pages, not the app window', f'{pages} pages')
            subprocess.run(['pdftoppm', '-png', '-r', '50', '-f', '1', '-l', '1', os.path.join(OUT, 'score-song.pdf'), os.path.join(ROOT, 'e2e/desktop-score-pdf')], capture_output=True)
            check(not errors, 'no page errors', errors[:3])
            await browser.close()
    finally:
        app.terminate()
        try: app.wait(5)
        except subprocess.TimeoutExpired: app.kill()
        srv.terminate()
    print('\n' + ('all checks passed' if not failures else '%d check(s) failed' % len(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
