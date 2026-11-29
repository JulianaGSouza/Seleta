// Modo 1 — pré-seleção: uma foto por vez; esquerda descarta, direita mantém.
import { h, icon, fmtInt, toast } from './ui.js';
import { orderedIds, decide, stats } from './store.js';
import { getThumb, memThumb } from './thumbs.js';
import { NeedsReconnect } from './photos.js';
import { AuthError } from './auth.js';
import { openViewer } from './viewer.js';

export function renderSwipe(root, ctx) {
  const p = ctx.project;
  const ids = orderedIds(p);
  const undoKey = `seleta:undo:${p.id}`;
  let undoStack = [];
  try { undoStack = JSON.parse(sessionStorage.getItem(undoKey) || '[]'); } catch {}
  const saveUndo = () => sessionStorage.setItem(undoKey, JSON.stringify(undoStack.slice(-100)));

  let pos = nextUndecided(0);
  let busy = false;

  const counter = h('div', { class: 'counter' });
  const bar = h('div', { class: 'progress' }, h('span'));
  const deck = h('div', { class: 'deck' });
  const btnNo = h('button', { class: 'round no', 'aria-label': 'Descartar (seta para a esquerda)', onclick: () => act('discard') }, icon('x'), h('span', {}, 'Descartar'));
  const btnUndo = h('button', { class: 'round undo', 'aria-label': 'Desfazer', onclick: undo }, icon('undo'), h('span', {}, 'Desfazer'));
  const btnYes = h('button', { class: 'round yes', 'aria-label': 'Manter (seta para a direita)', onclick: () => act('keep') }, icon('heart'), h('span', {}, 'Manter'));
  const actions = h('div', { class: 'swipe-actions' }, btnNo, btnUndo, btnYes);
  const hint = h('p', { class: 'hint' }, matchMedia('(pointer: fine)').matches ? '← descartar · → manter · ↑ ampliar · Z desfazer' : 'Deslize ← para descartar e → para manter · toque para ampliar');
  root.append(h('div', { class: 'swipe-head' }, counter, bar), deck, actions, hint);
  document.body.classList.add('immersive');

  function nextUndecided(from) {
    for (let i = from; i < ids.length; i++) if (!p.items[ids[i]]?.d) return i;
    for (let i = 0; i < from; i++) if (!p.items[ids[i]]?.d) return i;
    return -1;
  }

  function updateCounter() {
    const s = stats(p);
    counter.replaceChildren(h('b', {}, fmtInt(s.decided)), ` / ${fmtInt(s.total)}`, h('span', { class: 'muted' }, ` · ${fmtInt(s.kept)} mantidas`));
    bar.firstChild.style.width = (s.total ? (s.decided / s.total) * 100 : 0) + '%';
    btnUndo.disabled = !undoStack.length;
  }

  function cardFor(id, top) {
    const it = p.items[id];
    const img = h('img', { alt: it.filename, draggable: false });
    const ph = memThumb(id, 'm') || memThumb(id, 's');
    if (ph) img.src = ph;
    const msg = h('div', { class: 'card-msg', hidden: true });
    const card = h('div', { class: 'card' + (top ? ' top' : ' under') },
      img, h('div', { class: 'stamp keep' }, 'MANTER'), h('div', { class: 'stamp discard' }, 'DESCARTAR'), msg);
    getThumb(p, id, 'm', top ? 30 : 20).then((u) => { img.src = u; }).catch((e) => {
      if (!top) return;
      msg.hidden = false;
      if (e instanceof NeedsReconnect) msg.replaceChildren(h('p', {}, 'O acesso a esta foto expirou.'), h('button', { class: 'btn primary', onclick: ctx.reconnect }, 'Reconectar fotos'));
      else if (e instanceof AuthError) msg.replaceChildren(h('p', {}, 'Entre de novo com o Google para ver a foto.'), h('button', { class: 'btn primary', onclick: ctx.signIn }, 'Entrar'));
      else msg.replaceChildren(h('p', {}, e.message), h('button', { class: 'btn', onclick: draw }, 'Tentar de novo'));
    });
    return card;
  }

  function prefetch() {
    let n = 0;
    for (let i = pos + 1; i < ids.length && n < 6; i++) if (!p.items[ids[i]].d) { getThumb(p, ids[i], 'm', 15 - n).catch(() => {}); n++; }
  }

  function draw() {
    updateCounter();
    deck.replaceChildren();
    if (pos < 0) return drawDone();
    const nxt = nextAfter(pos);
    if (nxt >= 0) deck.append(cardFor(ids[nxt], false));
    const top = cardFor(ids[pos], true);
    deck.append(top);
    bindDrag(top);
    actions.hidden = false; hint.hidden = false;
    prefetch();
  }
  function nextAfter(i) { for (let j = i + 1; j < ids.length; j++) if (!p.items[ids[j]].d) return j; return -1; }

  function drawDone() {
    const s = stats(p);
    actions.hidden = true; hint.hidden = true;
    deck.append(h('div', { class: 'done card-done' },
      h('h2', {}, 'Pré-seleção concluída'),
      h('p', {}, `Você manteve ${fmtInt(s.kept)} de ${fmtInt(s.total)} fotos.`),
      h('div', { class: 'stack' },
        s.kept > 1 && h('a', { class: 'btn primary big', href: `#/p/${p.id}/compare` }, icon('compare'), 'Comparar parecidas'),
        h('a', { class: 'btn', href: `#/p/${p.id}/review` }, icon('grid'), 'Revisar escolhas'),
        undoStack.length ? h('button', { class: 'btn ghost', onclick: undo }, icon('undo'), 'Desfazer a última') : null)));
  }

  function act(d, fromDrag) {
    if (busy || pos < 0) return;
    const id = ids[pos];
    const top = deck.querySelector('.card.top');
    undoStack.push({ id, prev: p.items[id].d || null }); saveUndo();
    decide(p, id, d);
    busy = true;
    const finish = () => { busy = false; pos = nextUndecided(pos); draw(); };
    if (top && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      top.classList.add('fly', d === 'keep' ? 'right' : 'left');
      if (!fromDrag) top.style.transform = '';
      top.querySelector(`.stamp.${d}`).style.opacity = 1;
      setTimeout(finish, 220);
    } else finish();
  }

  function undo() {
    if (busy) return;
    const last = undoStack.pop(); saveUndo();
    if (!last) return;
    decide(p, last.id, last.prev);
    pos = ids.indexOf(last.id);
    if (last.prev) pos = nextUndecided(pos); // se já tinha decisão antes, só restaura
    draw();
    toast('Desfeito.', { ms: 1500 });
  }

  function bindDrag(card) {
    let start = null;
    const W = () => deck.clientWidth;
    card.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || busy || e.target.closest('button')) return;
      card.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, t: performance.now() };
      card.style.transition = 'none';
    });
    card.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      card.style.transform = `translate(${dx}px, ${dy * 0.25}px) rotate(${dx / 22}deg)`;
      const k = Math.min(1, Math.abs(dx) / (W() * 0.25));
      card.querySelector('.stamp.keep').style.opacity = dx > 0 ? k : 0;
      card.querySelector('.stamp.discard').style.opacity = dx < 0 ? k : 0;
    });
    const end = (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      const dt = performance.now() - start.t;
      start = null;
      card.style.transition = '';
      const v = Math.abs(dx) / Math.max(dt, 1);
      if (e.type !== 'pointercancel' && (Math.abs(dx) > W() * 0.28 || (v > 0.6 && Math.abs(dx) > 40))) return act(dx > 0 ? 'keep' : 'discard', true);
      card.style.transform = '';
      card.querySelectorAll('.stamp').forEach((s) => (s.style.opacity = 0));
      if (e.type !== 'pointercancel' && Math.hypot(dx, dy) < 8 && dt < 400) zoomIn();
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }

  function zoomIn() {
    if (pos < 0) return;
    openViewer(p, [ids[pos]], 0, {
      actions: [
        { label: 'Descartar', icon: 'x', cls: 'no', run: () => { closeV(); act('discard'); } },
        { label: 'Manter', icon: 'heart', cls: 'yes', run: () => { closeV(); act('keep'); } },
      ],
    });
  }
  const closeV = () => document.querySelector('.viewer .icon-btn[aria-label="Fechar"]')?.click();

  function onKey(e) {
    if (document.querySelector('.dialog-wrap, .viewer') || e.target.closest?.('input, textarea')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); act('discard'); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); act('keep'); }
    else if (e.key === 'ArrowUp' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); zoomIn(); }
    else if (e.key === 'Backspace' || e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (e.key === 'Escape') location.hash = `#/p/${p.id}`;
  }
  document.addEventListener('keydown', onKey);
  draw();
  return () => { document.removeEventListener('keydown', onKey); document.body.classList.remove('immersive'); };
}
