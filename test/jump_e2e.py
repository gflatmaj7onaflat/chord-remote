# Your voicings and the jump note, end to end: a voicing is picked on the keyboard in the browser, then a
# scripted performance plays through a fake microphone.
# Needs: node test/make-jump-wav.js e2e/jump.wav (and e2e/song.wav from test/make-song.js); then python3 test/jump_e2e.py
import asyncio, os, re, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAV, SONG = os.path.join(ROOT, 'e2e/jump.wav'), os.path.join(ROOT, 'e2e/song.wav')
WANT = [('Jump note', r'^50%$'), ('Jump note', r'^90%$'), ('Augmented', r'^Paused$')]

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8777', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    fails = []
    def check(ok, what, detail=''):
        print(('  ok   ' if ok else '  FAIL ') + what + (f'  [{detail}]' if detail != '' else ''))
        if not ok: fails.append(what)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True, args=[
                '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
                f'--use-file-for-fake-audio-capture={WAV}', '--autoplay-policy=no-user-gesture-required'])
            page = await b.new_page(viewport={'width': 1440, 'height': 900})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto('http://localhost:8777/app/')
            await page.evaluate("() => { Object.keys(localStorage).filter((k) => k.startsWith('chordRemote.doc')).forEach((k) => localStorage.removeItem(k)); }")
            await page.set_input_files('#file', SONG)
            for _ in range(60):
                await page.wait_for_timeout(200)
                if await page.evaluate('() => window.__chordRemote.player.has()'): break
            await page.click('#tab-pedals')
            # pick A1 E2 C#3 on the keyboard: a 1-5-10 voicing, in any key, set to "jump, then play a note"
            await page.click('#addVoicing')
            for m in (33, 40, 49): await page.click(f'#vKeys [data-m="{m}"]')
            await page.select_option('#vAction', 'jumpNote')
            await page.click('#vSave')
            check(await page.evaluate('() => window.__chordRemote.S.voicings.length') == 1, 'a voicing picked on the keyboard is saved')
            await page.click('#listen')
            t0 = time.time()
            await page.evaluate('() => window.__chordRemote.player.play()')
            seen, last, blink = [], 0, False
            while time.time() - t0 < 21:
                st = await page.evaluate('''() => { const c = window.__chordRemote;
                    return { n: c.log.length, g: c.log[0] ? c.log[0].g : '', r: c.log[0] ? c.log[0].result : '', heard: c.log[0] ? c.log[0].heard : '',
                             t: +c.player.time().toFixed(2), d: c.player.duration(), led: document.querySelector('#gled').className }; }''')
                if 'wait' in st['led']: blink = True
                if st['n'] > last:
                    last = st['n']; seen.append(st)
                    print(f"{time.time() - t0:6.2f}s  {st['g']}: {st['r']}  ({st['heard']})  t={st['t']}")
                await page.wait_for_timeout(120)
            got = [(s['g'], s['r']) for s in seen]
            # the voicing itself logs as a gesture that arms the jump; keep the results that move the player
            moves = [(g, r) for g, r in got if g in ('Jump note', 'Augmented')]
            ok = len(moves) == len(WANT) and all(g == wg and re.search(wr, r) for (g, r), (wg, wr) in zip(moves, WANT))
            check(ok, 'voicing + note jumped to 50% then 90%, the other E voicing did nothing, augmented still paused', '; '.join(f'{g} -> {r}' for g, r in got))
            arms = [r for g, r in got if g not in ('Jump note', 'Augmented')]
            check(len(arms) == 3 and all(r.startswith('Play a note') for r in arms), 'the voicing fired three times (twice in A, once on D)', arms)
            check(blink, 'the header light blinks while it waits for the note')
            toast = await page.text_content('#toast b')
            check(not errors, 'no page errors', errors[:3])
            await b.close()
    finally:
        srv.terminate()
    print('\n' + ('all checks passed' if not fails else '%d check(s) failed' % len(fails)))
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    asyncio.run(main())
