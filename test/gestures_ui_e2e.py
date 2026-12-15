# The gestures page in Chrome: choosing triggers, the tuner (fake microphone playing a bass, see
# test/make-tuner-wav.js) and the fold-away descriptions.
# Needs: pip install playwright; node build.js; node test/make-tuner-wav.js e2e/tuner.wav.
# Set CHROME if Chrome isn't /usr/bin/google-chrome.
import asyncio, os, re, subprocess, sys
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAV = os.path.join(ROOT, 'e2e/tuner.wav')
fails = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: fails.append(what)

async def main():
    if not os.path.exists(WAV):
        subprocess.run(['node', os.path.join(ROOT, 'test/make-tuner-wav.js'), WAV], check=True)
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8767', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True, args=[
                '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + WAV])
            page = await (await b.new_context(viewport={'width': 1440, 'height': 900})).new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto('http://127.0.0.1:8767/app/index.html')
            await page.evaluate('() => localStorage.clear()')
            await page.reload()
            await page.wait_for_selector('#board .sw', state='attached')
            await page.click('#tab-pedals')
            trig = lambda: page.evaluate("() => [...document.querySelectorAll('#board select.trig')].map((s) => s.value).join(',')")
            names = lambda: page.evaluate("() => [...document.querySelectorAll('#board select.trig')].map((s) => s.selectedOptions[0].textContent).join(',')")

            print('triggers')
            check(await trig() == 'aug,sus,glissDown,glissUp,dim,cluster', 'each switch starts on its own gesture', await trig())
            check(await names() == 'Augmented,Sus chord,Gliss down,Gliss up,Diminished,Semitone', 'no "(default)" on a switch that has its default', await names())
            check(not await page.is_visible('#trigReset'), 'no restore link while every trigger is the default')
            n = await page.evaluate("() => document.querySelectorAll('#board .sw[data-g=aug] select.trig option').length")
            check(n == 23, 'a switch offers the six gestures and 17 other chords', n)
            await page.select_option('.sw[data-g=aug] select.trig', 'min7')
            await page.wait_for_timeout(200)
            t = await page.text_content('#toast')
            check('everyday chord' in t, 'picking an everyday chord says it can fire in songs', t)
            check(await page.text_content('.sw[data-g=aug] .glyph') == 'm7' and await page.text_content('.sw[data-g=aug] .eg') == 'C E♭ G B♭', 'the switch shows the new chord', await page.text_content('.sw[data-g=aug] .eg'))
            opt = await page.evaluate("() => document.querySelector('.sw[data-g=aug] select.trig option[value=aug]').textContent")
            check(opt == 'Augmented (default)', 'the list marks the default once the switch has another trigger', opt)
            check(await page.text_content('.sw[data-g=aug] select.act option:checked') == 'Pause', 'the switch keeps its action')
            await page.select_option('.sw[data-g=dim] select.trig', 'min7')  # already on switch 1: swap
            await page.wait_for_timeout(200)
            check(await trig() == 'dim,sus,glissDown,glissUp,min7,cluster', 'a trigger already in use swaps places', await trig())
            check((await page.text_content('#toast b')) == 'Swapped', 'and says so', await page.text_content('#toast'))
            await page.select_option('.sw[data-g=glissUp] select.trig', 'TT')
            await page.wait_for_timeout(200)
            await page.click('#listen')
            for _ in range(40):
                await page.wait_for_timeout(100)
                if await page.evaluate('() => !!window.__chordRemote.audio.engine'): break
            eng = await page.evaluate("() => { const e = window.__chordRemote.audio.engine; return { commands: e.opts.commands.slice().sort().join(), up: e.opts.enabled.glissUp, tt: e.opts.enabled.TT, aug: e.opts.enabled.aug, cmd: [...new Set(e.templates.filter((t) => t.cmd).map((t) => t.cls))].sort().join() }; }")
            check(eng['commands'] == 'TT,cluster,dim,min7,sus' and eng['cmd'] == 'TT,cluster,dim,min7', 'the engine hears exactly the chords on the switches', eng)
            check(eng['up'] is False and eng['tt'] is True and eng['aug'] is False, 'and a gliss with no switch is off', eng)
            await page.reload()
            await page.wait_for_selector('#board .sw', state='attached')
            await page.click('#tab-pedals')
            check(await trig() == 'dim,sus,glissDown,TT,min7,cluster', 'triggers are kept', await trig())
            check(await page.is_visible('#trigReset'), 'the restore link shows once a trigger has changed')
            await page.click('#trigReset')
            check(await trig() == 'aug,sus,glissDown,glissUp,dim,cluster' and not await page.is_visible('#trigReset'), 'restoring puts every switch back', await trig())
            await page.evaluate("() => { const S = window.__chordRemote.S; S.triggers = { aug: 'dim', dim: 'dim', sus: 'nonsense' }; window.__chordRemote.app.save(); }")
            await page.reload()
            await page.wait_for_selector('#board .sw', state='attached')
            await page.click('#tab-pedals')
            check(await trig() == 'aug,sus,glissDown,glissUp,dim,cluster', 'a broken triggers setting falls back to the defaults', await trig())

            print('fold-away descriptions')
            heads = await page.evaluate("() => [...document.querySelectorAll('[data-desc-head]')].map((h) => h.dataset.descHead).join(',')")
            check(heads == 'empty,fx,licc,pedals,mine,tuner,hearing,detect,taught,vdlg,s-play,s-stems,s-gpu,s-score,s-pedals,s-keys', 'every heading with a description has a triangle', heads)
            hidden = await page.evaluate("() => [...document.querySelectorAll('[data-desc]')].filter((d) => !d.classList.contains('warn')).every((d) => getComputedStyle(d).display === 'none')")
            check(hidden, 'every description starts folded')
            btn = '[data-desc-head=detect] .disc'
            check(await page.get_attribute(btn, 'aria-expanded') == 'false' and await page.get_attribute(btn, 'aria-label') == 'About Detection', 'the triangle is a labelled button, collapsed')
            await page.click(btn)
            shown = await page.evaluate("() => [...document.querySelectorAll('[data-desc=detect]')].map((d) => getComputedStyle(d).display !== 'none')")
            check(all(shown) and len(shown) == 4 and await page.get_attribute(btn, 'aria-expanded') == 'true', 'clicking it shows that heading’s descriptions', shown)
            other = await page.evaluate("() => getComputedStyle(document.querySelector('[data-desc=pedals]')).display")
            check(other == 'none', 'and only those', other)
            await page.click(btn)
            check(await page.evaluate("() => getComputedStyle(document.querySelector('[data-desc=detect]')).display") == 'none', 'clicking again folds them')
            warn = await page.evaluate("() => { const n = document.querySelector('#eqNote'); n.classList.add('warn'); const d = getComputedStyle(n).display; n.classList.remove('warn'); return d; }")
            check(warn != 'none', 'a description that turns into a warning stays visible', warn)
            # the welcome screen is rebuilt after a cancelled project; its triangle has to come back with it
            proj = os.path.join(ROOT, 'e2e/ui-test.chordfeature')
            with open(proj, 'w') as f:
                f.write('{"app": "Chord Feature", "format": 1, "media": {"kind": "file", "name": "missing.wav", "size": 1}, "doc": {}}')
            await page.click('#tab-track')
            await page.set_input_files('#file', proj)
            await page.wait_for_selector('#cancelLocate')
            await page.click('#cancelLocate')
            await page.wait_for_timeout(200)
            again = await page.evaluate("() => ({ tri: !!document.querySelector('#empty h1 .disc'), folded: [...document.querySelectorAll('#empty [data-desc]')].every((d) => getComputedStyle(d).display === 'none') })")
            check(again['tri'] and again['folded'], 'the welcome screen comes back with its triangle and folded text', again)
            os.remove(proj)
            await page.click('#tab-pedals')

            print('tuner')
            check(await page.text_content('#tnCents') == 'Off', 'the tuner starts off')
            await page.click('#tuneBtn')
            seen = []
            for _ in range(48):
                await page.wait_for_timeout(250)
                seen.append(await page.evaluate("() => ({ note: document.querySelector('#tnNote').textContent + document.querySelector('#tnOct').textContent, c: document.querySelector('#tnCents').textContent, led: document.querySelector('#gledText').textContent, lit: [...document.querySelectorAll('#tnStrip i')].findIndex((i) => i.classList.contains('on')), intune: document.querySelector('#tnStrip').classList.contains('intune') })"))
            notes = [s['note'] for s in seen if s['note'] != '–']
            check(set(notes) <= {'E1', 'B0'} and {'E1', 'B0'} <= set(notes), 'reads E1 and the low B, nothing else', sorted(set(notes)))
            e1 = [int(re.sub('[^0-9−+]', '', s['c']).replace('−', '-')) for s in seen if s['note'] == 'E1' and 'cents' in s['c']]
            # a pluck's attack reads a few cents sharp, as real strings do; it settles within a second
            mode = max(set(e1), key=e1.count) if e1 else None
            check(e1 and mode in (8, 9) and all(6 <= c <= 13 for c in e1), 'E1 eight cents sharp settles at +8 or +9 cents (attack up to +13)', (mode, sorted(set(e1))))
            check(any(s['note'] == 'E1' and s['lit'] in (11, 12) for s in seen), 'and lights a light right of the middle', sorted(set(s['lit'] for s in seen if s['note'] == 'E1')))
            check(any(s['note'] == 'B0' and s['c'] == 'In tune' and s['intune'] for s in seen), 'the in-tune low B lights the middle', [s['c'] for s in seen if s['note'] == 'B0'][:6])
            check(all(s['led'] == 'Tuning' for s in seen), 'the header light says Tuning the whole time')
            gestures = await page.evaluate('() => window.__chordRemote.log.length')
            check(gestures == 0, 'no gestures while tuning', gestures)
            await page.click('#tab-track')
            await page.wait_for_timeout(300)
            check(await page.get_attribute('#tuneBtn', 'aria-pressed') == 'false' and await page.text_content('#gledText') == 'Gestures on', 'leaving the page turns the tuner off', await page.text_content('#gledText'))
            await page.click('#tab-pedals')
            await page.evaluate("() => { const r = document.querySelector('#ref'); r.value = 442; r.dispatchEvent(new Event('input')); }")
            check(await page.text_content('#tnRef') == 'A = 442 Hz', 'the tuner follows the tuning reference', await page.text_content('#tnRef'))

            print('a recording opened from this page')
            # opened while the Track screen is hidden, the waveform had no width to fit, and switching to
            # it froze the page (0.4.0 and earlier)
            await page.click('#tuneBtn') if await page.get_attribute('#tuneBtn', 'aria-pressed') == 'true' else None
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/short.wav'))
            for _ in range(50):
                await page.wait_for_timeout(200)
                if await page.evaluate('() => window.__chordRemote.player.has()'): break
            await page.click('#tab-track')
            await page.wait_for_timeout(800)
            try:
                fit = await asyncio.wait_for(page.evaluate('() => { const v = window.__chordRemote.view; return { w: v.W, span: v.pps * v.duration }; }'), 10)
                check(abs(fit['span'] - fit['w']) < 2, 'the Track screen opens with the whole recording in view', fit)
            except asyncio.TimeoutError:
                check(False, 'the Track screen opens with the whole recording in view', 'the page froze')
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            await b.close()
    finally:
        srv.terminate()
    print('\n' + (f'{len(fails)} failed' if fails else 'all passed'))
    sys.exit(1 if fails else 0)

asyncio.run(main())
