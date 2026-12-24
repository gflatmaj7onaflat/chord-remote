// The graphics card: whether the app can reach it (WebGPU; stem separation and the bar finder run on it when
// it gives the same answers as the processor), and on Linux the way to reach the cards Chromium leaves off
// by itself: Vulkan switched on at the next start (desktop/main.js), with the way back.
import { $, esc } from './util.js';

const titleCase = (s) => String(s || '').replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bAmd\b/, 'AMD').replace(/\bNvidia\b/i, 'NVIDIA').replace(/\bRdna\b/i, 'RDNA');

/** What WebGPU offers here: { ok, soft, name } (ok: a real graphics card). */
export async function probeGpu() {
  if (!navigator.gpu) return { ok: false, soft: false, name: '' };
  let ad = null;
  try { ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (e) { ad = null; }
  if (!ad) return { ok: false, soft: false, name: '' };
  const info = ad.info || {};
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
  const soft = !!(ad.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|softpipe|software|microsoft basic/i.test(text));
  const name = info.description || [titleCase(info.vendor), titleCase(String(info.architecture || '').replace(/-/g, ' '))].filter(Boolean).join(' ');
  return { ok: !soft, soft, name: name || 'a graphics card' };
}

export function initGpu(app) {
  const d = app.desktop;
  // a start with Vulkan switched on got as far as a drawn window: keep it
  if (d && d.gpuOk) requestAnimationFrame(() => requestAnimationFrame(() => { d.gpuOk().catch(() => {}); }));
  const btn = $('#gpuMode');
  let mode = 'auto';
  btn.addEventListener('click', () => {
    if (!d || !d.setGpuMode) return;
    btn.disabled = true;
    btn.textContent = 'Restarting…';
    d.setGpuMode(mode === 'vulkan' ? 'auto' : 'vulkan');
  });
  async function render() {
    const st = $('#gpuStatus'), row = $('#gpuRow');
    st.textContent = 'Looking for it…';
    const [g, info] = await Promise.all([probeGpu(), d && d.gpuInfo ? d.gpuInfo().catch(() => null) : null]);
    mode = (info && info.mode) || 'auto';
    const linux = info && info.platform === 'linux';
    let text;
    if (g.ok) text = `In use: <b>${esc(g.name)}</b>${mode === 'vulkan' ? ', through Vulkan' : ''}. Stem separation and the bar finder run on it.`;
    else if (g.soft) text = 'Only a software stand-in for a graphics card is there, which is slower than the processor: stems and bars run on the processor.';
    else if (linux && mode === 'vulkan') text = 'Still out of reach with Vulkan switched on. Check that your card’s Vulkan driver is installed (vulkan-radeon for AMD, vulkan-intel for Intel, nvidia-utils for NVIDIA), then start the app again.';
    else if (linux) text = 'Out of reach: Chromium, which the app runs in, leaves WebGPU off for this card on Linux, so stems and bars run on the processor. Switching Vulkan on reaches most cards.';
    else text = 'Out of reach: stems and bars run on the processor.';
    if (info && info.failed && mode !== 'vulkan') text += ` (The last start with Vulkan didn’t work${info.why ? `: ${esc(info.why)}` : ''}. The app went back to the usual way.)`;
    st.innerHTML = text;
    // what Chromium itself says, for telling someone else what's going on
    const fs = info && info.status, dev = info && info.device;
    const detail = fs ? `Chromium: WebGPU ${fs.webgpu || '?'}, Vulkan ${fs.vulkan || '?'}, compositing ${fs.gpu_compositing || '?'}${dev ? `; card ${dev.vendorId != null ? '0x' + dev.vendorId.toString(16) : '?'}:${dev.deviceId != null ? '0x' + dev.deviceId.toString(16) : '?'}${dev.driverVendor ? ' ' + dev.driverVendor : ''}` : ''}` : '';
    $('#gpuDetail').textContent = detail;
    $('#gpuDetail').hidden = !detail;
    row.hidden = !linux;
    btn.disabled = false;
    btn.textContent = mode === 'vulkan' ? 'Back to the usual way (restarts)' : 'Switch Vulkan on (restarts)';
  }
  return { render, probe: probeGpu };
}
