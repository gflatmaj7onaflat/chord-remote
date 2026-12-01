# Checks the installable-app side in real Chrome: manifest + installability (Chrome's own check),
# service worker control, and starting with the local server stopped.
import asyncio, os, subprocess, sys, time, json
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8000

def serve():
    p = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8); return p

async def main():
    srv = serve()
    async with async_playwright() as p:
        import tempfile
        ctx = await p.chromium.launch_persistent_context(tempfile.mkdtemp(prefix='cr-profile-'), executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True)
        b = ctx
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await page.goto(f'http://localhost:{PORT}/app/')
        await page.evaluate('navigator.serviceWorker.ready')
        await page.reload()  # second load is controlled by the service worker
        controlled = await page.evaluate('!!navigator.serviceWorker.controller')
        await page.wait_for_timeout(1500)
        button = await page.is_visible('#install')
        cdp = await ctx.new_cdp_session(page)
        man = await cdp.send('Page.getAppManifest')
        inst = await cdp.send('Page.getInstallabilityErrors')
        parsed = json.loads(man.get('data') or '{}')
        print('manifest errors:', man.get('errors') or 'none', '| name:', parsed.get('name'), '| display:', parsed.get('display'))
        print('installability errors:', inst.get('installabilityErrors') or 'none (installable)')
        print('controlled by service worker:', controlled, '| Install app button shown:', button)
        srv.terminate(); srv.wait(); time.sleep(0.5)
        page2 = await ctx.new_page()
        try:
            await page2.goto(f'http://localhost:{PORT}/app/', timeout=8000)
            title = await page2.title()
            ok = await page2.evaluate('!!window.__chordRemote && !!document.querySelector(".sw[data-g=aug]")')
            print('with the server stopped: loaded', repr(title), '| app running:', ok)
            await page2.screenshot(path=os.path.join(ROOT, 'e2e/offline-start.png'))
        except Exception as e:
            print('with the server stopped: FAILED', e)
        await b.close()

asyncio.run(main())
