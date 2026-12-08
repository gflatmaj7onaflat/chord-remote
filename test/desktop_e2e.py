# Desktop app test: runs the packaged Linux build with a fake microphone (synthesized performance),
# attaches over the DevTools protocol and checks that the gestures drive a local video.
# Needs: npm run dist:linux; pip install playwright; the e2e/ files described in test/e2e.py; Xvfb
# when there is no display (xvfb-run python3 test/desktop_e2e.py).
# APP=path/to/chord-feature picks another binary (default dist/linux-unpacked/chord-feature).
# For the AppImage without FUSE, point APP at a script running
#   NO_CLEANUP=1 exec dist/chord-feature-*.AppImage --appimage-extract-and-run "$@"
# (without NO_CLEANUP the second-launch check deletes the running copy's files).
import asyncio, json, os, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import run_gestures

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
WAV = os.path.join(ROOT, 'e2e/performance.wav')
PORT = 9333
FLAGS = ['--remote-debugging-port=%d' % PORT, '--use-fake-device-for-media-stream',
         '--use-file-for-fake-audio-capture=' + WAV]
if os.geteuid() == 0:
    FLAGS.append('--no-sandbox')  # Chromium refuses to run as root with its sandbox (only matters in CI containers)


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
    app = subprocess.Popen([APP] + FLAGS, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    failures = []
    def check(ok, what, detail=''):
        print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
        if not ok:
            failures.append(what)
    try:
        info = wait_for_devtools()
        print('runtime:', info.get('Browser'))
        async with async_playwright() as p:
            browser = await p.chromium.connect_over_cdp('http://127.0.0.1:%d' % PORT)
            ctx = browser.contexts[0]
            page = None
            for _ in range(100):
                page = next((pg for pg in ctx.pages if pg.url.startswith('http://127.0.0.1')), None)
                if page:
                    break
                await asyncio.sleep(0.2)
            check(page is not None, 'window opens the app page')
            if page is None:
                return
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.wait_for_selector('#listen', state='attached')
            env = await page.evaluate('''async () => ({ url: location.href, desktop: window.chordRemoteDesktop,
                install: document.querySelector('#install').hidden, ua: navigator.userAgent,
                sw: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0,
                title: document.title,
                font: (await document.fonts.ready, [...document.fonts].filter(f => ['PP Kyoto', 'Archivo'].includes(f.family.replace(/"/g, '')) && f.status === 'loaded').map(f => f.family.replace(/"/g, '')).sort()),
                fontRequests: performance.getEntriesByType('resource').filter(r => /font/.test(r.name)).map(r => r.name) })''')
            print('page:', json.dumps(env))
            check(env['url'] == 'http://127.0.0.1:47219/', 'served from the fixed local address (settings persist)')
            check((env['desktop'] or {}).get('platform') == sys.platform.replace('linux2', 'linux'), 'page knows it runs in the desktop app')
            check(env['install'] is True, 'no "Install app" button')
            check(env['sw'] == 0, 'no service worker registered')
            check(env['font'] == ['Archivo', 'PP Kyoto'] and all(u.startswith('http://127.0.0.1') for u in env['fontRequests']), 'both typefaces load from the app itself', env['font'])
            check(env['title'] == 'Chord Feature', 'the window is called Chord Feature', env['title'])
            check('Electron' not in env['ua'] and 'Remote/' not in env['ua'] and 'Chrome/' in env['ua'], 'plain Chrome user agent')

            # a second launch must hand over to the running window and exit
            second = subprocess.run([APP] + [f for f in FLAGS if not f.startswith('--remote-debugging-port')],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
            check(second.returncode == 0, 'second launch exits (single window)')
            check(app.poll() is None, 'first window still running')

            await page.screenshot(path=os.path.join(ROOT, 'e2e/desktop-empty.png'))
            fails = await run_gestures(page, 'desktop')
            for f in fails: failures.append(f)
            # pick the file the way a native dialog does (Playwright's own upload sends bytes, not a path)
            cdp = await page.context.new_cdp_session(page)
            docnode = await cdp.send('DOM.getDocument')
            node = await cdp.send('DOM.querySelector', {'nodeId': docnode['root']['nodeId'], 'selector': '#file'})
            await cdp.send('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [os.path.join(ROOT, 'e2e/song.mp4')]})
            await page.wait_for_timeout(2500)
            media = await page.evaluate('() => window.__chordRemote.app.media')
            check(bool(media and media.get('path')) and media['path'].endswith('song.mp4'), 'the app knows where an opened file lives (for projects)', media and media.get('path'))
            # a project file next to its recording opens the recording through the app (and one saved
            # by Chord Remote, before the rename, still does)
            for ext, name in (('chordfeature', 'Chord Feature'), ('chordremote', 'Chord Remote')):
                proj = os.path.join(ROOT, 'e2e/desktop-test.' + ext)
                with open(proj, 'w') as f:
                    json.dump({'app': name, 'format': 1, 'media': {'kind': 'file', 'name': 'song.mp4', 'path': '/nowhere/song.mp4'}, 'doc': {'markers': [{'t': 2, 'type': 'S', 'label': 'Intro'}]}}, f)
                r = await page.evaluate('async (p) => { const r = await window.chordRemoteDesktop.readProjectMedia(p); return r && { name: r.name, path: r.path, n: r.bytes ? r.bytes.byteLength : 0, missing: r.missing }; }', proj)
                check(bool(r and r.get('n', 0) > 100000 and r.get('name') == 'song.mp4'), f'a .{ext} project finds its recording beside it when the saved path is gone', r)
                os.remove(proj)
            bad = await page.evaluate('async () => window.chordRemoteDesktop.readProjectMedia("/etc/passwd")')
            check(bad is None, 'only project files can be asked for their recording', bad)
            # a lick's recording is read from where it was opened, and only audio or video files are
            song = os.path.join(ROOT, 'e2e/song.mp4')
            r = await page.evaluate('async (p) => { const r = await window.chordRemoteDesktop.readMedia(p); return r && { name: r.name, n: r.bytes ? r.bytes.byteLength : 0 }; }', song)
            check(bool(r and r['name'] == 'song.mp4' and r['n'] > 100000), 'a lick’s recording opens from its path', r)
            bad = await page.evaluate('async () => [await window.chordRemoteDesktop.readMedia("/etc/passwd"), await window.chordRemoteDesktop.readMedia("relative/song.mp4")]')
            check(bad == [None, None], 'only audio and video files, by full path', bad)
            bad = await page.evaluate('async () => window.chordRemoteDesktop.saveAudio("not audio", { auto: true })')
            check(bad is None, 'saving audio only accepts audio bytes', bad)
            # the pedals are renders: served as WebP, and they decode
            names = sorted(f for f in os.listdir(os.path.join(ROOT, 'src/pedals')) if f.endswith('.webp'))
            art = await page.evaluate('''async (names) => Promise.all(names.map(async (f) => {
              const r = await fetch(`/pedals/${f}`); const im = new Image(); im.src = URL.createObjectURL(await r.blob()); await im.decode();
              return [r.headers.get('content-type'), im.naturalWidth]; }))''', names)
            check(len(art) >= 8 and all(t == 'image/webp' and w > 100 for t, w in art), 'the pedal renders are served as WebP and decode', art)
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            await browser.close()
    finally:
        app.terminate()
        try:
            app.wait(5)
        except subprocess.TimeoutExpired:
            app.kill()
    print('\n' + ('all checks passed' if not failures else '%d check(s) failed' % len(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
