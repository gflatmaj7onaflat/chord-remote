# Browser test: fake microphone = synthesized performance, real Chrome, real page.
# Needs: pip install playwright; node test/make-e2e-wav.js e2e/performance.wav;
#        ffmpeg -f lavfi -i testsrc=duration=90:size=640x360:rate=25 -c:v libx264 -pix_fmt yuv420p e2e/test-video.mp4
# Set CHROME to your Chrome/Chromium binary if it isn't /usr/bin/google-chrome.
import asyncio, json, subprocess, sys, time, os
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAV = os.path.join(ROOT, 'e2e/performance.wav')
VID = os.path.join(ROOT, 'e2e/test-video.mp4')

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True, args=[
                '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
                f'--use-file-for-fake-audio-capture={WAV}', '--autoplay-policy=no-user-gesture-required'])
            page = await b.new_page(viewport={'width': 1440, 'height': 900})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto('http://localhost:8765/app/')
            await page.screenshot(path=os.path.join(ROOT, 'e2e/0-empty.png'))
            await page.set_input_files('#file', VID)
            await page.wait_for_timeout(500)
            await page.click('#listen')
            t0 = time.time()
            await page.evaluate('window.__chordRemote.player.play()')
            timeline, shots = [], {}
            last_log = 0
            while time.time() - t0 < 27.5:
                st = await page.evaluate('''() => { const c = window.__chordRemote, v = document.querySelector('video');
                    return { paused: v.paused, t: +v.currentTime.toFixed(2), rate: v.playbackRate, loop: [c.loop.a, c.loop.b].map(x => x == null ? null : +x.toFixed(2)),
                             log: c.log.length, last: c.log[0] ? c.log[0].g + ': ' + c.log[0].result + ' (' + c.log[0].heard + ')' : '',
                             readout: document.querySelector('#readout').textContent, status: document.querySelector('#status').textContent,
                             running: c.audio.running }; }''')
                st['wall'] = round(time.time() - t0, 2)
                timeline.append(st)
                if st['log'] > last_log:
                    last_log = st['log']
                    print(f"{st['wall']:6.2f}s  {st['last']:<60} video paused={st['paused']} t={st['t']} rate={st['rate']} loop={st['loop']}")
                    if st['log'] in (1, 5):
                        await page.wait_for_timeout(120)
                        await page.screenshot(path=os.path.join(ROOT, f"e2e/fire-{st['log']}.png"))
                if 4.4 < st['wall'] < 4.8 and 'hearing' not in shots:
                    shots['hearing'] = 1
                await page.wait_for_timeout(200)
            print('\nerrors:', errors or 'none')
            print('final:', json.dumps(timeline[-1]))
            await page.click('#openSettings'); await page.wait_for_timeout(400)
            await page.screenshot(path=os.path.join(ROOT, 'e2e/settings.png'))
            await b.close()
    finally:
        srv.terminate()

asyncio.run(main())
