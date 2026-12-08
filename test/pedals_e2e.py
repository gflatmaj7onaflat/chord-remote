# 0.6 in Chrome: the top bar without Record, Licc (the lick library), the new footswitch actions, the
# looper on Space and the tuner pedal reading a strum. The fake microphone plays a five-string bass
# strummed open with each string a little out of tune (test/make-strum-wav.js).
# Needs: pip install playwright; node build.js. Set CHROME if Chrome isn't /usr/bin/google-chrome.
import asyncio, os, subprocess, sys
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAV = os.path.join(ROOT, 'e2e/strum.wav')
fails = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: fails.append(what)

async def opened(page, name):
    for _ in range(60):
        await page.wait_for_timeout(200)
        m = await page.evaluate('() => window.__chordRemote.app.media && window.__chordRemote.app.media.name')
        if m == name and await page.evaluate('() => window.__chordRemote.player.has()'): return True
    return False

async def tap(page, hold=60):
    await page.keyboard.down('Space'); await page.wait_for_timeout(hold); await page.keyboard.up('Space')

async def main():
    if not os.path.exists(WAV):
        subprocess.run(['node', os.path.join(ROOT, 'test/make-strum-wav.js'), WAV], check=True)
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8775', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True, args=[
                '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + WAV, '--autoplay-policy=no-user-gesture-required'])
            ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
            page = await ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
            await page.goto('http://127.0.0.1:8775/app/index.html')
            await page.evaluate('() => localStorage.clear()')
            await page.reload()
            await page.wait_for_timeout(600)

            print('top bar and toolbar')
            check(await page.query_selector('#recordBtn') is None, 'Record is gone')
            rows = await page.evaluate("() => new Set([...document.querySelectorAll('.toolbar > *')].map((e) => Math.round(e.getBoundingClientRect().top))).size")
            check(rows == 1, 'the toolbar fits on one line at 1440 px', rows)
            gaps = await page.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [r('#srcForm').left - r('.tabs').right, r('#saveProject').left - r('#srcForm').right, r('#gled').left - r('#exportBtn').right]; }")
            check(all(g >= 30 for g in gaps), 'the top bar’s groups have room between them', [round(g) for g in gaps])

            print('the light in the header')
            check(await page.text_content('#gledText') == 'Gestures off', 'not listening at first')
            await page.click('#gled')
            for _ in range(40):
                await page.wait_for_timeout(150)
                if await page.text_content('#gledText') == 'Gestures on': break
            check(await page.text_content('#gledText') == 'Gestures on' and await page.get_attribute('#gled', 'aria-pressed') == 'true', 'clicking it starts listening', await page.text_content('#gledText'))
            check(await page.is_visible('#screen-track') and not await page.is_visible('#screen-pedals'), 'and the track screen stays (the Footswitches tab is the way to the page)')
            await page.click('#gled')
            await page.wait_for_timeout(250)
            check(await page.text_content('#gledText') == 'Gestures off' and await page.get_attribute('#gled', 'aria-pressed') == 'false', 'clicking again stops it')

            print('Licc')
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/song.wav'))
            check(await opened(page, 'song.wav'), 'song.wav opens')
            await page.click('#liccBtn')
            check(await page.is_visible('#licc') and await page.get_attribute('#liccBtn', 'aria-pressed') == 'true', 'Licc opens from the Mark group')
            check(await page.is_disabled('#liccAdd'), 'Add this loop waits for a loop')
            await page.evaluate('() => window.__chordRemote.app.setSelection({ a: 2, b: 4.5 })')
            await page.click('#liccAdd')
            await page.wait_for_timeout(150)
            names = await page.evaluate("() => [...document.querySelectorAll('#liccList .lk-name')].map((e) => e.textContent)")
            check(names == ['song 0:02.00–0:04.50'] or (len(names) == 1 and names[0].startswith('song ')), 'a loop lands loose, named after the song and its range', names)
            await page.click('#liccAdd')
            check('Already in Licc' in await page.text_content('#toast'), 'the same loop isn’t added twice', await page.text_content('#toast b'))
            # rename by double-click
            await page.dblclick('#liccList .lk-name')
            await page.fill('#liccList .lk-rename', 'The run in bar 3')
            await page.keyboard.press('Enter')
            await page.wait_for_timeout(100)
            check(await page.text_content('#liccList .lk-name') == 'The run in bar 3', 'double-click renames a lick')
            # a folder, then file it there through its menu
            await page.click('#liccFolder')
            await page.fill('#liccList .lf .lk-rename', 'Solos')
            await page.keyboard.press('Enter')
            await page.wait_for_timeout(100)
            await page.click('#liccList .lk-list.loose [data-more]')
            fid = await page.evaluate("() => window.__chordRemote.app.licks.library.folders[0].id")
            await page.select_option('#pop [data-folder-sel]', fid)
            await page.keyboard.press('Escape')
            lib = await page.evaluate("() => window.__chordRemote.app.licks.library")
            check(lib['folders'][0]['name'] == 'Solos' and lib['licks'][0]['folder'] == fid, 'a new folder, and a lick moved into it', [f['name'] for f in lib['folders']])
            inside = await page.evaluate("() => [...document.querySelectorAll('#liccList .lf .lk-name')].map((e) => e.textContent)")
            check(inside == ['The run in bar 3'], 'the folder shows its lick', inside)
            # the footswitch action adds the loop without opening anything
            await page.click('#liccClose')
            await page.evaluate('() => window.__chordRemote.app.setSelection({ a: 8, b: 9 })')
            r = await page.evaluate("() => window.__chordRemote.app.gestureActions.addLick.run()")
            check(r == 'Added to Licc' and len(await page.evaluate('() => window.__chordRemote.app.licks.library.licks')) == 2 and not await page.is_visible('#licc'), 'the footswitch action adds the loop and leaves Licc shut', r)
            # a lick from another recording: the browser asks for the file, then loops the lick
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/tone.wav'))
            check(await opened(page, 'tone.wav'), 'another recording opens')
            await page.click('#liccBtn')
            await page.click('#liccList .lf .lk-go')
            await page.wait_for_timeout(300)
            h1 = await page.text_content('#empty h1')
            check(h1.startswith('Find song.wav'), 'a lick from another file asks for it', h1)
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/song.wav'))
            check(await opened(page, 'song.wav'), 'and opens it')
            await page.wait_for_timeout(400)
            st = await page.evaluate('() => window.__chordRemote.view.sel')
            loop = await page.evaluate('() => window.__chordRemote.app.loopOn')
            check(st and abs(st['a'] - 2) < 0.01 and abs(st['b'] - 4.5) < 0.01 and loop, 'with the lick selected and looping', st)
            # deleting a folder keeps its licks
            await page.click('#liccList .lf [data-fmore]')
            await page.click('#pop [data-del]')
            lib = await page.evaluate("() => window.__chordRemote.app.licks.library")
            check(not lib['folders'] and len(lib['licks']) == 2 and all(l['folder'] is None for l in lib['licks']), 'deleting a folder sends its licks back to the bottom')
            await page.reload()
            await page.wait_for_timeout(500)
            check(len(await page.evaluate('() => window.__chordRemote.app.licks.library.licks')) == 2, 'licks are kept')

            print('Space after a click, Tab, Esc')
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/song.wav')) # the reload above closed it
            await opened(page, 'song.wav')
            await page.evaluate('() => window.__chordRemote.player.pause()')
            before = await page.get_attribute('#tLoop', 'aria-pressed')
            await page.click('#tLoop')
            clicked = await page.get_attribute('#tLoop', 'aria-pressed')
            await page.keyboard.press('Space')
            await page.wait_for_timeout(300)
            playing = await page.evaluate('() => window.__chordRemote.player.playing()')
            check(clicked != before and await page.get_attribute('#tLoop', 'aria-pressed') == clicked and playing, 'after clicking Loop, Space plays instead of pressing Loop again', (before, clicked, playing))
            await page.keyboard.press('Space')
            await page.wait_for_timeout(250)
            check(not await page.evaluate('() => window.__chordRemote.player.playing()') and await page.get_attribute('#tLoop', 'aria-pressed') == clicked, 'and Space again pauses')
            await page.click('#tLoop') # as it was
            await page.evaluate("() => document.activeElement && document.activeElement.blur()")
            await page.focus('#tab-track')
            await page.keyboard.press('Tab')
            check(await page.evaluate('() => document.activeElement.id') == 'tab-pedals', 'Tab reaches the Footswitches tab')
            await page.keyboard.press('Space')
            await page.wait_for_timeout(250)
            check(await page.is_visible('#screen-pedals') and not await page.evaluate('() => window.__chordRemote.player.playing()'), 'reached with Tab, a button still takes Space')
            await page.keyboard.press('Escape')
            await page.wait_for_timeout(250)
            check(await page.is_visible('#screen-track') and not await page.is_visible('#screen-pedals'), 'Esc on the Footswitches page goes back to the track')
            await page.click('#openSettings')
            await page.wait_for_timeout(300)
            await page.keyboard.press('Escape')
            await page.wait_for_timeout(300)
            check(not await page.evaluate("() => document.getElementById('drawer').classList.contains('open')"), 'Esc closes Settings')
            await page.click('#tab-pedals')
            await page.click('#openSettings')
            await page.wait_for_timeout(300)
            await page.keyboard.press('Escape')
            await page.wait_for_timeout(300)
            check(not await page.evaluate("() => document.getElementById('drawer').classList.contains('open')") and await page.is_visible('#screen-track'), 'Settings over the Footswitches page: one Esc and it’s the track')
            await page.keyboard.press('Space')
            await page.wait_for_timeout(250)
            check(await page.evaluate('() => window.__chordRemote.player.playing()') and not await page.evaluate("() => document.getElementById('drawer').classList.contains('open')"), 'and then Space plays (it doesn’t reopen Settings)')
            await page.evaluate('() => window.__chordRemote.player.pause()')

            print('footswitch actions')
            acts = await page.evaluate("() => window.__chordRemote.app.gestureActions")
            for k in ['markB', 'addLick', 'tunerPedal', 'looperPedal']:
                check(k in acts, f'there is a “{k}” action')
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/song.wav'))
            await opened(page, 'song.wav')
            await page.evaluate('() => window.__chordRemote.player.seek(3.21)')
            n0 = await page.evaluate("() => window.__chordRemote.doc.markers.filter((m) => m.type === 'B').length")
            r = await page.evaluate("() => window.__chordRemote.app.gestureActions.markB.run()")
            n1 = await page.evaluate("() => window.__chordRemote.doc.markers.filter((m) => m.type === 'B').length")
            check(r == 'Beat marker' and n1 == n0 + 1, 'the beat-marker action marks a beat at the playhead', r)
            opts = await page.evaluate("() => [...document.querySelector('#board select.act').options].map((o) => o.value)")
            check(all(k in opts for k in ['markB', 'addLick', 'tunerPedal', 'looperPedal']), 'a switch can be set to all four')

            print('looper (Space is its footswitch while it’s out)')
            r = await page.evaluate("() => window.__chordRemote.app.gestureActions.looperPedal.run()")
            for _ in range(40):
                await page.wait_for_timeout(150)
                if await page.evaluate('() => window.__chordRemote.app.pedals.looper.attached'): break
            check(await page.is_visible('#looperPedal') and await page.get_attribute('#looperOut', 'aria-pressed') == 'true', 'the action brings the looper out', r)
            mode = lambda: page.evaluate('() => window.__chordRemote.app.pedals.looper.mode')
            await tap(page)
            await page.wait_for_timeout(200)
            m1, led1, playing = await mode(), await page.get_attribute('#lpLed', 'class'), await page.evaluate('() => window.__chordRemote.player.playing()')
            check(m1 == 'rec' and 'red' in led1 and not playing, 'Space records (red), and the track doesn’t start', (m1, led1, playing))
            await page.wait_for_timeout(1800)
            await tap(page)
            await page.wait_for_timeout(400)
            m2, led2, secs = await mode(), await page.get_attribute('#lpLed', 'class'), await page.evaluate('() => window.__chordRemote.app.pedals.looper.seconds')
            check(m2 == 'play' and 'green' in led2 and 1.9 < secs < 2.3, 'tap again: it plays a loop as long as the take (green)', (m2, led2, round(secs, 3)))
            await tap(page); await page.wait_for_timeout(600) # further apart than a double tap
            check(await mode() == 'dub', 'tap: overdub', await mode())
            await tap(page); await page.wait_for_timeout(600)
            check(await mode() == 'play', 'tap: back to playing', await mode())
            await tap(page); await page.wait_for_timeout(120); await tap(page)
            await page.wait_for_timeout(400)
            check(await mode() == 'stop' and 'flash' in await page.get_attribute('#lpLed', 'class'), 'double tap: stopped, LED flashing, loop kept', (await mode(), await page.get_attribute('#lpLed', 'class')))
            await page.wait_for_timeout(2000) # the loop is kept on disk after a moment
            await page.reload()
            await page.wait_for_timeout(500)
            await page.click('#looperOut')
            for _ in range(40):
                await page.wait_for_timeout(150)
                if await page.evaluate('() => window.__chordRemote.app.pedals.looper.attached') and await mode() == 'stop': break
            secs2 = await page.evaluate('() => window.__chordRemote.app.pedals.looper.seconds')
            check(await mode() == 'stop' and abs(secs2 - secs) < 0.01, 'the loop is still there after a restart, stopped', (await mode(), round(secs2, 3)))
            await tap(page, hold=1900)
            await page.wait_for_timeout(300)
            check(await mode() == 'empty' and 'green' not in await page.get_attribute('#lpLed', 'class'), 'hold while stopped: cleared, LED off', await mode())
            await page.click('#lpClose')
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e/song.wav')) # the restart above closed it
            await opened(page, 'song.wav')
            await page.evaluate('() => window.__chordRemote.player.pause()')
            await page.keyboard.press('Space')
            await page.wait_for_timeout(300)
            check(await page.evaluate('() => window.__chordRemote.player.playing()'), 'put away, Space plays the track again')
            await page.evaluate('() => window.__chordRemote.player.pause()')

            print('tuner pedal')
            await page.click('#tunerOut')
            await page.select_option('#tpStrings', 'bass5')
            got, prev = None, None
            for _ in range(80):
                await page.wait_for_timeout(250)
                got = await page.evaluate("() => document.querySelector('#tpPoly').hidden ? null : [...document.querySelectorAll('.tp-col')].map((c) => [...c.querySelectorAll('i')].findIndex((x) => x.classList.contains('on') || x.classList.contains('tune')))")
                if got and all(x >= 0 for x in got) and got == prev: break # the same two reads running
                prev = got
            # B 0, E -18, A +9, D -4, G +23 cents: middle, 3 down, 2 up, 1 down, 3 up
            check(got == [4, 7, 2, 5, 1], 'a strum lights every string where it is', got)
            check(await page.get_attribute('#tunerPedal', 'data-mode') == 'poly' and await page.get_attribute('#tpMode', 'aria-checked') == 'false', 'the toggle is on poly')
            await page.click('#tpMode')
            await page.wait_for_timeout(500)
            mono = await page.evaluate("() => [document.querySelector('#tpMono').hidden, document.querySelector('#tpPoly').hidden, getComputedStyle(document.querySelector('.tp-lever.mono')).opacity, getComputedStyle(document.querySelector('.tp-lever.poly')).opacity, window.__chordRemote.S.tunerMode]")
            check(mono == [False, True, '1', '0', 'mono'], 'flipped to mono: the needle, even while the strum rings, and the lever thrown the other way', mono)
            await page.click('#tpMode')
            await page.wait_for_timeout(400)
            check(await page.evaluate("() => !document.querySelector('#tpPoly').hidden && document.querySelector('#tpMono').hidden") and await page.get_attribute('#tunerPedal', 'data-mode') == 'poly' and await page.is_visible('#tunerPedal'), 'and back to poly, the tuner still out')
            check(await page.text_content('#gledText') == 'Tuning', 'the header says Tuning')
            await page.click('#tab-pedals')
            await page.wait_for_timeout(300)
            await page.click('#tab-track')
            check(await page.is_visible('#tunerPedal') and await page.evaluate('() => window.__chordRemote.audio.engine') is not None and await page.text_content('#gledText') == 'Tuning', 'it stays on across screens')
            r = await page.evaluate("() => window.__chordRemote.app.gestureActions.tunerPedal.run()")
            await page.wait_for_timeout(200)
            check(not await page.is_visible('#tunerPedal') and await page.text_content('#gledText') != 'Tuning', 'the action puts it away and gestures come back', r)

            print('chord readout')
            # 8.2-11.6 s reads Dm(add9)/A with three alternatives: in PP Kyoto the name used to wrap and
            # squeeze the alternatives over the note names
            await page.evaluate('() => window.__chordRemote.app.setSelection({ a: 8.2, b: 11.6 })')
            await page.wait_for_timeout(800)
            lines = await page.evaluate("() => ['specChord', 'specAlt', 'specNotes', 'specSrc'].map((id) => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return { t: e.textContent, top: r.top, bottom: r.bottom, fits: e.scrollWidth <= e.clientWidth + 1, spills: e.scrollHeight > e.clientHeight + 1, lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight)) }; })")
            check(lines[0]['t'] not in ('', '–') and lines[0]['fits'] and lines[0]['lines'] == 1, 'a long chord name fits on one line', lines[0]['t'])
            check(all(lines[i]['bottom'] <= lines[i + 1]['top'] + 0.5 for i in range(3)) and not any(l['spills'] for l in lines[1:]), 'and nothing under it prints over the next line', [l['t'] for l in lines])
            check(not errors, 'no page errors' + ('' if not errors else ': ' + '; '.join(errors[:3])))
            await b.close()
    finally:
        srv.terminate()
    print('\n' + (f'{len(fails)} failed' if fails else 'all passed'))
    sys.exit(1 if fails else 0)

asyncio.run(main())
