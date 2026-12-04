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
fs.copyFileSync(here('src/index.html'), path.join(out, 'index.html'));
fs.copyFileSync(here('src/app.css'), path.join(out, 'app.css'));
const stretchDir = here('node_modules/signalsmith-stretch');
fs.writeFileSync(path.join(out, 'vendor/SignalsmithStretch.js'), patchStretch(fs.readFileSync(path.join(stretchDir, 'SignalsmithStretch.js'), 'utf8')));
fs.copyFileSync(here('src/vendor/SignalsmithStretch-LICENSE.txt'), path.join(out, 'vendor/SignalsmithStretch-LICENSE.txt'));
for (const f of fs.readdirSync(here('src/fonts'))) fs.copyFileSync(here('src/fonts', f), path.join(out, 'fonts', f));
for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) fs.copyFileSync(here('src/pwa', f), path.join(out, f));

const hash = crypto.createHash('sha1');
for (const f of ['index.html', 'app.css', 'app.js', 'vendor/SignalsmithStretch.js', 'manifest.webmanifest']) hash.update(fs.readFileSync(path.join(out, f)));
const version = hash.digest('hex').slice(0, 10);
fs.writeFileSync(path.join(out, 'sw.js'), fs.readFileSync(here('src/pwa/sw.js'), 'utf8').replace('__VERSION__', version));
const kb = (f) => (fs.statSync(path.join(out, f)).size / 1024).toFixed(0) + ' KB';
console.log(`app/: app.js ${kb('app.js')}, app.css ${kb('app.css')}, stretch ${kb('vendor/SignalsmithStretch.js')}; service worker ${version}`);
