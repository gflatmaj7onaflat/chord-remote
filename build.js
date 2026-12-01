// Builds the app into app/: the page (engine inlined), typeface, manifest, icons and a versioned service worker.
// The desktop app (desktop/main.js) serves the same app/ folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const here = (...p) => path.join(__dirname, ...p);
const page = fs.readFileSync(here('src/app.html'), 'utf8');
const engine = fs.readFileSync(here('src/engine.js'), 'utf8');
if (engine.includes('</script')) throw new Error('engine contains </script');
const out = page.replace('/*__ENGINE__*/', () => engine);
fs.mkdirSync(here('app'), { recursive: true });
fs.writeFileSync(here('app/index.html'), out);
for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) fs.copyFileSync(here('src/pwa', f), here('app', f));
fs.mkdirSync(here('app/fonts'), { recursive: true });
for (const f of fs.readdirSync(here('src/fonts'))) fs.copyFileSync(here('src/fonts', f), here('app/fonts', f));
const version = crypto.createHash('sha1').update(out).update(fs.readFileSync(here('src/pwa/manifest.webmanifest'))).update(fs.readFileSync(here('src/fonts/archivo-latin-wdth-normal.woff2'))).digest('hex').slice(0, 10);
fs.writeFileSync(here('app/sw.js'), fs.readFileSync(here('src/pwa/sw.js'), 'utf8').replace('__VERSION__', version));
console.log('app/index.html', (out.length / 1024).toFixed(1) + ' KB, service worker version ' + version);
