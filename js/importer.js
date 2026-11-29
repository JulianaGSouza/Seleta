// Importar (ou reconectar) fotos pelo seletor do Google Fotos.
import { h, icon, toast, fmtInt } from './ui.js';
import { pick, toRecord, saveAccess } from './photos.js';
import { mutate } from './store.js';

export function openImporter(project, { reconnect = false, onDone } = {}) {
  const ctrl = new AbortController();
  const status = h('p', { class: 'muted' });
  const openAgain = h('a', { class: 'btn', target: '_blank', rel: 'noopener', hidden: true }, icon('link'), 'Abrir o Google Fotos');
  const startBtn = h('button', { class: 'btn primary big', onclick: start }, icon('photos'), reconnect ? 'Selecionar de novo' : 'Abrir o Google Fotos');
  const close = () => { ctrl.abort(); wrap.remove(); };
  const body = h('div', { class: 'dialog sheet importer' },
    h('h2', {}, reconnect ? 'Reconectar fotos' : 'Escolher fotos'),
    h('ol', { class: 'howto' },
      h('li', {}, 'O Google Fotos abre em outra aba ou no app.'),
      h('li', {}, reconnect ? 'Selecione as mesmas fotos (ou o mesmo álbum). Pode incluir fotos novas.' : 'Selecione as fotos — ou abra um álbum e toque em “Selecionar tudo”.'),
      h('li', {}, 'Toque em “Concluído” e volte para cá.')),
    status, startBtn, openAgain,
    h('button', { class: 'btn ghost', onclick: close }, 'Cancelar'));
  const wrap = h('div', { class: 'dialog-wrap' }, body);
  document.getElementById('overlay-root').append(wrap);

  async function start() {
    // a janela precisa ser aberta já no clique, senão o navegador bloqueia
    const win = window.open('', '_blank');
    if (win) win.document.write('<p style="font:18px system-ui;padding:2rem">Abrindo o Google Fotos…</p>');
    startBtn.hidden = true;
    status.textContent = 'Preparando…';
    try {
      const res = await pick({
        win, signal: ctrl.signal,
        onStatus: (s) => {
          if (s.phase === 'waiting') {
            status.textContent = 'Esperando você terminar a seleção no Google Fotos…';
            openAgain.href = s.uri; openAgain.hidden = false;
            if (!win || win.closed) status.textContent = 'Toque no botão abaixo para abrir o Google Fotos.';
          }
          if (s.phase === 'listing') { openAgain.hidden = true; status.textContent = `Recebendo a lista… ${fmtInt(s.count)} fotos`; }
        },
      });
      const r = applyPicked(project, res.items);
      saveAccess(project.id, res.sessionId, res.items);
      wrap.remove();
      const parts = [];
      if (r.added) parts.push(`${fmtInt(r.added)} novas`);
      if (r.reconnected) parts.push(`${fmtInt(r.reconnected)} reconectadas`);
      if (r.missing && reconnect) parts.push(`${fmtInt(r.missing)} não selecionadas desta vez`);
      toast(parts.join(' · ') || 'Nenhuma foto selecionada.', { ms: 5000 });
      onDone?.();
    } catch (e) {
      if (e.name === 'AbortError') return;
      try { win?.close(); } catch {}
      status.textContent = e.message;
      startBtn.hidden = false;
    }
  }
}

// Junta os itens escolhidos ao projeto. Reconhece pelo ID; se o ID mudou, tenta nome + data.
export function applyPicked(project, picked) {
  let added = 0, reconnected = 0;
  mutate(project, () => {
    const byNameTime = new Map();
    for (const it of Object.values(project.items)) byNameTime.set(`${it.filename}|${it.createTime}`, it.id);
    for (const m of picked) {
      const rec = toRecord(m);
      if (project.items[rec.id]) { Object.assign(project.items[rec.id], { ...rec, ...pickKeep(project.items[rec.id]) }); reconnected++; continue; }
      const oldId = byNameTime.get(`${rec.filename}|${rec.createTime}`);
      if (oldId && !picked.some((x) => x.id === oldId)) {
        const old = project.items[oldId];
        delete project.items[oldId];
        project.items[rec.id] = { ...old, ...rec };
        if (project.export?.uploaded?.[oldId]) { project.export.uploaded[rec.id] = project.export.uploaded[oldId]; delete project.export.uploaded[oldId]; }
        reconnected++;
        continue;
      }
      project.items[rec.id] = rec;
      added++;
    }
  });
  const pickedIds = new Set(picked.map((m) => m.id));
  const missing = Object.keys(project.items).filter((id) => !pickedIds.has(id)).length;
  return { added, reconnected, missing };
}
const pickKeep = (it) => ({ d: it.d, dt: it.dt, c: it.c, ct: it.ct, hash: it.hash });
