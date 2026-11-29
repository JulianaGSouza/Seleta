// Revisão: ver mantidas, descartadas e a seleção final; mudar de ideia a qualquer momento.
import { h, icon, fmtInt } from './ui.js';
import { orderedIds, decide, isFinal, isKept, mutate } from './store.js';
import { getThumb, memThumb } from './thumbs.js';
import { openViewer } from './viewer.js';

const FILTERS = [
  { key: 'final', label: 'Seleção final', test: isFinal },
  { key: 'keep', label: 'Mantidas', test: isKept },
  { key: 'discard', label: 'Descartadas', test: (it) => it.d === 'discard' },
  { key: 'cmp', label: 'Saíram na comparação', test: (it) => isKept(it) && it.c === 'out' },
  { key: 'todo', label: 'Não vistas na pré-seleção', test: (it) => !it.d },
];

export function renderReview(root, ctx) {
  const p = ctx.project;
  let filter = sessionStorage.getItem('seleta:reviewFilter') || 'final';
  const tabs = h('div', { class: 'chips', role: 'tablist' });
  const grid = h('div', { class: 'grid' });
  const empty = h('p', { class: 'muted center pad', hidden: true });
  root.append(tabs, grid, empty);

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      const img = e.target.querySelector('img');
      io.unobserve(e.target);
      getThumb(p, e.target.dataset.id, 's', 1).then((u) => (img.src = u)).catch(() => e.target.classList.add('err'));
    }
  }, { rootMargin: '600px 0px' });

  function list() { const f = FILTERS.find((x) => x.key === filter); return orderedIds(p).filter((id) => f.test(p.items[id])); }

  function badge(it) {
    if (isFinal(it)) return h('span', { class: 'badge yes' }, icon('check'));
    if (it.d === 'discard') return h('span', { class: 'badge no' }, icon('x'));
    if (it.c === 'out') return h('span', { class: 'badge cmp' }, icon('compare'));
    return null;
  }

  function draw() {
    tabs.replaceChildren(...FILTERS.map((f) => {
      const n = Object.values(p.items).filter(f.test).length;
      if (f.key === 'cmp' && !n) return null;
      return h('button', { class: 'chip' + (f.key === filter ? ' on' : ''), role: 'tab', 'aria-selected': String(f.key === filter), onclick: () => { filter = f.key; sessionStorage.setItem('seleta:reviewFilter', filter); draw(); } }, f.label, h('span', { class: 'chip-n' }, fmtInt(n)));
    }));
    const ids = list();
    io.disconnect();
    grid.replaceChildren(...ids.map((id, i) => {
      const it = p.items[id];
      const img = h('img', { alt: it.filename, loading: 'lazy', src: memThumb(id, 's') || null });
      const tile = h('button', { class: 'tile', 'data-id': id, onclick: () => open(ids, i), 'aria-label': it.filename }, img, badge(it));
      if (!img.src) io.observe(tile);
      return tile;
    }));
    empty.hidden = !!ids.length;
    empty.textContent = 'Nada por aqui.';
  }

  function open(ids, i) {
    openViewer(p, ids, i, {
      actions: [
        { label: 'Descartar', icon: 'x', cls: 'no', active: (it) => it.d === 'discard', run: (id) => decide(p, id, 'discard') },
        { label: 'Manter', icon: 'heart', cls: 'yes', active: (it) => isFinal(it), run: (id) => {
          decide(p, id, 'keep');
          mutate(p, () => { p.items[id].c = undefined; p.items[id].ct = Date.now(); });
        } },
      ],
      onClose: draw,
    });
  }

  draw();
  return () => io.disconnect();
}
