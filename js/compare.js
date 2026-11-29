// Modo 2 — comparar fotos parecidas, em pares, como um torneio.
import { h, icon, fmtInt, toast, confirmDialog } from './ui.js';
import { orderedIds, mutate } from './store.js';
import { getThumb, memThumb } from './thumbs.js';
import { NeedsReconnect } from './photos.js';
import { AuthError } from './auth.js';
import { SENS, dhashFromUrl, groupSimilar, groupKey, newTournament, pair, choose, undo as undoT, winners } from './similar.js';
import { SyncZoom } from './zoom.js';

export function renderCompare(root, ctx) {
  const p = ctx.project;
  p.compare ||= { sens: 'normal', groups: {} };
  let alive = true;
  let groups = [];
  let gi = 0;
  let zoom = null;
  const log = []; // chaves de grupos, na ordem das escolhas (para desfazer entre grupos)

  const kept = () => orderedIds(p).filter((id) => p.items[id].d === 'keep');

  // ---------- 1. Analisar ----------
  async function analyze() {
    const todo = kept().filter((id) => !p.items[id].hash);
    if (!todo.length) return true;
    const bar = h('div', { class: 'progress' }, h('span'));
    const txt = h('p', { class: 'muted' });
    root.replaceChildren(h('section', { class: 'card center' }, h('h2', {}, 'Procurando fotos parecidas…'), txt, bar,
      h('p', { class: 'note' }, 'Usamos só as miniaturas. Pode levar um minuto com muitas fotos.')));
    let done = 0, pending = {};
    const flush = () => { const batch = pending; pending = {}; mutate(p, () => { for (const [id, hs] of Object.entries(batch)) if (p.items[id]) p.items[id].hash = hs; }); };
    let failed = null;
    const worker = async () => {
      while (todo.length && alive && !failed) {
        const id = todo.shift();
        try {
          const url = await getThumb(p, id, 's', 1);
          pending[id] = await dhashFromUrl(url);
        } catch (e) { if (e instanceof NeedsReconnect || e instanceof AuthError) { failed = e; break; } }
        done++;
        txt.textContent = `${fmtInt(done)} de ${fmtInt(done + todo.length)} fotos analisadas`;
        bar.firstChild.style.width = (done / (done + todo.length)) * 100 + '%';
        if (Object.keys(pending).length >= 25) flush();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    flush();
    if (failed) {
      root.replaceChildren(h('section', { class: 'card center' },
        h('h2', {}, 'Faltam miniaturas para comparar'),
        h('p', { class: 'muted' }, failed instanceof AuthError ? 'Entre de novo com o Google para continuar a análise.' : 'O acesso às fotos expirou. Selecione as fotos de novo — suas decisões ficam salvas.'),
        h('button', { class: 'btn primary big', onclick: failed instanceof AuthError ? ctx.signIn : ctx.reconnect }, failed instanceof AuthError ? 'Entrar' : 'Reconectar fotos')));
      return false;
    }
    return alive;
  }

  // ---------- 2. Agrupar ----------
  function buildGroups() {
    const items = kept().map((id) => p.items[id]);
    groups = groupSimilar(items, p.compare.sens).map((ids) => ({ ids, key: groupKey(ids) }));
    gi = groups.findIndex((g) => !p.compare.groups[g.key]?.done);
  }

  function sensPicker() {
    return h('div', { class: 'chips small' }, h('span', { class: 'muted' }, 'Agrupar:'),
      ...Object.entries(SENS).map(([k, v]) => h('button', {
        class: 'chip' + (p.compare.sens === k ? ' on' : ''),
        onclick: async () => {
          if (k === p.compare.sens) return;
          const started = Object.keys(p.compare.groups).length;
          if (started && !(await confirmDialog({ title: 'Mudar o agrupamento?', text: 'As comparações já feitas serão refeitas com os novos grupos. A pré-seleção não muda.', ok: 'Mudar' }))) return;
          mutate(p, () => {
            p.compare.sens = k; p.compare.sensT = Date.now(); p.compare.groups = {};
            for (const it of Object.values(p.items)) if (it.c) { it.c = undefined; it.ct = Date.now(); }
          });
          log.length = 0;
          buildGroups(); draw();
        },
      }, v.label)));
  }

  // ---------- 3. Comparar ----------
  function stateOf(g) { return p.compare.groups[g.key] || newTournament(g.ids); }

  function applyState(g, st) {
    mutate(p, () => {
      st.t = Date.now();
      p.compare.groups[g.key] = st;
      const now = Date.now();
      const out = new Set(st.out);
      for (const id of g.ids) {
        const it = p.items[id]; if (!it) continue;
        const c = out.has(id) ? 'out' : undefined;
        if (it.c !== c) { it.c = c; it.ct = now; }
      }
    });
  }

  function draw() {
    zoom?.destroy(); zoom = null;
    document.body.classList.remove('immersive');
    if (!groups.length) {
      root.replaceChildren(sensPicker(), h('section', { class: 'card center' },
        h('h2', {}, 'Nenhuma sequência parecida encontrada'),
        h('p', { class: 'muted' }, 'Tente o agrupamento “Mais amplo”, ou siga para revisar e exportar.'),
        h('a', { class: 'btn primary', href: `#/p/${p.id}/review` }, 'Revisar escolhas')));
      return;
    }
    const doneCount = groups.filter((g) => p.compare.groups[g.key]?.done).length;
    if (gi < 0) return drawDone(doneCount);

    const g = groups[gi];
    const st = stateOf(g);
    const [L, R] = pair(st);
    document.body.classList.add('immersive');

    const head = h('div', { class: 'cmp-head' },
      h('div', {}, h('b', {}, `Grupo ${gi + 1} de ${groups.length}`), h('span', { class: 'muted' }, ` · ${g.ids.length} fotos · faltam ${st.pool.length} comparações`)),
      h('div', { class: 'progress' }, h('span', { style: { width: (doneCount / groups.length) * 100 + '%' } })));

    const paneL = pane(L, 'Esquerda'), paneR = pane(R, 'Direita');
    const zoomReset = h('button', { class: 'btn ghost small', hidden: true, onclick: () => zoom.reset() }, 'Tirar zoom');
    const panes = h('div', { class: 'pair' }, paneL, paneR);
    const btn = (cls, ic, label, alt, aria, fn) => h('button', { class: 'cmp-btn ' + cls, 'aria-label': aria, onclick: fn }, icon(ic),
      h('span', { class: alt ? 'lbl-h' : '' }, label), alt && h('span', { class: 'lbl-v' }, alt));
    const controls = h('div', { class: 'cmp-actions' },
      btn('left', 'back', 'Esquerda', 'De cima', 'Ficar com a da esquerda (seta esquerda)', () => pick('left')),
      btn('both', 'both', 'As duas', null, 'Ficar com as duas (seta para cima)', () => pick('both')),
      btn('none', 'x', 'Nenhuma', null, 'Nenhuma das duas (seta para baixo)', () => pick('none')),
      btn('right', 'back', 'Direita', 'De baixo', 'Ficar com a da direita (seta direita)', () => pick('right')));
    controls.querySelector('.right .icon').classList.add('flip');
    const foot = h('div', { class: 'cmp-foot' },
      h('button', { class: 'btn ghost small', onclick: undo, disabled: !st.hist.length && !log.length }, icon('undo'), 'Desfazer'),
      zoomReset,
      h('button', { class: 'btn ghost small', onclick: skip }, 'Manter todas deste grupo'));
    const hint = h('p', { class: 'hint' }, matchMedia('(pointer: fine)').matches ? '← → escolher · ↑ as duas · ↓ nenhuma · roda do mouse = zoom nas duas' : 'Pince para dar zoom nas duas fotos ao mesmo tempo');
    root.replaceChildren(head, panes, controls, foot, hint);
    zoom = new SyncZoom([paneL, paneR], {
      onZoom: (s) => {
        zoomReset.hidden = s <= 1.01;
        if (s > 1.4) for (const [pn, id] of [[paneL, L], [paneR, R]]) upgrade(pn, id);
      },
    });
    // pré-carrega a próxima desafiante
    if (st.pool[1]) getThumb(p, st.pool[1], 'm', 5).catch(() => {});
  }

  function pane(id, label) {
    const it = p.items[id];
    const img = h('img', { alt: `${label}: ${it.filename}`, draggable: false, src: memThumb(id, 'm') || memThumb(id, 's') || null });
    const el = h('div', { class: 'zoom-pane' }, img, h('span', { class: 'pane-label' }, it.filename));
    getThumb(p, id, 'm', 20).then((u) => { if (!el.dataset.big) img.src = u; }).catch(() => el.classList.add('err'));
    return el;
  }
  function upgrade(pn, id) {
    if (pn.dataset.big) return; pn.dataset.big = '1';
    getThumb(p, id, 'l', 25).then((u) => { pn.querySelector('img').src = u; }).catch(() => {});
  }

  function pick(choice) {
    const g = groups[gi]; if (!g) return;
    const st = choose(stateOf(g), choice);
    applyState(g, st);
    log.push(g.key);
    if (st.done) {
      const w = winners(st).length;
      toast(w === 1 ? 'Grupo concluído: 1 foto escolhida.' : `Grupo concluído: ${w} fotos escolhidas.`, { ms: 1800 });
      gi = groups.findIndex((x) => !p.compare.groups[x.key]?.done);
    }
    draw();
  }

  function skip() {
    const g = groups[gi]; if (!g) return;
    const prev = stateOf(g);
    const st = {
      champ: null, pool: [], keep: [...g.ids], out: [], done: true,
      hist: [...(prev.hist || []), { champ: prev.champ, pool: [...prev.pool], keep: [...prev.keep], out: [...prev.out] }],
    };
    applyState(g, st);
    log.push(g.key);
    gi = groups.findIndex((x) => !p.compare.groups[x.key]?.done);
    draw();
  }

  function undo() {
    const key = log.pop() || groups[gi]?.key;
    const idx = groups.findIndex((g) => g.key === key);
    if (idx < 0) return;
    const g = groups[idx];
    const st = p.compare.groups[g.key];
    if (!st?.hist?.length) return;
    applyState(g, undoT(st));
    gi = idx;
    draw();
  }

  function drawDone(doneCount) {
    const sel = kept().filter((id) => p.items[id].c !== 'out').length;
    root.replaceChildren(sensPicker(), h('section', { class: 'card center done' },
      h('h2', {}, 'Comparação concluída'),
      h('p', {}, `${fmtInt(doneCount)} grupos comparados. Seleção final: ${fmtInt(sel)} fotos.`),
      h('div', { class: 'stack' },
        h('a', { class: 'btn primary big', href: `#/p/${p.id}/export` }, icon('upload'), 'Exportar para o Drive'),
        h('a', { class: 'btn', href: `#/p/${p.id}/review` }, icon('grid'), 'Revisar escolhas'),
        log.length ? h('button', { class: 'btn ghost', onclick: undo }, icon('undo'), 'Desfazer a última') : null,
        h('button', { class: 'btn ghost', onclick: async () => {
          if (!(await confirmDialog({ title: 'Refazer a comparação?', text: 'Todas as fotos mantidas na pré-seleção voltam para a disputa.', ok: 'Refazer' }))) return;
          mutate(p, () => { p.compare.groups = {}; for (const it of Object.values(p.items)) if (it.c) { it.c = undefined; it.ct = Date.now(); } });
          log.length = 0; buildGroups(); draw();
        } }, 'Refazer do começo'))));
  }

  function onKey(e) {
    if (gi < 0 || !groups.length || document.querySelector('.dialog-wrap, .viewer')) return;
    const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'both', ArrowDown: 'none' };
    if (map[e.key]) { e.preventDefault(); pick(map[e.key]); }
    else if (e.key === 'Backspace' || e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (e.key === '0') zoom?.reset();
  }
  document.addEventListener('keydown', onKey);

  (async () => {
    if (kept().length < 2) {
      root.replaceChildren(h('section', { class: 'card center' }, h('h2', {}, 'Mantenha algumas fotos primeiro'),
        h('a', { class: 'btn primary', href: `#/p/${p.id}/swipe` }, 'Ir para a pré-seleção')));
      return;
    }
    if (!(await analyze())) return;
    buildGroups();
    draw();
  })();

  return () => { alive = false; zoom?.destroy(); document.removeEventListener('keydown', onKey); document.body.classList.remove('immersive'); };
}
