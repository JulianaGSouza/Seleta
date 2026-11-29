// Visualizador em tela cheia, com zoom e (opcional) ações e navegação.
import { h, icon, fmtDate } from './ui.js';
import { getThumb, memThumb } from './thumbs.js';
import { SyncZoom } from './zoom.js';

export function openViewer(project, ids, index, { actions, onClose } = {}) {
  let i = index;
  let zoom;
  const img = h('img', { alt: '', draggable: false });
  const pane = h('div', { class: 'zoom-pane' }, img);
  const info = h('div', { class: 'viewer-info' });
  const act = h('div', { class: 'viewer-actions' });
  const prev = h('button', { class: 'icon-btn nav prev', 'aria-label': 'Anterior', onclick: () => go(-1) }, icon('back'));
  const next = h('button', { class: 'icon-btn nav next', 'aria-label': 'Próxima', onclick: () => go(1) }, icon('back', 'flip'));
  const wrap = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'viewer-top' }, info, h('button', { class: 'icon-btn', 'aria-label': 'Fechar', onclick: close }, icon('x'))),
    pane, ids.length > 1 && prev, ids.length > 1 && next, act);
  document.getElementById('overlay-root').append(wrap);
  zoom = new SyncZoom([pane], { onZoom: (s) => { if (s > 1.3) upgrade(); } });

  let token = 0;
  function show() {
    const id = ids[i];
    const it = project.items[id];
    const my = ++token;
    zoom.reset(false);
    img.src = memThumb(id, 'l') || memThumb(id, 'm') || memThumb(id, 's') || '';
    info.replaceChildren(h('strong', {}, it.filename), h('span', {}, fmtDate(it.createTime)), ids.length > 1 ? h('span', {}, `${i + 1} de ${ids.length}`) : null);
    getThumb(project, id, 'm', 10).then((u) => { if (my === token && !memThumb(id, 'l')) img.src = u; }).catch(() => {});
    upgraded = false;
    // o toque abre já a versão maior, para ver detalhes
    upgrade();
    if (actions) {
      act.replaceChildren(...actions.map((a) => h('button', {
        class: 'btn ' + (a.cls || '') + (a.active?.(it) ? ' active' : ''),
        onclick: () => { a.run(id); show(); },
      }, a.icon && icon(a.icon), a.label)));
    }
    prev.disabled = i === 0; next.disabled = i === ids.length - 1;
  }
  let upgraded = false;
  function upgrade() {
    if (upgraded) return; upgraded = true;
    const id = ids[i], my = token;
    getThumb(project, id, 'l', 9).then((u) => { if (my === token) img.src = u; }).catch(() => {});
  }
  function go(d) { const n = i + d; if (n >= 0 && n < ids.length) { i = n; show(); } }
  function key(e) {
    e.stopImmediatePropagation();
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft' && ids.length > 1) go(-1);
    else if (e.key === 'ArrowRight' && ids.length > 1) go(1);
  }
  function close() { document.removeEventListener('keydown', key, true); zoom.destroy(); wrap.remove(); onClose?.(); }
  document.addEventListener('keydown', key, true);
  show();
  return { close };
}
