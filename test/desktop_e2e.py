# Desktop app test: runs the packaged Linux build with a fake microphone (synthesized performance),
# attaches over the DevTools protocol and checks that the gestures drive a local video.
# Needs: npm run dist:linux; pip install playwright; the e2e/ files described in test/e2e.py; Xvfb
# when there is no display (xvfb-run python3 test/desktop_e2e.py).
# APP=path/to/chord-remote picks another binary (default dist/linux-unpacked/chord-remote).
# For the AppImage without FUSE, point APP at a script running
#   NO_CLEANUP=1 exec dist/chord-remote-*.AppImage --appimage-extract-and-run "$@"
# (without NO_CLEANUP the second-launch check deletes the running copy's files).
import asyncio, json, os, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-remote'))
WAV = os.path.join(ROOT, 'e2e/performance.wav')
VID = os.path.join(ROOT, 'e2e/test-video.mp4')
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
    def check(ok, what):
        print(('  ok   ' if ok else '  FAIL ') + what)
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
            await page.wait_for_selector('#listen')
            env = await page.evaluate('''async () => ({ url: location.href, desktop: window.chordRemoteDesktop,
                install: document.querySelector('#install').hidden, ua: navigator.userAgent,
                sw: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0,
                title: document.title,
                font: (await document.fonts.ready, [...document.fonts].filter(f => f.family.replace(/"/g, '') === 'Archivo').map(f => f.status)),
                fontRequests: performance.getEntriesByType('resource').filter(r => /font/.test(r.name)).map(r => r.name) })''')
            print('page:', json.dumps(env))
            check(env['url'] == 'http://127.0.0.1:47219/', 'served from the fixed local address (settings persist)')
            check((env['desktop'] or {}).get('platform') == sys.platform.replace('linux2', 'linux'), 'page knows it runs in the desktop app')
            check(env['install'] is True, 'no "Install app" button')
            check(env['sw'] == 0, 'no service worker registered')
            check('loaded' in env['font'] and all(u.startswith('http://127.0.0.1') for u in env['fontRequests']), 'typeface loads from the app itself')
            check('Electron' not in env['ua'] and 'Remote/' not in env['ua'] and 'Chrome/' in env['ua'], 'plain Chrome user agent')

            # a second launch must hand over to the running window and exit
            second = subprocess.run([APP] + [f for f in FLAGS if not f.startswith('--remote-debugging-port')],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
            check(second.returncode == 0, 'second launch exits (single window)')
            check(app.poll() is None, 'first window still running')

            await page.screenshot(path=os.path.join(ROOT, 'e2e/desktop-empty.png'))
            await page.set_input_files('#file', VID)
            await page.wait_for_timeout(500)
            await page.click('#listen')
            t0 = time.time()
            await page.evaluate('window.__chordRemote.player.play()')
            fired, last_log, final = [], 0, None
            while time.time() - t0 < 27.5:
                st = await page.evaluate('''() => { const c = window.__chordRemote, v = document.querySelector('video');
                    return { paused: v.paused, t: +v.currentTime.toFixed(2), rate: v.playbackRate,
                             loop: [c.loop.a, c.loop.b].map(x => x == null ? null : +x.toFixed(2)), log: c.log.length,
                             last: c.log[0] ? c.log[0].g + ': ' + c.log[0].result + ' (' + c.log[0].heard + ')' : '',
                             running: c.audio.running, device: (document.querySelector('#device') || {}).value }; }''')
                st['wall'] = round(time.time() - t0, 2)
                final = st
                if st['log'] > last_log:
                    last_log = st['log']
                    fired.append(st['last'])
                    print(f"{st['wall']:6.2f}s  {st['last']:<60} paused={st['paused']} t={st['t']} rate={st['rate']} loop={st['loop']}")
                    if st['log'] == 5:
                        await page.wait_for_timeout(120)
                        await page.screenshot(path=os.path.join(ROOT, 'e2e/desktop-fire-5.png'))
                await page.wait_for_timeout(200)
            check(final and final['running'], 'microphone opened through the app\'s permission handler')
            want = ['Augmented', 'Sus chord', 'Gliss down', 'Gliss up', 'Diminished', 'Diminished', 'Semitone']
            # the log is newest-first and we took its newest entry each time, so 'fired' is in firing order
            got = [f.split(':')[0] for f in fired]
            check(got == want, 'gestures in order: ' + ', '.join(got))
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            print('final:', json.dumps(final))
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
