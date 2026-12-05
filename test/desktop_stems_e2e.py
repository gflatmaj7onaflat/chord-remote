# Stems in the desktop app: the packaged build has the threads and WebGPU switches a web page can't
# set for itself, so separating there runs on several threads without cross-origin isolation (which
# would break the YouTube player), and a software WebGPU adapter is passed over for the processor.
# Separates e2e/short.wav with stand-in weights from a local Hugging Face stand-in (see stems_e2e.py).
# Needs: npm run dist:linux; pip install playwright; Xvfb when there is no display
# (xvfb-run python3 test/desktop_stems_e2e.py). APP=... picks another binary, HF_DIR the weights.
import asyncio, json, os, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
HF_DIR = os.environ.get('HF_DIR', '/tmp/fakehf')
PORT, HF_PORT = 9334, 8792
FLAGS = ['--remote-debugging-port=%d' % PORT] + (['--no-sandbox'] if os.geteuid() == 0 else [])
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

async def main():
    # only the Hugging Face stand-in is needed; the app serves itself
    hf = subprocess.Popen([sys.executable, os.path.join(ROOT, 'test/stems_server.py'), '0', str(HF_PORT), HF_DIR], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    app = subprocess.Popen([APP] + FLAGS, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        info = wait_for_devtools()
        print('runtime:', info.get('Browser'))
        async with async_playwright() as p:
            browser = await p.chromium.connect_over_cdp('http://127.0.0.1:%d' % PORT)
            ctx = browser.contexts[0]
            page = None
            for _ in range(100):
                page = next((pg for pg in ctx.pages if pg.url.startswith('http://127.0.0.1')), None)
                if page: break
                await asyncio.sleep(0.2)
            if page is None:
                check(False, 'window opens the app page'); return
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.wait_for_function('window.__chordRemote')
            env = await page.evaluate('''async () => {
                const w = new Worker(URL.createObjectURL(new Blob(['postMessage(typeof SharedArrayBuffer)'], { type: 'text/javascript' })));
                const inWorker = await new Promise((r) => { w.onmessage = (e) => r(e.data); });
                let adapter = null;
                try { const a = navigator.gpu && await navigator.gpu.requestAdapter(); adapter = a ? [a.info.vendor, a.info.architecture].join('/') : null; } catch (e) { adapter = 'error'; }
                return { sab: typeof SharedArrayBuffer, inWorker, isolated: self.crossOriginIsolated, adapter }; }''')
            print('page:', json.dumps(env))
            check(env['sab'] == 'function' and env['inWorker'] == 'function', 'threads are available to the stems worker', env)
            check(env['isolated'] is False, 'without cross-origin isolation (YouTube still embeds)')
            await page.evaluate(f"""async () => {{ const c = window.__chordRemote; await c.stemStore.clear(); await caches.delete('chord-remote-models-v1');
                c.app.stems.modelBase = 'http://127.0.0.1:{HF_PORT}/hf/'; }}""")
            # open the clip the way a native dialog does
            cdp = await page.context.new_cdp_session(page)
            doc = await cdp.send('DOM.getDocument')
            node = await cdp.send('DOM.querySelector', {'nodeId': doc['root']['nodeId'], 'selector': '#file'})
            await cdp.send('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [os.path.join(ROOT, 'e2e/short.wav')]})
            for _ in range(100):
                await page.wait_for_timeout(200)
                if await page.evaluate('() => !!window.__chordRemote.app.stems.key'): break
            # clicks go through the page: Playwright's own clicks can stall on an Electron window it didn't open
            await page.evaluate("() => { document.querySelector('#tab-track').click(); window.__chordRemote.app.openFx('stems'); }")
            await page.evaluate("() => document.querySelector('#stemsGo').click()")
            seen, t0, st = set(), time.time(), {}
            while time.time() - t0 < 900:
                st = await page.evaluate('() => { const s = window.__chordRemote.app.stems, x = s.status(); return { loaded: s.loaded, text: x && x.text, err: s.error && s.error.msg }; }')
                if st['text']: seen.add(st['text'].split(':')[0])
                if st['loaded'] or st['err']: break
                await page.wait_for_timeout(500)
            print('    stages:', sorted(seen), f'{time.time() - t0:.0f} s')
            check(st.get('loaded') and not st.get('err'), 'separates and loads the stems', st.get('err') or '')
            threads = next((s for s in seen if s.startswith('Separating on the processor')), '')
            n = os.cpu_count() or 2
            want = n if n <= 4 else min(12, n - 1)
            check(f'({want} thread' in threads, f'runs on {want} threads', threads)
            check(not any('graphics card' in s for s in seen), 'passes over the software WebGPU adapter')
            await page.screenshot(path=os.path.join(ROOT, 'e2e/desktop-stems.png'))
            # stored in the app's own storage: back after a reload
            await page.reload()
            await page.wait_for_function('window.__chordRemote')
            node = await cdp.send('DOM.querySelector', {'nodeId': (await cdp.send('DOM.getDocument'))['root']['nodeId'], 'selector': '#file'})
            await cdp.send('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [os.path.join(ROOT, 'e2e/short.wav')]})
            ok = False
            for _ in range(75):
                await page.wait_for_timeout(200)
                ok = await page.evaluate('() => window.__chordRemote.app.stems.loaded')
                if ok: break
            check(ok, 'the stems are kept by the app and come back with the recording')
            bad = await page.evaluate('async () => window.chordRemoteDesktop.saveAudioFiles([{ name: "x.wav", bytes: "not audio" }])')
            check(bad is None, 'saving several files only accepts audio bytes', bad)
            bad = await page.evaluate('async () => window.chordRemoteDesktop.saveAudioFiles("nope")')
            check(bad is None, 'and only a list of files', bad)
            await page.evaluate('async () => { await window.__chordRemote.app.stems.remove(); }')
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            await browser.close()
    finally:
        app.terminate()
        try: app.wait(5)
        except subprocess.TimeoutExpired: app.kill()
        hf.terminate()
    print('\n' + ('all desktop stems checks passed' if not failures else '%d check(s) failed' % len(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
