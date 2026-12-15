# Swing in Chrome, on a real recording: an alto sax and a walking bass from FluidSynth (python3 test/make-swing.py
# e2e/swing), eight bars swung 2:1 and eight straight. Find bars hears the beats; the bars are then laid on the
# tune's own downbeats (with no drums the bar finder can start the bar a beat late, which test/score_e2e.py is
# about, not this). Transcribe (Basic Pitch): the swung bars are plain eighths under a Swing marking, with Straight
# where it stops, and the status says so. Kept straight, the same bars come out as played: triplets, or dotted
# eighths where the sax's slow start puts the short note later.
# Needs what test/score_e2e.py needs (e2e/beat-this.onnx), and e2e/swing.wav.
# Set CHROME if Chrome isn't /usr/bin/google-chrome. Saves e2e/swing-score.png.
import asyncio, json, os, re, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
E2E = lambda f: os.path.join(ROOT, 'e2e', f)
PORT = 8783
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

# per bar of the score: its swing, and the kinds of note on its top staff
BARS = '''T.score.bars.map((b, i) => ({ n: i + (T.score.pickup ? 0 : 1), swing: +(T.score.swing[i] || 0).toFixed(3),
  types: b.staves[0].filter((a) => a.ps.length).map((a) => a.type + (a.dots ? '.' : '') + (a.tuplet ? '3' : '')) }))'''

async def main():
    truth = json.load(open(E2E('swing.json')))
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True)
            page = await (await b.new_context(viewport={'width': 1440, 'height': 900})).new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto(f'http://127.0.0.1:{PORT}/app/')
            await page.evaluate('''async () => { localStorage.clear(); const r = await navigator.storage.getDirectory();
                for await (const k of r.keys()) await r.removeEntry(k, { recursive: true }); }''')
            await page.reload()
            await page.evaluate('(m) => { window.__chordRemote.app.transcription.beatModel = m; }', MODEL)
            await page.set_input_files('#file', E2E('swing.wav'))
            await page.wait_for_function("() => window.__chordRemote.player.has() && document.querySelector('#empty').hidden", timeout=30000)
            await page.click('#tScore')

            print('bars')
            await page.click('#scBars')
            await wait_for(page, '!T.job && c.doc.measures(c.view.duration).length > 10 || /Couldn/.test(document.querySelector("#scStatus").textContent)')
            heard = await page.evaluate('() => window.__chordRemote.doc.grid.slice()')
            spb = 60 / truth['bpm']
            beats = [truth['lead'] + k * spb for k in range(65)]
            hits = sum(1 for t in beats[:64] if any(abs(h - t) < 0.04 for h in heard))
            check(hits >= 62, 'hears the beats', f'{hits}/64')
            await page.evaluate('(t) => { const c = window.__chordRemote; c.doc.setBars(t.beats, t.downs, c.view.duration, null); }',
                                {'beats': beats, 'downs': beats[::4]})

            print('transcribed')
            await page.click('#scGo')
            took = await wait_for(page, '!T.job && !!T.score || /Couldn/.test(document.querySelector("#scStatus").textContent)')
            status = await page.inner_text('#scStatus')
            check(took is not None and await T(page, '!!T.score'), 'transcribes', status)
            bars = await T(page, BARS)
            xml = await T(page, 'T.xml')
            marks = [(m.group(2), int(m.group(1))) for m in re.finditer(r'<measure number="(\d+)"(?:(?!</measure>).)*?<words[^>]*>(Swing|Straight)</words>', xml, re.S)]
            first = next((x['n'] for x in bars if x['types']), None)
            check(marks[:2] == [('Swing', first), ('Straight', first + 8)], 'Swing where it starts, Straight eight bars later', marks)
            swung = [x for x in bars if x['swing'] > 0]
            rs = sorted(x['swing'] for x in swung)
            check(len(swung) in (8, 9) and 0.6 <= rs[len(rs) // 2] <= 0.72, 'the swung bars measured near 2:1', f'{len(swung)} bars, median {rs[len(rs) // 2] if rs else None}')
            check(re.search(r'swung (5:3|2:1|5:2) in places', status) and 'whole mix' not in status, 'the status says so', status)
            kinds = [t for x in bars if x['n'] in range(first, first + 8) for t in x['types']]
            eighths, odd = sum(t == 'eighth' for t in kinds), [t for t in kinds if t.endswith('3') or t.endswith('.') or t.startswith('16')]
            check(eighths >= 40 and len(odd) <= 4, 'the swung bars are plain eighths (no triplets, dots or sixteenths)', f'{eighths} eighths; {odd}')
            await page.screenshot(path=E2E('swing-score.png'), clip=await page.locator('#score').bounding_box())

            print('kept straight')
            await page.click('#scMore'); await page.wait_for_selector('#pop [data-k=swing]')
            await page.select_option('#pop [data-k=swing]', 'straight')
            await wait_for(page, "T.settings.swing === 'straight' && !/>Swing</.test(T.xml)", 20)
            bars2 = await T(page, BARS)
            kinds2 = [t for x in bars2 if x['n'] in range(first, first + 8) for t in x['types']]
            lit = sum(t.endswith('3') or t.endswith('.') or t.startswith('16') for t in kinds2)
            check(lit >= 30 and not await T(page, '/>Swing</.test(T.xml)'), 'kept straight, the swung bars come out as played: triplets or dotted eighths', f'{lit} of {len(kinds2)} notes; {sorted(set(kinds2))}')
            await page.select_option('#pop [data-k=swing]', 'auto'); await page.keyboard.press('Escape')
            check(not errors, 'no page errors', errors)
            await b.close()
    finally:
        srv.terminate()
    print('all passed' if not failures else 'FAILED: ' + ', '.join(failures))
    sys.exit(1 if failures else 0)

asyncio.run(main())
