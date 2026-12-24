# The Graphics card setting in the packaged desktop app: Settings says whether WebGPU reaches a graphics card;
# on Linux a start with Vulkan switched on (graphics.json: mode vulkan, trial 1) is kept once the window is
# drawn, and a start with Vulkan that never got that far (trial 2) goes back to the usual way and says so.
# A start with Vulkan that hangs (its graphics process frozen here with SIGSTOP) gives up by itself after a
# while, or at once when the app is opened again, and opens again the usual way, saying why; and
# `chord-feature --usual-graphics` starts the usual way whatever was set.
# Needs: npm run dist:linux; pip install playwright; Xvfb when there is no display (xvfb-run python3 ...).
import asyncio, json, os, signal, subprocess, sys, threading, time, urllib.request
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

def set_prefs(prefs):
    if prefs is None:
        if os.path.exists(GPU): os.remove(GPU)
    else:
        os.makedirs(os.path.dirname(GPU), exist_ok=True); json.dump(prefs, open(GPU, 'w'))
def kill_all():
    for sig in ('-CONT', '-KILL'): subprocess.run(['pkill', sig, '-f', APP], capture_output=True)
    time.sleep(0.5)

def freezer(proc):
    """Freezes the graphics processes of the app started as proc as soon as they're there (under its zygote, a
    child of its main process), until it ends: a start that hangs."""
    done = threading.Event()
    def run():
        while not done.is_set() and proc.poll() is None:
            rows = [r.split(None, 2) for r in subprocess.run(['ps', '-eo', 'pid,ppid,args'], capture_output=True, text=True).stdout.splitlines()[1:]]
            ours = {proc.pid} | {int(r[0]) for r in rows if len(r) == 3 and int(r[1]) == proc.pid}
            for r in rows:
                if len(r) == 3 and int(r[1]) in ours and '--type=gpu-process' in r[2]:
                    try: os.kill(int(r[0]), signal.SIGSTOP)
                    except ProcessLookupError: pass
            time.sleep(0.005)
    threading.Thread(target=run, daemon=True).start()
    return done

async def settings(label):
    """What the app now running says in Settings → Graphics card."""
    out = {}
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
        out['button'] = await page.inner_text('#gpuMode')
        out['prefs'] = read_gpu()
        await b.close()
    return out

async def hung(label, wait_s, reopen_after=None):
    """A start with Vulkan whose graphics process hangs: does it give up and open again the usual way?"""
    kill_all()
    set_prefs({'mode': 'vulkan', 'trial': 1, 'before': 'disabled_software'})
    env = dict(os.environ, CHORD_FEATURE_GPU_WAIT_S=str(wait_s))
    t0 = time.time()
    proc = subprocess.Popen([APP] + FLAGS, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    done = freezer(proc)
    second = None
    try:
        if reopen_after:
            time.sleep(reopen_after)
            second = subprocess.Popen([APP] + (['--no-sandbox'] if os.geteuid() == 0 else []), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try: proc.wait(wait_s + 15); gone = time.time() - t0
        except subprocess.TimeoutExpired: gone = None
        done.set()
        out = {'gone': gone, 'prefs': read_gpu()}
        if gone is not None: out.update(await settings(label))
        return out
    finally:
        done.set()
        if second:
            try: second.wait(5)
            except subprocess.TimeoutExpired: pass
        kill_all()

async def session(prefs, label, extra=()):
    set_prefs(prefs)
    proc = subprocess.Popen([APP] + FLAGS + list(extra), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
    check(f['info'] and f['info']['mode'] == 'auto' and f['info']['failed'] and 'didn’t work: the app closed before its window came up' in f['status'], 'goes back to the usual way and says why', f['status'])
    print('a start with Vulkan that hangs')
    h = await hung('hung', 6)
    why = 'its window didn’t come up within 6 s'
    check(h['gone'] is not None and h['gone'] < 14 and h['prefs'] and h['prefs'].get('mode') == 'auto' and h['prefs'].get('why') == why,
          'gives up by itself after the wait, back to the usual way', {k: h.get(k) for k in ('gone', 'prefs')})
    check(h.get('info') and h['info']['mode'] == 'auto' and why in h.get('status', ''), 'and opens again that way, saying why', h.get('status'))
    print('opened again while a start with Vulkan hangs')
    r = await hung('reopened', 60, reopen_after=3)
    why = 'it was opened again before its window came up'
    check(r['gone'] is not None and r['gone'] < 9 and r['prefs'] and r['prefs'].get('why') == why, 'opening it again gives up at once and opens the usual way', {k: r.get(k) for k in ('gone', 'prefs')})
    check(r.get('info') and r['info']['mode'] == 'auto' and why in r.get('status', ''), 'saying why', r.get('status'))
    print('--usual-graphics')
    u = await session({'mode': 'vulkan'}, 'usual flag', extra=['--usual-graphics'])
    check(u['info'] and u['info']['mode'] == 'auto' and u['prefs'] == {'mode': 'auto'}, 'chord-feature --usual-graphics starts the usual way, whatever was set', u['prefs'])
    if os.path.exists(GPU): os.remove(GPU)
    print('FAILED: ' + ', '.join(failures) if failures else 'all graphics card checks passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
