// Comparar fotos parecidas: vê o grupo inteiro de uma vez (grade) ou compara em pares (torneio).
// Uma foto pode estar em mais de um grupo. Se sair em um grupo, aparece como "saiu" nos outros;
// se ficar, continua disponível. Um par já resolvido com "as duas" não é perguntado de novo.
import { h, icon, fmtInt, toast, confirmDialog } from './ui.js';
import { orderedIds, mutate, isKept } from './store.js';
import { getThumb, memThumb } from './thumbs.js';
import { NeedsReconnect } from './photos.js';
import { AuthError } from './auth.js';
import { SENS, dhashFromUrl, groupSimilar, groupKey, newTournament, pair, pairKey, choose, undo as undoT, winners } from './similar.js';
import { loadEmbeddings, saveEmbeddings, startEmbedder } from './embed.js';
import { openViewer } from './viewer.js';
import { SyncZoom } from './zoom.js';

const VIEW_KEY = 'seleta:cmpView';

export function renderCompare(root, ctx) {
  const p = ctx.project;
  p.compare ||= { sens: 'normal', groups: {} };
  let alive = true;
  let groups = [];
  let gi = 0;
  let zoom = null;
  let view = localStorage.getItem(VIEW_KEY) === 'pairs' ? 'pairs' : 'grid';
  let aiNote = null; // aviso quando a IA não carregou
  const embs = new Map(); // id -> Int8Array (só neste aparelho)
  const log = []; // chaves de grupos, na ordem das escolhas (para desfazer entre grupos)

  const kept = () => orderedIds(p).filter((id) => isKept(p.items[id]));

  // ---------- 1. Analisar ----------
  async function analyze() {
    const ids = kept();
    for (const [id, e] of await loadEmbeddings(ids)) embs.set(id, e);
    const needEmb = ids.filter((id) => !embs.has(id));
    const needHash = new Set(ids.filter((id) => !p.items[id].hash));
    if (!needEmb.length && !needHash.size) return true;

    const title = h('h2', {}, 'Procurando fotos parecidas…');
    const txt = h('p', { class: 'muted' });
    const bar = h('div', { class: 'progress' }, h('span'));
    const note = h('p', { class: 'note' }, 'Usamos só as miniaturas, e tudo fica neste aparelho. Com muitas fotos pode levar alguns minutos. Deixe a tela aberta.');
    root.replaceChildren(h('section', { class: 'card center' }, title, txt, bar, note));
    const setBar = (f) => { bar.firstChild.style.width = Math.max(0, Math.min(1, f)) * 100 + '%'; };

    // a) carrega a IA (download só na primeira vez)
    let emb = null;
    aiNote = null;
    if (needEmb.length) {
      txt.textContent = 'Preparando a análise inteligente…';
      try {
        emb = await startEmbedder({
          onDownload: (l, t) => {
            title.textContent = 'Baixando a análise inteligente…';
            txt.textContent = `Só na primeira vez: ${Math.round(l / 1048576)} de ${Math.round(t / 1048576)} MB`;
            setBar(l / t);
          },
        });
      } catch (e) {
        console.warn('IA indisponível', e);
        aiNote = 'Não consegui carregar a análise inteligente (sem internet ou aparelho sem suporte). Usei o modo simples, que é menos preciso.';
      }
      if (!alive) { emb?.close(); return false; }
    }

    // b) analisa as fotos
    title.textContent = 'Procurando fotos parecidas…';
    const todo = ids.filter((id) => (emb && !embs.has(id)) || needHash.has(id));
    const total = todo.length;
    let done = 0, pendingHash = {}, pendingEmb = new Map(), failed = null, embErrors = 0;
    const flush = () => {
      const batch = pendingHash; pendingHash = {};
      if (Object.keys(batch).length) mutate(p, () => { for (const [id, hs] of Object.entries(batch)) if (p.items[id]) p.items[id].hash = hs; });
      const eb = pendingEmb; pendingEmb = new Map(); saveEmbeddings(eb);
    };
    const worker = async () => {
      while (todo.length && alive && !failed) {
        const id = todo.shift();
        try {
          const url = await getThumb(p, id, 's', 1);
          if (needHash.has(id)) pendingHash[id] = await dhashFromUrl(url);
          if (emb && !embs.has(id)) {
            try {
              const blob = await (await fetch(url)).blob();
              const v = await emb.embed(id, blob);
              embs.set(id, v); pendingEmb.set(id, v);
            } catch { embErrors++; }
          }
        } catch (e) { if (e instanceof NeedsReconnect || e instanceof AuthError) { failed = e; break; } }
        done++;
        txt.textContent = `${fmtInt(done)} de ${fmtInt(total)} fotos analisadas`;
        setBar(done / total);
        if (Object.keys(pendingHash).length + pendingEmb.size >= 25) flush();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    flush();
    emb?.close();
    if (emb && embErrors && embErrors >= total / 2) aiNote = 'A análise inteligente falhou em muitas fotos. Usei o modo simples nelas, que é menos preciso.';
    if (failed) {
      root.replaceChildren(h('section', { class: 'card center' },
        h('h2', {}, 'Faltam miniaturas para comparar'),
        h('p', { class: 'muted' }, failed instanceof AuthError ? 'Entre de novo com o Google para continuar a análise.' : 'O acesso às fotos expirou. Selecione as fotos de novo. Suas decisões ficam salvas.'),
        h('button', { class: 'btn primary big', onclick: failed instanceof AuthError ? ctx.signIn : ctx.reconnect }, failed instanceof AuthError ? 'Entrar' : 'Reconectar fotos')));
      return false;
    }
    return alive;
  }

  // ---------- 2. Agrupar ----------
  function buildGroups() {
    const items = kept().map((id) => ({ ...p.items[id], emb: embs.get(id) }));
    groups = groupSimilar(items, p.compare.sens).map((ids) => ({ ids, key: groupKey(ids) }));
    gi = nextTodo(0);
  }

  // ---------- Estado entre grupos ----------
  const stOf = (g) => p.compare.groups[g.key];
  // saiu em OUTRO grupo (ou numa comparação antiga), e não neste
  const outOther = (id, g) => p.items[id]?.c === 'out' && !(stOf(g)?.out || []).includes(id);
  const aliveIds = (g) => g.ids.filter((id) => !outOther(id, g));
  function bothPairs() {
    const s = new Set();
    for (const st of Object.values(p.compare.groups)) for (const k of st.both || []) s.add(k);
    return s;
  }
  function needsWork(g) {
    const st = stOf(g);
    if (st?.done) return false;
    const out = new Set(st?.out || []);
    return aliveIds(g).filter((id) => !out.has(id)).length >= 2;
  }
  function nextTodo(from) {
    for (let k = 0; k < groups.length; k++) { const i = (from + k) % groups.length; if (needsWork(groups[i])) return i; }
    return -1;
  }
  function isDoneG(g) { return !needsWork(g); }

  function applyState(g, st) {
    mutate(p, () => {
      const prevOut = new Set(stOf(g)?.out || []);
      st.t = Date.now();
      p.compare.groups[g.key] = st;
      const now = Date.now();
      const out = new Set(st.out);
      // outras comparações (atuais) que eliminaram a foto continuam valendo
      const elsewhere = new Set();
      for (const [k, s] of Object.entries(p.compare.groups)) if (k !== g.key) for (const id of s.out || []) elsewhere.add(id);
      for (const id of g.ids) {
        const it = p.items[id]; if (!it) continue;
        let c = it.c;
        if (out.has(id)) c = 'out';
        else if (prevOut.has(id)) c = elsewhere.has(id) ? 'out' : undefined; // desfeito aqui
        if (it.c !== c) { it.c = c; it.ct = now; }
      }
    });
  }

  // estado no formato de grade: quem não saiu, fica
  function gridState(g) {
    const st = stOf(g);
    const out = (st?.out || []).filter((id) => g.ids.includes(id));
    const keep = aliveIds(g).filter((id) => !out.includes(id));
    return { grid: true, champ: null, pool: [], keep, out, both: [...(st?.both || [])], hist: [...(st?.hist || [])], done: !!st?.done };
  }
  const snap = (st) => ({ grid: st.grid, champ: st.champ, pool: [...(st.pool || [])], keep: [...st.keep], out: [...st.out], both: [...(st.both || [])], done: st.done });

  // estado em pares, pulando fotos que saíram em outro grupo e pares já resolvidos com "as duas"
  function pairState(g) {
    let st = stOf(g);
    if (!st || st.grid) {
      const out = st?.out || [];
      const cands = aliveIds(g).filter((id) => !out.includes(id));
      st = { ...newTournament(cands), out: [...out], both: [...(st?.both || [])], hist: st ? [...(st.hist || []), snap(st)].slice(-30) : [] };
      if (cands.length < 2) st.keep = cands, st.champ = null, st.pool = [], st.done = true;
    }
    const both = bothPairs();
    let changed = false;
    for (let guard = 0; guard < 500 && !st.done; guard++) {
      if (st.champ && outOther(st.champ, g)) { st = { ...st, champ: st.pool[0] || null, pool: st.pool.slice(1) }; changed = true; }
      else if (st.pool[0] && outOther(st.pool[0], g)) { st = { ...st, pool: st.pool.slice(1) }; changed = true; }
      else if (!st.champ || !st.pool.length) { st = { ...st, done: true }; changed = true; }
      else if (both.has(pairKey(st.champ, st.pool[0]))) { st = choose(st, 'both'); changed = true; }
      else break;
    }
    return { st, changed };
  }

  // ---------- Visual ----------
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
  function aiBanner() {
    return aiNote ? h('div', { class: 'banner soft' }, h('p', {}, aiNote),
      h('button', { class: 'btn small', onclick: async () => { if (await analyze()) { buildGroups(); draw(); } } }, 'Tentar de novo')) : null;
  }
  function setView(v) { view = v; localStorage.setItem(VIEW_KEY, v); draw(); }

  function head(g, extra) {
    const doneCount = groups.filter(isDoneG).length;
    return h('div', { class: 'cmp-head' },
      h('div', { class: 'cmp-title' },
        h('button', { class: 'icon-btn small', 'aria-label': 'Grupo anterior', disabled: gi <= 0, onclick: () => { gi--; draw(); } }, icon('back')),
        h('div', {}, h('b', {}, `Grupo ${gi + 1} de ${groups.length}`), h('span', { class: 'muted' }, ` · ${g.ids.length} fotos${extra ? ' · ' + extra : ''}`)),
        h('button', { class: 'icon-btn small', 'aria-label': 'Próximo grupo', disabled: gi >= groups.length - 1, onclick: () => { gi++; draw(); } }, icon('back', 'flip'))),
      h('div', { class: 'progress' }, h('span', { style: { width: (doneCount / groups.length) * 100 + '%' } })));
  }

  function draw() {
    zoom?.destroy(); zoom = null;
    document.body.classList.remove('immersive');
    if (!groups.length) {
      root.replaceChildren(aiBanner() || '', sensPicker(), h('section', { class: 'card center' },
        h('h2', {}, 'Nenhuma sequência parecida encontrada'),
        h('p', { class: 'muted' }, 'Tente o agrupamento “Mais amplo”, ou siga para revisar e exportar.'),
        h('a', { class: 'btn primary', href: `#/p/${p.id}/review` }, 'Revisar escolhas')));
      return;
    }
    if (gi < 0) return drawDone();
    const g = groups[gi];
    if (view === 'pairs' && needsWork(g)) {
      const { st, changed } = pairState(g);
      if (changed || !stOf(g)) applyState(g, st);
      if (st.done) { afterGroupDone(st); return; }
      return drawPairs(g, st);
    }
    drawGrid(g);
  }

  // ---------- Grade: o grupo inteiro ----------
  function drawGrid(g) {
    const st = gridState(g);
    const out = new Set(st.out);
    const keepN = g.ids.filter((id) => !out.has(id) && !outOther(id, g)).length;
    // fotos que saíram em outro grupo aparecem por último, sem mudar a ordem das demais
    const order = [...g.ids.filter((id) => !outOther(id, g)), ...g.ids.filter((id) => outOther(id, g))];
    const tiles = order.map((id, i) => {
      const it = p.items[id];
      const other = outOther(id, g);
      const isOut = out.has(id);
      const img = h('img', { alt: it.filename, draggable: false, src: memThumb(id, 's') || memThumb(id, 'm') || null });
      if (!img.src) getThumb(p, id, 's', 15).then((u) => (img.src = u)).catch(() => tile.classList.add('err'));
      const tile = h('div', { class: 'gtile' + (isOut || other ? ' out' : ' keep') },
        h('button', { class: 'gtile-img', 'aria-label': `Ver ${it.filename} em tamanho grande`, onclick: () => enlarge(g, order, i) }, img),
        other
          ? h('span', { class: 'gtile-tag' }, 'Saiu em outro grupo')
          : h('button', { class: 'gtile-btn ' + (isOut ? 'no' : 'yes'), 'aria-pressed': String(!isOut), onclick: () => toggle(g, id) },
              icon(isOut ? 'x' : 'check'), isOut ? 'Sai' : 'Fica'));
      return tile;
    });
    const n = g.ids.length;
    const grid = h('div', { class: 'ggrid' + (n <= 2 ? ' n2' : n <= 4 ? ' n4' : '') }, tiles);
    const foot = h('div', { class: 'cmp-foot grid-foot' },
      h('button', { class: 'btn ghost small', onclick: undo, disabled: !st.hist.length && !log.length }, icon('undo'), 'Desfazer'),
      h('button', { class: 'btn ghost small', onclick: () => setView('pairs'), disabled: !needsWork(g) }, icon('compare'), 'Comparar em pares'),
      h('button', { class: 'btn primary done-btn', onclick: () => finishGrid(g) }, icon('check'), st.done ? 'Próximo grupo' : 'Pronto'));
    root.replaceChildren(aiBanner() || '', head(g, keepN === 1 ? "1 fica" : `${keepN} ficam`),
      h('p', { class: 'hint' }, 'Toque na foto para ver grande. Toque em Fica / Sai para escolher.'),
      grid, foot);
  }

  function toggle(g, id) {
    const st = gridState(g);
    const s0 = snap(st);
    const out = new Set(st.out);
    if (out.has(id)) out.delete(id); else out.add(id);
    const next = { ...st, out: [...out], keep: aliveIds(g).filter((x) => !out.has(x)), hist: [...st.hist, s0].slice(-30) };
    applyState(g, next);
    log.push(g.key);
    drawGrid(g);
  }

  function enlarge(g, order, i) {
    openViewer(p, order, i, {
      actions: [
        { label: 'Fica', icon: 'check', cls: 'yes', active: (it) => !(stOf(g)?.out || []).includes(it.id) && !outOther(it.id, g), run: (id) => { if (!outOther(id, g) && (stOf(g)?.out || []).includes(id)) toggle(g, id); } },
        { label: 'Sai', icon: 'x', cls: 'no', active: (it) => (stOf(g)?.out || []).includes(it.id), run: (id) => { if (!outOther(id, g) && !(stOf(g)?.out || []).includes(id)) toggle(g, id); } },
      ],
      onClose: () => draw(),
    });
  }

  async function finishGrid(g) {
    const st = gridState(g);
    if (!st.done) {
      const left = st.keep.length;
      if (!left && !(await confirmDialog({ title: 'Nenhuma foto fica?', text: 'Todas as fotos deste grupo vão sair da seleção.', ok: 'Sim, tirar todas' }))) return;
      applyState(g, { ...st, done: true, hist: [...st.hist, snap(st)].slice(-30) });
      log.push(g.key);
      toast(left === 1 ? 'Grupo concluído: 1 foto fica.' : `Grupo concluído: ${left} fotos ficam.`, { ms: 1600 });
      gi = nextTodo(gi + 1);
    } else {
      // revendo grupos já feitos: segue para o próximo na ordem
      gi = gi + 1 < groups.length ? gi + 1 : nextTodo(0);
    }
    draw();
  }

  // ---------- Pares ----------
  function drawPairs(g, st) {
    const [L, R] = pair(st);
    document.body.classList.add('immersive');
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
      h('button', { class: 'btn ghost small', onclick: () => setView('grid') }, icon('grid'), 'Ver o grupo todo'),
      h('button', { class: 'btn ghost small', onclick: skip }, 'Manter todas deste grupo'));
    const hint = h('p', { class: 'hint' }, matchMedia('(pointer: fine)').matches ? '← → escolher · ↑ as duas · ↓ nenhuma · roda do mouse = zoom nas duas' : 'Pince para dar zoom nas duas fotos ao mesmo tempo');
    root.replaceChildren(head(g, `faltam ${st.pool.length} comparações`), panes, controls, foot, hint);
    zoom = new SyncZoom([paneL, paneR], {
      onZoom: (s) => {
        zoomReset.hidden = s <= 1.01;
        if (s > 1.4) for (const [pn, id] of [[paneL, L], [paneR, R]]) upgrade(pn, id);
      },
    });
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

  function afterGroupDone(st) {
    const w = winners(st).length;
    toast(w === 1 ? 'Grupo concluído: 1 foto escolhida.' : `Grupo concluído: ${w} fotos escolhidas.`, { ms: 1800 });
    gi = nextTodo(gi + 1);
    draw();
  }

  function pick(choice) {
    const g = groups[gi]; if (!g) return;
    const { st: cur } = pairState(g);
    if (cur.done || !pair(cur)) return draw();
    const st = choose(cur, choice);
    applyState(g, st);
    log.push(g.key);
    if (st.done) return afterGroupDone(st);
    draw();
  }

  function skip() {
    const g = groups[gi]; if (!g) return;
    const prev = stOf(g) || newTournament([]);
    const keepIds = aliveIds(g);
    const st = { champ: null, pool: [], keep: keepIds, out: [], both: [...(prev.both || [])], done: true, hist: [...(prev.hist || []), snap(prev)].slice(-30) };
    applyState(g, st);
    log.push(g.key);
    gi = nextTodo(gi + 1);
    draw();
  }

  function undo() {
    const key = log.pop() || groups[gi]?.key;
    const idx = groups.findIndex((g) => g.key === key);
    if (idx < 0) return;
    const g = groups[idx];
    const st = stOf(g);
    if (!st?.hist?.length) return;
    applyState(g, undoT(st));
    gi = idx;
    draw();
  }

  function drawDone() {
    const sel = kept().filter((id) => p.items[id].c !== 'out').length;
    root.replaceChildren(aiBanner() || '', sensPicker(), h('section', { class: 'card center done' },
      h('h2', {}, 'Comparação concluída'),
      h('p', {}, `${fmtInt(groups.length)} grupos vistos. Seleção final: ${fmtInt(sel)} fotos.`),
      h('div', { class: 'stack' },
        h('a', { class: 'btn primary big', href: `#/p/${p.id}/export` }, icon('upload'), 'Exportar para o Drive'),
        h('button', { class: 'btn', onclick: () => { gi = 0; view = 'grid'; draw(); } }, icon('grid'), 'Ver os grupos de novo'),
        h('a', { class: 'btn', href: `#/p/${p.id}/review` }, icon('grid'), 'Revisar escolhas'),
        log.length ? h('button', { class: 'btn ghost', onclick: undo }, icon('undo'), 'Desfazer a última') : null,
        h('button', { class: 'btn ghost', onclick: async () => {
          if (!(await confirmDialog({ title: 'Refazer a comparação?', text: 'Todas as fotos da seleção voltam para a disputa e os grupos são montados de novo.', ok: 'Refazer' }))) return;
          mutate(p, () => { p.compare.groups = {}; for (const it of Object.values(p.items)) if (it.c) { it.c = undefined; it.ct = Date.now(); } });
          log.length = 0; buildGroups(); draw();
        } }, 'Refazer do começo'))));
  }

  function onKey(e) {
    if (gi < 0 || !groups.length || document.querySelector('.dialog-wrap, .viewer')) return;
    if (view === 'pairs' && document.body.classList.contains('immersive')) {
      const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'both', ArrowDown: 'none' };
      if (map[e.key]) { e.preventDefault(); pick(map[e.key]); return; }
      if (e.key === '0') { zoom?.reset(); return; }
    }
    if (e.key === 'Backspace' || e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  }
  document.addEventListener('keydown', onKey);

  (async () => {
    if (kept().length < 2) {
      root.replaceChildren(h('section', { class: 'card center' }, h('h2', {}, 'Faltam fotos'),
        h('p', { class: 'muted' }, 'São precisas pelo menos 2 fotos na seleção para comparar.'),
        h('a', { class: 'btn primary', href: `#/p/${p.id}` }, 'Voltar ao projeto')));
      return;
    }
    if (!(await analyze())) return;
    buildGroups();
    draw();
  })();

  return () => { alive = false; zoom?.destroy(); document.removeEventListener('keydown', onKey); document.body.classList.remove('immersive'); };
}
