# The Graphics card setting in the packaged desktop app: Settings says whether WebGPU reaches a graphics card;
# on Linux a start with Vulkan switched on (graphics.json: mode vulkan, trial 1) is kept once the window is
# drawn, and a start with Vulkan that never got that far (trial 2) goes back to the usual way and says so.
# Needs: npm run dist:linux; pip install playwright; Xvfb when there is no display (xvfb-run python3 ...).
import asyncio, json, os, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
PORT = 9337
FLAGS = ['--remote-debugging-port=%d' % PORT] + (['--no-sandbox'] if os.geteuid() == 0 else [])
GPU = os.path.join(os.path.expanduser('~'), '.config', 'Chord Feature', 'graphics.json')
failures = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: failures.append(what)
def wait_for_devtools(timeout=25):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/json/version' % PORT, timeout=1) as r: return json.load(r)
        except Exception: time.sleep(0.3)
    return None
def read_gpu():
    try: return json.load(open(GPU))
    except Exception: return None

async def session(prefs, label):
    if prefs is None:
        if os.path.exists(GPU): os.remove(GPU)
    else:
        os.makedirs(os.path.dirname(GPU), exist_ok=True); json.dump(prefs, open(GPU, 'w'))
    proc = subprocess.Popen([APP] + FLAGS, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    out = {}
    try:
        check(wait_for_devtools() is not None, f'{label}: the app starts')
        async with async_playwright() as p:
            b = await p.chromium.connect_over_cdp('http://127.0.0.1:%d' % PORT)
            page = None
            for _ in range(60):
                pages = [pg for c in b.contexts for pg in c.pages if pg.url.startswith('http://127.0.0.1')]
                if pages: page = pages[0]; break
                await asyncio.sleep(0.25)
            await page.wait_for_timeout(1500)
            out['info'] = await page.evaluate('() => window.chordRemoteDesktop.gpuInfo()')
            await page.click('#openSettings')
            await page.wait_for_timeout(1200)
            out['status'] = await page.inner_text('#gpuStatus')
            out['row'] = await page.evaluate("() => !document.querySelector('#gpuRow').hidden")
            out['button'] = await page.inner_text('#gpuMode')
            out['prefs'] = read_gpu()
            await b.close()
    finally:
        proc.terminate()
        try: proc.wait(10)
        except Exception: proc.kill()
    return out

async def main():
    if not os.path.exists(APP): print('no packaged app at', APP); sys.exit(2)
    print('the usual way')
    a = await session(None, 'usual')
    check(a['info'] and a['info']['mode'] == 'auto' and a['row'] and 'Vulkan' in a['button'], 'Settings → Graphics card: what the app reaches, and the Vulkan switch', a)
    print('a start with Vulkan')
    v = await session({'mode': 'vulkan', 'trial': 1}, 'vulkan')
    check(v['info'] and v['info']['mode'] == 'vulkan' and v['prefs'] == {'mode': 'vulkan'}, 'a start with Vulkan that draws its window is kept', v['prefs'])
    check('Back to the usual way' in v['button'], 'and offers the way back', v['button'])
    print('a start with Vulkan that never came up')
    f = await session({'mode': 'vulkan', 'trial': 2}, 'failed')
    check(f['info'] and f['info']['mode'] == 'auto' and f['info']['failed'] and 'didn’t come up' in f['status'], 'goes back to the usual way and says why', f)
    if os.path.exists(GPU): os.remove(GPU)
    print('FAILED: ' + ', '.join(failures) if failures else 'all graphics card checks passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
