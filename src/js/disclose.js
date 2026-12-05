// Descriptions fold away under their heading; a small triangle beside the heading shows them.
// Markup: a heading (or a placeholder span) carries data-desc-head="key", and each description it owns
// carries data-desc="key". A description that turns into a warning (class "warn") stays visible, and
// statuses are never marked. Everything starts folded; what you open stays open until the app restarts.

const TRIANGLE = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1.4 8.4 5 3 8.6z"/></svg>';

export function initDisclosures(root = document) {
  const open = new Set();
  let n = 0;
  const descs = (key) => root.querySelectorAll(`[data-desc="${CSS.escape(key)}"]`);
  function apply(key) {
    const on = open.has(key);
    descs(key).forEach((el) => el.toggleAttribute('data-folded', !on));
    root.querySelectorAll(`button.disc[data-for="${CSS.escape(key)}"]`).forEach((b) => {
      b.setAttribute('aria-expanded', String(on));
      b.title = on ? 'Hide the description' : 'Show the description';
    });
  }
  // add a triangle to each heading in `within` that has none yet (markup put back later, such as the
  // welcome screen, gets wired again) and fold or show its descriptions to match
  function wire(within = root) {
    within.querySelectorAll('[data-desc-head]').forEach((h) => {
      const key = h.dataset.descHead;
      if (!h.querySelector(':scope > button.disc')) {
        const ids = [...descs(key)].map((d) => d.id || (d.id = `desc-${key}-${n++}`));
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'disc';
        b.dataset.for = key;
        b.setAttribute('aria-controls', ids.join(' '));
        b.setAttribute('aria-label', 'About ' + (h.dataset.descLabel || h.textContent.trim()));
        b.innerHTML = TRIANGLE;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          if (open.has(key)) open.delete(key); else open.add(key);
          apply(key);
        });
        h.appendChild(b);
      }
      apply(key);
    });
  }
  wire();
  return { wire, isOpen: (key) => open.has(key), toggle: (key, on) => { if (on ?? !open.has(key)) open.add(key); else open.delete(key); apply(key); } };
}
