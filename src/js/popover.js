// A small floating editor used for markers, text notes and names.
import { clamp } from './util.js';

export class Popover {
  constructor(el) {
    this.el = el; this.onClose = null;
    document.addEventListener('pointerdown', (e) => { if (!el.hidden && !el.contains(e.target)) this.close(); }, true);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
      else if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
        const ok = el.querySelector('[data-ok]');
        if (ok) { e.preventDefault(); ok.click(); }
      }
      e.stopPropagation(); // keys typed here are not shortcuts
    });
  }
  get open() { return !this.el.hidden; }
  show(x, y, html, bind) {
    this.close();
    const el = this.el;
    el.innerHTML = html;
    el.hidden = false;
    const r = el.getBoundingClientRect();
    el.style.left = clamp(x - 20, 8, window.innerWidth - r.width - 8) + 'px';
    el.style.top = (y + r.height + 16 > window.innerHeight ? clamp(y - r.height - 12, 8, window.innerHeight - r.height - 8) : y + 12) + 'px';
    if (bind) bind(el);
    const f = el.querySelector('[autofocus], input, textarea');
    if (f) { f.focus(); if (f.select) f.select(); }
  }
  close() {
    if (this.el.hidden) return;
    this.el.hidden = true; this.el.innerHTML = '';
    const cb = this.onClose; this.onClose = null;
    if (cb) cb();
  }
}
