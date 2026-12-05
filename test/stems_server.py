# Two local servers for the stems tests: the app (optionally cross-origin isolated, which gives the
# browser threads) and a stand-in for Hugging Face serving model files with its CORS headers.
#   python3 test/stems_server.py APP_PORT HF_PORT HF_DIR [isolated]
import http.server, os, sys, threading
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
app_port, hf_port, hf_dir = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
isolated = len(sys.argv) > 4 and sys.argv[4] == 'isolated'

class App(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=os.path.join(ROOT, 'app'), **k)
    def end_headers(self):
        if isolated:
            self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
            self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *a): pass

class HF(http.server.SimpleHTTPRequestHandler):
    hits = 0
    def __init__(self, *a, **k): super().__init__(*a, directory=hf_dir, **k)
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Expose-Headers', 'Content-Length')
        self.send_header('Cross-Origin-Resource-Policy', 'cross-origin')
        super().end_headers()
    def do_GET(self):
        if self.path.endswith('/hits'):
            body = str(HF.hits).encode(); self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body); return
        if self.path.endswith('.safetensors'): HF.hits += 1
        super().do_GET()
    def log_message(self, *a): pass

for H in (App, HF): H.extensions_map.update({'.mjs': 'text/javascript', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream'})
a = http.server.ThreadingHTTPServer(('127.0.0.1', app_port), App)
h = http.server.ThreadingHTTPServer(('127.0.0.1', hf_port), HF)
threading.Thread(target=h.serve_forever, daemon=True).start()
a.serve_forever()
