# The top bar stays one row from a wide screen down to an 800 px window (only a phone-narrow one wraps): nothing
# but the link field shrinks, every word stays inside its button and the last button stays on screen. Checked with the longest label
# the gesture light shows, with and without the Install app button a browser may add. Saves e2e/top-<width>.png.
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
            check(not errors, 'no page errors', errors)
            await b.close()
    finally:
        srv.terminate()
    print('all passed' if not fails else f'{len(fails)} failed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
