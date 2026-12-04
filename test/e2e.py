# Gesture test in Chrome: the fake microphone plays a recorded run of gestures (made by
# test/make-e2e-wav.js) while a video file plays, and the gestures have to drive the player.
# Needs: pip install playwright; node test/make-e2e-wav.js e2e/performance.wav; the song.mp4 from
# test/track_e2e.py's instructions. Set CHROME if Chrome isn't /usr/bin/google-chrome.
import asyncio, json, os, re, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAV = os.path.join(ROOT, 'e2e/performance.wav')
SONG = os.path.join(ROOT, 'e2e/song.mp4')
WANT = [('Augmented', r'^Paused$'), ('Sus chord', r'^Playing$'), ('Gliss down', r'^Back 5 s$'), ('Gliss up', r'^Forward 5 s$'),
        ('Diminished', r'^Loop from '), ('Diminished', r'^Looping '), ('Semitone', r'^Speed 75%$')]

async def run_gestures(page, shots_prefix):
    """Shared by the browser and desktop tests. Returns a list of failures."""
    fails = []
    # start clean: the app remembers loops and speed per recording, which would change what the gestures do
    await page.evaluate("() => Object.keys(localStorage).filter((k) => k.startsWith('chordRemote.doc')).forEach((k) => localStorage.removeItem(k))")
    await page.set_input_files('#file', SONG)
    for _ in range(60):
        await page.wait_for_timeout(200)
        if await page.evaluate('() => window.__chordRemote.player.has()'): break
    await page.click('#tab-pedals')
    await page.click('#listen')
    t0 = time.time()
    await page.evaluate('() => window.__chordRemote.player.play()')
    seen, last = [], 0
    while time.time() - t0 < 27.5:
        st = await page.evaluate('''() => { const c = window.__chordRemote;
            return { n: c.log.length, g: c.log[0] ? c.log[0].g : '', r: c.log[0] ? c.log[0].result : '', heard: c.log[0] ? c.log[0].heard : '',
                     playing: c.player.playing(), t: +c.player.time().toFixed(2), rate: c.player.rate,
                     loop: c.player.loop, running: c.audio.running }; }''')
        if st['n'] > last:
            last = st['n']
            seen.append(st)
            print(f"{time.time() - t0:6.2f}s  {st['g']}: {st['r']}  ({st['heard']})  playing={st['playing']} t={st['t']} rate={st['rate']} loop={st['loop']}")
            if st['n'] == 5: await page.screenshot(path=os.path.join(ROOT, f'e2e/{shots_prefix}-fire-5.png'))
        await page.wait_for_timeout(150)
    if not seen or not seen[-1]['running']: fails.append('microphone did not open')
    got = [(s['g'], s['r']) for s in seen]
    ok = len(got) == len(WANT) and all(g == wg and re.search(wr, r) for (g, r), (wg, wr) in zip(got, WANT))
    print(('  ok   ' if ok else '  FAIL ') + 'gestures drove the player: ' + '; '.join(f'{g} -> {r}' for g, r in got))
    if not ok: fails.append('gesture sequence')
    final = await page.evaluate('() => { const P = window.__chordRemote.player; return { loop: P.loop, rate: P.rate, playing: P.playing() }; }')
    loop_ok = final['loop'] and final['loop']['b'] > final['loop']['a'] and abs(final['rate'] - 0.75) < 1e-6
    print(('  ok   ' if loop_ok else '  FAIL ') + 'the diminished pair set a loop and the semitone slowed it to 75%: ' + json.dumps(final))
    if not loop_ok: fails.append('final state')
    return fails

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    fails = []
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
            fails += await run_gestures(page, 'browser')
            if errors: fails.append('page errors'); print('  FAIL page errors:', errors[:3])
            await b.close()
    finally:
        srv.terminate()
    print('\n' + ('all checks passed' if not fails else '%d check(s) failed' % len(fails)))
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    asyncio.run(main())
