// Importar (ou reconectar) fotos pelo seletor do Google Fotos.
import { h, icon, toast, fmtInt } from './ui.js';
import { toRecord, saveAccess, newPickerSession, getSession, deleteSession, listPicked, pickerLink, isMobile, savePending, readPending, clearPending } from './photos.js';
import { AuthError, signIn, isSignedIn } from './auth.js';
import { mutate } from './store.js';

// Fluxo robusto para celular:
// 1) a sessão do seletor é criada ANTES do toque; 2) o botão "Abrir Google Fotos" é um link de verdade
// (<a href target=_blank>), que o navegador abre direto no toque, sem bloqueio de pop-up;
// 3) a consulta continua enquanto a pessoa está fora e é retomada na hora ao voltar ao app;
// 4) se a sessão vencer, outra é criada; 5) se o app for recarregado, a sessão pendente é retomada.
let openNow = null; // só um seletor por vez
export function openImporter(project, { reconnect = false, onDone, resume = false } = {}) {
  if (openNow) return openNow;
  const pid = project.id;
  let closed = false, session = null, wake = null, tappedAt = 0, fallbackTimer = 0;
  const mobile = isMobile();

  const status = h('p', { class: 'muted', role: 'status' });
  const openBtn = h('a', { class: 'btn primary big', target: '_blank', rel: 'noopener', hidden: true, onclick: onTapOpen }, icon('photos'), 'Abrir Google Fotos');
  const prepBtn = h('button', { class: 'btn primary big', disabled: true }, 'Preparando…');
  let retryAction = () => prepare(true);
  const retryBtn = h('button', { class: 'btn primary big', hidden: true, onclick: () => retryAction() }, 'Tentar de novo');
  const loginBtn = h('button', { class: 'btn primary big', hidden: true, onclick: login }, 'Entrar com o Google');
  const checkBtn = h('button', { class: 'btn', hidden: true, onclick: () => wake?.() }, 'Já terminei, verificar agora');
  const altLink = h('a', { target: '_blank', rel: 'noopener' }, 'abrir no navegador');
  const copyBtn = h('button', { class: 'btn ghost small', onclick: copyLink }, icon('link'), 'Copiar o link');
  const fallback = h('div', { class: 'note fallback', hidden: true },
    h('p', {}, 'Não abriu? Toque de novo em “Abrir Google Fotos”, ou ', altLink, '. Se ainda assim não abrir, copie o link e cole no Chrome.'),
    copyBtn);
  const body = h('div', { class: 'dialog sheet importer' },
    h('h2', {}, reconnect ? 'Reconectar fotos' : 'Escolher fotos'),
    h('ol', { class: 'howto' },
      h('li', {}, 'Toque em “Abrir Google Fotos”. Ele abre no app ou em outra aba.'),
      h('li', {}, reconnect ? 'Selecione as mesmas fotos (ou o mesmo álbum). Pode incluir fotos novas.' : 'Selecione as fotos, ou abra um álbum e toque em “Selecionar tudo”.'),
      h('li', {}, 'Toque em “Concluído” e volte para o Seleta. Ele percebe sozinho.')),
    status, prepBtn, openBtn, loginBtn, retryBtn, checkBtn, fallback,
    h('button', { class: 'btn ghost', onclick: () => close(true) }, 'Cancelar'));
  const wrap = h('div', { class: 'dialog-wrap' }, body);
  document.getElementById('overlay-root').append(wrap);

  const show = (...els) => { for (const el of [prepBtn, openBtn, loginBtn, retryBtn, checkBtn]) el.hidden = !els.includes(el); };
  const onVisible = () => { if (document.visibilityState === 'visible') wake?.(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('online', onVisible);

  function close(cancel) {
    if (closed) return;
    closed = true; openNow = null;
    clearTimeout(fallbackTimer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
    window.removeEventListener('pageshow', onVisible);
    window.removeEventListener('online', onVisible);
    wake?.();
    if (cancel) { clearPending(pid); if (session) deleteSession(session.id); }
    wrap.remove();
  }

  function setLinks() {
    openBtn.href = pickerLink(session.pickerUri, mobile);
    altLink.href = pickerLink(session.pickerUri, !mobile);
  }

  function onTapOpen() {
    // o link abre sozinho (gesto do usuário); aqui só acompanhamos
    tappedAt = Date.now();
    status.textContent = 'Esperando você terminar a seleção no Google Fotos…';
    checkBtn.hidden = false;
    clearTimeout(fallbackTimer);
    // se depois de alguns segundos o app continua visível, talvez nada tenha aberto
    fallbackTimer = setTimeout(() => { if (!closed && document.visibilityState === 'visible') fallback.hidden = false; }, 6000);
  }

  async function copyLink() {
    try { await navigator.clipboard.writeText(openBtn.href); toast('Link copiado. Cole no Chrome.'); }
    catch { prompt('Copie este link e cole no Chrome:', openBtn.href); }
  }

  async function login() {
    try { await signIn(); prepare(false); } catch { status.textContent = 'Não deu para entrar. Tente de novo.'; }
  }

  // cria (ou retoma) a sessão e mostra o link
  async function prepare(forceNew) {
    show(prepBtn); fallback.hidden = true;
    status.textContent = 'Preparando o Google Fotos…';
    try {
      const pend = !forceNew && readPending(pid);
      if (pend) session = pend;
      else {
        session = await newPickerSession();
        savePending(pid, { ...session, reconnect });
      }
      if (closed) return;
      setLinks();
      show(openBtn);
      if (pend && resume) { status.textContent = 'Continuando a seleção que você começou…'; checkBtn.hidden = false; }
      else status.textContent = '';
      poll();
    } catch (e) { fail(e); }
  }

  function fail(e) {
    if (closed) return;
    retryAction = () => prepare(true);
    if (e instanceof AuthError) {
      status.textContent = 'Sua sessão com o Google terminou. Entre de novo para continuar. Sua seleção não se perde.';
      show(loginBtn);
    } else {
      status.textContent = navigator.onLine ? 'Não deu para falar com o Google Fotos agora.' : 'Sem internet no momento.';
      show(retryBtn);
    }
  }

  let polling = false;
  async function poll() {
    if (polling) return; polling = true;
    const mine = session;
    let errors = 0;
    try {
      while (!closed && session === mine) {
        // espera o intervalo, mas acorda na hora se o app voltar a ficar visível
        await new Promise((r) => { const t = setTimeout(r, mine.interval); wake = () => { clearTimeout(t); r(); }; });
        if (closed || session !== mine) return;
        if (Date.now() > mine.expires) { await renew('O tempo da seleção acabou. Preparei um novo link: toque em “Abrir Google Fotos” de novo.'); return; }
        let s;
        try { s = await getSession(mine.id); errors = 0; }
        catch (e) {
          if (e instanceof AuthError) { fail(e); return; }
          if (e.status === 404 || e.status === 400 || e.status === 403 || e.status === 412) { await renew('A seleção anterior venceu. Preparei um novo link: toque em “Abrir Google Fotos” de novo.'); return; }
          // sem rede / navegador estava suspenso: tenta de novo sem assustar
          if (++errors >= 5 && document.visibilityState === 'visible') status.textContent = 'Sem conexão com o Google. Vou continuar tentando…';
          continue;
        }
        if (s?.mediaItemsSet) { await finish(mine); return; }
      }
    } finally { polling = false; }
  }

  async function renew(msg) {
    clearPending(pid);
    try { deleteSession(session.id); } catch {}
    tappedAt = 0;
    await prepare(true);
    if (!closed) status.textContent = msg;
  }

  async function finish(sess) {
    show(); fallback.hidden = true;
    status.textContent = 'Recebendo a lista de fotos…';
    try {
      const items = await listPicked(sess.id, (n) => { status.textContent = `Recebendo a lista… ${fmtInt(n)} fotos`; });
      const r = applyPicked(project, items);
      saveAccess(pid, sess.id, items);
      clearPending(pid);
      close(false);
      const parts = [];
      if (r.added) parts.push(`${fmtInt(r.added)} novas`);
      if (r.reconnected) parts.push(`${fmtInt(r.reconnected)} reconectadas`);
      if (r.missing && reconnect) parts.push(`${fmtInt(r.missing)} não selecionadas desta vez`);
      toast(parts.join(' · ') || 'Nenhuma foto selecionada.', { ms: 5000 });
      onDone?.();
    } catch (e) {
      fail(e);
      if (!(e instanceof AuthError)) retryAction = () => finish(sess);
    }
  }

  openNow = { close };
  if (!isSignedIn()) fail(new AuthError()); else prepare(false);
  return openNow;
}

// Ao abrir o projeto: se havia uma seleção em andamento (o app foi recarregado), retoma.
export function resumePendingImport(project, onDone) {
  const pend = readPending(project.id);
  if (!pend || project.demo) return false;
  openImporter(project, { reconnect: !!pend.reconnect, onDone, resume: true });
  return true;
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
