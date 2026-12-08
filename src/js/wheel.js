// The mouse wheel moves any slider it's over: up (or right) raises it. A notch is one step where the range is short,
// and a round share of it, about a fortieth, where it's long (Speed moves 5%); with Shift a notch is always one step.
// A touchpad's small scrolls add up to notches. The slider gets the same input and change events dragging sends.

const NICE = [1, 2, 5, 10, 20, 25, 50, 100];
let acc = 0, accEl = null;

/** Whole notches in this wheel event over el (0 while a touchpad's scroll is still adding up). */
export function wheelNotches(e, el) {
  // Chrome on Windows and Linux turns a Shift+wheel sideways: read that as the wheel it was, so Shift only
  // makes the step finer and never flips the direction
  const sideways = e.shiftKey && !e.deltaY && e.deltaX;
  const d = sideways ? -e.deltaX : Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? -e.deltaY : e.deltaX;
  const px = e.deltaMode === 1 ? d * 33 : e.deltaMode === 2 ? d * 400 : d;
  if (accEl !== el) { acc = 0; accEl = el; }
  if (Math.abs(px) >= 40) { acc = 0; return Math.sign(px); } // a mouse: one event a notch
  acc += px;
  if (Math.abs(acc) < 50) return 0;
  const n = Math.sign(acc);
  acc = 0;
  return n;
}

export function initWheel() {
  document.addEventListener('wheel', (e) => {
    const r = e.target.closest && e.target.closest('input[type=range]');
    if (!r || r.disabled) return;
    e.preventDefault();
    const n = wheelNotches(e, r);
    if (!n) return;
    const min = r.min === '' ? 0 : +r.min, max = r.max === '' ? 100 : +r.max;
    const step = r.step === 'any' || !(+r.step > 0) ? (max - min) / 100 : +r.step;
    let inc = step;
    if (!e.shiftKey && (max - min) / step > 60) {
      const want = (max - min) / 40 / step;
      inc = step * (NICE.find((k) => k >= want * 0.75) || Math.round(want));
    }
    let v = Math.max(min, Math.min(max, +r.value + n * inc));
    v = min + Math.round((v - min) / step) * step;
    if (Math.abs(v - +r.value) < step / 2) return;
    r.value = v;
    r.dispatchEvent(new Event('input', { bubbles: true }));
    clearTimeout(r._wheelChange);
    r._wheelChange = setTimeout(() => r.dispatchEvent(new Event('change', { bubbles: true })), 300);
  }, { passive: false, capture: true });
}
