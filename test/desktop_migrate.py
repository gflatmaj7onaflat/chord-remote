# The rename's carry-over in the packaged Linux app: Chord Remote's folder (settings, voicings, stems,
# the model) becomes Chord Feature's on the first start, unless Chord Feature already has one or Chord
# Remote is still running. Each case runs against a throwaway XDG_CONFIG_HOME.
# Needs: npm run dist:linux; Xvfb when there is no display (xvfb-run python3 test/desktop_migrate.py).
import json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('APP', os.path.join(ROOT, 'dist/linux-unpacked/chord-feature'))
PORT = 9335  # its own port, apart from desktop_stems_e2e.py
fails = []
def check(ok, what, detail=''):
    print(('  ok   ' if ok else '  FAIL ') + what + (('  [' + str(detail) + ']') if detail != '' else ''))
    if not ok: fails.append(what)

def window_up(timeout):
    # the app's page, not just the DevTools port (which opens even when only a message box shows)
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % PORT, timeout=1) as r:
                if any(t.get('type') == 'page' and t.get('url', '').startswith('http://127.0.0.1') for t in json.load(r)):
                    return True
        except Exception:
            pass
        time.sleep(0.3)
    return False

def run(cfg, wait=20):
    env = dict(os.environ, XDG_CONFIG_HOME=cfg)
    flags = ['--remote-debugging-port=%d' % PORT] + (['--no-sandbox'] if os.geteuid() == 0 else [])
    p = subprocess.Popen([APP] + flags, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    up = window_up(wait)
    p.terminate()
    try: p.wait(10)
    except subprocess.TimeoutExpired: p.kill(); p.wait()
    time.sleep(0.5)
    return up

def old_folder(cfg, lock_pid=None):
    old = os.path.join(cfg, 'Chord Remote')
    os.makedirs(os.path.join(old, 'Local Storage'))
    with open(os.path.join(old, 'marker.json'), 'w') as f: json.dump({'from': 'Chord Remote'}, f)
    if lock_pid is not None:
        os.symlink('%s-%d' % (socket.gethostname(), lock_pid), os.path.join(old, 'SingletonLock'))
    return old

print('first start after the rename: the folder moves (a lock left by a crash doesn’t stop it)')
cfg = tempfile.mkdtemp()
old = old_folder(cfg, lock_pid=4194301)  # no such process
up = run(cfg)
new = os.path.join(cfg, 'Chord Feature')
check(up, 'the app opens its window')
check(os.path.isfile(os.path.join(new, 'marker.json')) and os.path.isdir(os.path.join(new, 'Local Storage')), 'Chord Remote’s folder is now Chord Feature’s', sorted(os.listdir(new)) if os.path.isdir(new) else None)
check(not os.path.exists(old), 'and the old one is gone')
shutil.rmtree(cfg)

print('Chord Feature already has a folder in use: nothing moves')
cfg = tempfile.mkdtemp()
old = old_folder(cfg)
os.makedirs(os.path.join(cfg, 'Chord Feature'))
with open(os.path.join(cfg, 'Chord Feature', 'Local State'), 'w') as f: f.write('{}')  # Electron's own empty folder doesn't count
up = run(cfg)
kept = os.path.isfile(os.path.join(old, 'marker.json')) and not os.path.exists(os.path.join(cfg, 'Chord Feature', 'marker.json'))
check(up, 'the app opens its window')
check(kept, 'both folders stay as they were', sorted(os.listdir(cfg)))
shutil.rmtree(cfg)

print('Chord Remote still running: nothing moves, and the app stops with a message instead of a window')
cfg = tempfile.mkdtemp()
old = old_folder(cfg, lock_pid=os.getpid())  # a live process holds the lock
up = run(cfg, wait=6)
check(not up, 'no window opens')
check(os.path.isfile(os.path.join(old, 'marker.json')) and not os.path.exists(os.path.join(cfg, 'Chord Feature', 'marker.json')), 'Chord Remote’s folder stays put')
shutil.rmtree(cfg)

print('\n' + (f'{len(fails)} failed' if fails else 'all passed'))
sys.exit(1 if fails else 0)
