# The top bar stays one row from a wide screen down to an 800 px window (only a phone-narrow one wraps): nothing
# but the link field shrinks, every word stays inside its button and the last button stays on screen. Checked with the longest label
# the gesture light shows, with and without the Install app button a browser may add. Saves e2e/top-<width>.png.
# Then the toolbar under it: one row at 1243 px and wider, and its speed field (scroll over it in 10 % steps, 10 to 100 %,
# or click it and type).
# Needs: pip install playwright; node build.js. Set CHROME if Chrome isn't /usr/bin/google-chrome.
import asyncio, os, subprocess, sys
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIDTHS = [int(w) for w in os.environ.get('WIDTHS', '1440,1280,1180,1100,1040,1000,960,900,850,800,640').split(',')]
fails = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: fails.append(what)

MEASURE = """() => {
  const top = document.querySelector('header.top'), r = (e) => e.getBoundingClientRect();
  const kids = [...top.children].filter((e) => r(e).width > 0);
  const mids = kids.map((e) => r(e).top + r(e).height / 2);
  const cramped = [...top.querySelectorAll('button, .btn')].filter((e) => r(e).width > 0
    && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)).map((e) => e.textContent.trim());
  const order = kids.map((e) => r(e).left).every((x, i, a) => !i || x > a[i - 1]);
  return { rows: Math.max(...mids) - Math.min(...mids) < 3 ? 1 : 2, order, room: Math.round(innerWidth - Math.max(...kids.map((e) => r(e).right))),
    link: Math.round(r(document.querySelector('#url')).width), cramped,
    widths: kids.map((e) => (e.id || e.className.split(' ')[0]) + ' ' + Math.round(r(e).width)).join(', ') };
}"""

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8776', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True)
            page = await (await b.new_context(viewport={'width': 1440, 'height': 900})).new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto('http://127.0.0.1:8776/app/index.html')
            await page.wait_for_timeout(700)
            check(await page.query_selector('header .brand') is None and await page.title() == 'Chord Feature', 'no title in the bar (the window keeps it)')
            gaps = await page.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [r('label[for=file]').left - r('.tabs').right, r('#srcForm').left - r('#exportBtn').right, r('#gled').left - r('#srcForm').right]; }")
            check(all(g >= 30 for g in gaps), 'at 1440 px the groups have room between them', [round(g) for g in gaps])
            await page.fill('#url', 'https://youtu.be/aBcDeFgHiJk?si=QwErTyUiOpAsDfGh')
            await page.evaluate("() => { document.getElementById('gledText').textContent = 'Gestures muted'; }")  # its longest label
            for install in (False, True):
                await page.evaluate(f"() => {{ document.getElementById('install').hidden = {'false' if install else 'true'}; }}")
                for w in WIDTHS:
                    await page.set_viewport_size({'width': w, 'height': 900})
                    await page.wait_for_timeout(200)
                    g = await page.evaluate(MEASURE)
                    one = w >= 790
                    check((g['rows'] == 1 and g['order'] or not one) and g['room'] >= 8 and not g['cramped'] and g['link'] >= 70,
                          f"at {w} px{' with Install app' if install else ''}: {'one row in order' if one else 'wrapped'}, every word in its button, a {g['link']} px link field", g)
                    if not install:
                        await page.screenshot(path=os.path.join(ROOT, f'e2e/top-{w}.png'), clip=await page.locator('header.top').bounding_box())

            print('the toolbar')
            await page.set_input_files('#file', os.path.join(ROOT, 'e2e', 'short.wav'))
            await page.wait_for_function("() => !!window.__chordRemote.app.media", timeout=20000)
            for w in (1440, 1280, 1243):
                await page.set_viewport_size({'width': w, 'height': 900}); await page.wait_for_timeout(250)
                tb = await page.evaluate('''() => { const kids = [...document.querySelector('.toolbar').children].filter((e) => e.offsetParent);
                  const mids = kids.map((e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
                  return { rows: Math.max(...mids) - Math.min(...mids) < 3 ? 1 : 2, room: Math.round(innerWidth - Math.max(...kids.map((e) => e.getBoundingClientRect().right))) }; }''')
                check(tb['rows'] == 1 and tb['room'] >= 14, f'at {w} px the toolbar is one row', tb)
            await page.screenshot(path=os.path.join(ROOT, 'e2e/toolbar-1243.png'), clip=await page.locator('.toolbar').bounding_box())

            print('speed')
            rate = lambda: page.evaluate('() => Math.round(window.__chordRemote.player.rate * 100)')
            shown = lambda: page.input_value('#speedIn')
            box = await page.locator('#speedIn').bounding_box()
            await page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            check(await shown() == '100%', 'one field, at 100%', await shown())
            async def wheel(dy, n=1):
                for _ in range(n):
                    await page.mouse.wheel(0, dy); await page.wait_for_timeout(60)
            await wheel(100)
            check(await rate() == 90 and await shown() == '90%', 'scrolling down over it: 10 % slower', await shown())
            await wheel(100, 12)
            check(await rate() == 10, 'down to 10 % and no further', await rate())
            await wheel(-100, 3)
            check(await rate() == 40, 'scrolling up: 10 % faster each step', await rate())
            await wheel(-100, 9)
            check(await rate() == 100, 'up to 100 % and no further', await rate())
            await page.wait_for_timeout(350)
            for _ in range(4): await page.mouse.wheel(0, 25); await page.wait_for_timeout(20)
            check(await rate() == 90, 'a touchpad’s small moves add up to one step', await rate())
            await page.click('#speedIn')
            sel = await page.evaluate("() => { const e = document.activeElement; return [e.id, e.value, e.selectionStart, e.selectionEnd]; }")
            check(sel == ['speedIn', '90', 0, 2], 'clicking it lets you type: the number, selected', sel)
            await page.keyboard.type('37'); await page.keyboard.press('Enter')
            check(await rate() == 37 and await shown() == '37%' and await page.evaluate("() => document.activeElement !== document.querySelector('#speedIn')"), 'typed 37 and Enter: 37 %', await shown())
            await wheel(100)
            check(await rate() == 30, 'from there, scrolling goes to the next tenth', await rate())
            await page.click('#speedIn'); await page.keyboard.type('250'); await page.keyboard.press('Enter')
            check(await rate() == 100, 'more than 100 is 100', await rate())
            await page.click('#speedIn'); await page.keyboard.type('3'); await page.keyboard.press('Tab')
            check(await rate() == 10, 'less than 10 is 10 (and leaving the field takes it too)', await rate())
            await page.click('#speedIn'); await page.keyboard.type('55'); await page.keyboard.press('Escape')
            check(await rate() == 10 and await shown() == '10%', 'Esc leaves it as it was', await shown())
            await page.click('#speedIn'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp')
            check(await rate() == 30 and await page.input_value('#speedIn') == '30', 'the arrow keys step it while typing', await page.input_value('#speedIn'))
            await page.keyboard.press('Enter')
            playing = await page.evaluate('() => window.__chordRemote.player.playing()')
            await page.keyboard.press('Space'); await page.wait_for_timeout(300)
            check(await page.evaluate('() => window.__chordRemote.player.playing()') != playing, 'after Enter, Space plays again')
            await page.keyboard.press('Space')
            await page.evaluate('() => window.__chordRemote.app.setSpeed(1.5)'); await page.wait_for_timeout(100)
            await page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            await wheel(-100)
            check(await rate() == 150 and await shown() == '150%', 'faster than 100 % (from the Fx page) shows, and scrolling up leaves it', await shown())
            await wheel(100)
            check(await rate() == 100, 'scrolling down brings it to 100 %', await rate())
            check(not errors, 'no page errors', errors)
            await b.close()
    finally:
        srv.terminate()
    print('all passed' if not fails else f'{len(fails)} failed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
