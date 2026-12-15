// Builds the app into app/: page, styles, the bundled script (engine included), the stretch library,
// typeface, manifest, icons and a versioned service worker. The desktop app serves the same folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const esbuild = require('esbuild');
const { patchStretch } = require('./tools/patch-stretch.js');

const here = (...p) => path.join(__dirname, ...p);
const out = here('app');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });

const worker = esbuild.buildSync({
  entryPoints: [here('src/js/notesworker.js')], bundle: true, format: 'iife', target: ['chrome110'], write: false, minify: true, logLevel: 'warning',
}).outputFiles[0].text;
esbuild.buildSync({
  entryPoints: [here('src/js/main.js')], define: { __NOTES_WORKER__: JSON.stringify(worker) },
  bundle: true, format: 'iife', target: ['chrome110'], outfile: path.join(out, 'app.js'),
  legalComments: 'inline', logLevel: 'warning',
});
// stem separation: its worker (a module, so it can load ONNX Runtime's own modules), the network
// without weights, and ONNX Runtime Web: the plain build for the processor, the WebGPU one for graphics cards
esbuild.buildSync({
  entryPoints: [here('src/js/stemsworker.js')], bundle: true, format: 'esm', target: ['chrome120'], outfile: path.join(out, 'stemsworker.js'),
  minify: true, legalComments: 'inline', logLevel: 'warning',
});
// transcription: its worker (bars with Beat This!, notes with Basic Pitch), the note model, which is small
// enough to ship (the bar finder's weights download when first needed), and the score engraver
esbuild.buildSync({
  entryPoints: [here('src/js/transcribeworker.js')], bundle: true, format: 'esm', target: ['chrome120'], outfile: path.join(out, 'transcribeworker.js'),
  minify: true, legalComments: 'inline', logLevel: 'warning',
});
fs.mkdirSync(path.join(out, 'models'), { recursive: true });
for (const f of ['basic-pitch.onnx', 'basic-pitch-LICENSE.txt', 'NOTICE.txt']) fs.copyFileSync(here('src/models', f), path.join(out, 'models', f));
fs.copyFileSync(here('src/js/beatthis/LICENSE.txt'), path.join(out, 'models/beat-this-LICENSE.txt'));
const osmdDir = here('node_modules/opensheetmusicdisplay');
fs.copyFileSync(path.join(osmdDir, 'build/opensheetmusicdisplay.min.js'), path.join(out, 'vendor/osmd.min.js'));
fs.copyFileSync(path.join(osmdDir, 'LICENSE'), path.join(out, 'vendor/osmd-LICENSE.txt'));
fs.copyFileSync(path.join(osmdDir, 'build/opensheetmusicdisplay.min.js.LICENSE.txt'), path.join(out, 'vendor/osmd-bundled-LICENSES.txt'));
fs.mkdirSync(path.join(out, 'stems'), { recursive: true });
for (const f of ['htdemucs.onnx', 'htdemucs.json']) fs.copyFileSync(here('src/stems', f), path.join(out, 'stems', f));
const ortDir = here('node_modules/onnxruntime-web/dist');
fs.mkdirSync(path.join(out, 'vendor/ort'), { recursive: true });
for (const f of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm',
  'ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) fs.copyFileSync(path.join(ortDir, f), path.join(out, 'vendor/ort', f));
fs.copyFileSync(here('src/vendor/onnxruntime-LICENSE.txt'), path.join(out, 'vendor/ort/LICENSE.txt'));
fs.copyFileSync(here('src/stems/NOTICE.txt'), path.join(out, 'stems/NOTICE.txt'));
fs.copyFileSync(here('src/index.html'), path.join(out, 'index.html'));
fs.copyFileSync(here('src/app.css'), path.join(out, 'app.css'));
const stretchDir = here('node_modules/signalsmith-stretch');
fs.writeFileSync(path.join(out, 'vendor/SignalsmithStretch.js'), patchStretch(fs.readFileSync(path.join(stretchDir, 'SignalsmithStretch.js'), 'utf8')));
fs.copyFileSync(here('src/vendor/SignalsmithStretch-LICENSE.txt'), path.join(out, 'vendor/SignalsmithStretch-LICENSE.txt'));
for (const f of fs.readdirSync(here('src/fonts'))) fs.copyFileSync(here('src/fonts', f), path.join(out, 'fonts', f));
fs.mkdirSync(path.join(out, 'pedals'), { recursive: true });
const pedalArt = fs.readdirSync(here('src/pedals')).filter((f) => f.endsWith('.webp')).sort(); // tools/render_pedals.py
for (const f of pedalArt) fs.copyFileSync(here('src/pedals', f), path.join(out, 'pedals', f));
for (const f of ['manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) fs.copyFileSync(here('src/pwa', f), path.join(out, f));

const hash = crypto.createHash('sha1');
for (const f of ['index.html', 'app.css', 'app.js', 'stemsworker.js', 'transcribeworker.js', 'vendor/SignalsmithStretch.js', 'manifest.webmanifest', ...pedalArt.map((f) => 'pedals/' + f)]) hash.update(fs.readFileSync(path.join(out, f)));
const version = hash.digest('hex').slice(0, 10);
fs.writeFileSync(path.join(out, 'sw.js'), fs.readFileSync(here('src/pwa/sw.js'), 'utf8').replace('__VERSION__', version).replace('__PEDAL_FILES__', JSON.stringify(pedalArt.map((f) => './pedals/' + f))));
const kb = (f) => (fs.statSync(path.join(out, f)).size / 1024).toFixed(0) + ' KB';
console.log(`app/: app.js ${kb('app.js')}, app.css ${kb('app.css')}, stretch ${kb('vendor/SignalsmithStretch.js')}, stems worker ${kb('stemsworker.js')}, transcription worker ${kb('transcribeworker.js')}, engraver ${kb('vendor/osmd.min.js')}; service worker ${version}`);
