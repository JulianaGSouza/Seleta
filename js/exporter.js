// Exportar a seleção final para uma pasta do Google Drive, em qualidade original.
// Um arquivo por vez, envio retomável, sem duplicar o que já foi enviado.
import { h, icon, fmtInt, fmtBytes, toast, promptDialog } from './ui.js';
import { orderedIds, isFinal, mutate, syncNow } from './store.js';
import { getBaseUrl, fetchMedia, NeedsReconnect } from './photos.js';
import { AuthError } from './auth.js';
import { CONFIG } from './config.js';
import { createFolder, getFolder, listExported, photoKey, startResumable, queryResumable, uploadChunks, pickExistingFolder } from './drive.js';

const upKey = (pid, id) => `seleta:up:${pid}:${id}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function renderExport(root, ctx) {
  const p = ctx.project;
  p.export ||= { uploaded: {} };
  let running = false, ctrl = null, alive = true;
  let progress = { done: 0, total: 0, file: '', bytes: 0, size: 0, phase: '' };

  const finalIds = () => orderedIds(p).filter((id) => isFinal(p.items[id]));
  const isUp = (id) => p.export.uploaded?.[id]?.d === p.export.folderId;

  const ui = {
    folder: h('div', { class: 'folder' }),
    counts: h('p', { class: 'big-num' }),
    bar: h('div', { class: 'progress tall' }, h('span')),
    fileBar: h('div', { class: 'progress thin' }, h('span')),
    status: h('p', { class: 'muted', 'aria-live': 'polite' }),
    action: h('div', { class: 'stack' }),
  };

  root.append(
    h('section', { class: 'card' }, h('h2', {}, 'Destino no Google Drive'), ui.folder),
    h('section', { class: 'card' }, ui.counts, ui.bar, ui.fileBar, ui.status, ui.action),
    h('details', { class: 'card notes' },
      h('summary', {}, 'Bom saber antes de exportar'),
      h('ul', {},
        h('li', {}, 'As fotos são baixadas em qualidade original (sem recompressão) e mantêm o nome e a data.'),
        h('li', {}, 'O Google remove a localização (GPS) dos arquivos baixados pela API.'),
        h('li', {}, 'Live Photos/fotos com movimento vêm só como foto. Arquivos RAW e vídeos podem não vir idênticos ao original (vídeos vêm em versão de alta qualidade).'),
        h('li', {}, 'O envio passa pelo seu aparelho: no celular, prefira Wi-Fi e deixe esta tela aberta. Pode pausar e continuar depois; nada é enviado duas vezes.'))));

  async function drawFolder() {
    const e = p.export;
    const opts = [];
    if (e.folderId) {
      ui.folder.replaceChildren(
        h('p', {}, icon('upload'), ' ', h('strong', {}, e.folderName || 'Pasta escolhida'),
          e.folderLink ? h('a', { class: 'link', href: e.folderLink, target: '_blank', rel: 'noopener' }, ' abrir', icon('link')) : null),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost small', disabled: running, onclick: newFolder }, 'Criar outra pasta'),
          CONFIG.GOOGLE_API_KEY && !p.demo ? h('button', { class: 'btn ghost small', disabled: running, onclick: existingFolder }, 'Escolher pasta existente') : null));
    } else {
      opts.push(h('button', { class: 'btn primary', onclick: newFolder }, icon('plus'), 'Criar pasta nova'));
      if (CONFIG.GOOGLE_API_KEY && !p.demo) opts.push(h('button', { class: 'btn', onclick: existingFolder }, 'Escolher pasta existente'));
      ui.folder.replaceChildren(h('p', { class: 'muted' }, 'Escolha onde salvar as fotos.'), h('div', { class: 'row' }, ...opts));
    }
  }

  async function setFolder(f) {
    mutate(p, () => { p.export.folderId = f.id; p.export.folderName = f.name; p.export.folderLink = p.demo ? null : (f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`); p.export.t = Date.now(); });
    drawFolder(); draw();
  }
  async function newFolder() {
    const name = await promptDialog({ title: 'Nova pasta no Drive', label: 'Nome da pasta', value: p.name, ok: 'Criar' });
    if (!name) return;
    try {
      if (p.demo) return setFolder({ id: 'demo-' + Date.now(), name });
      setFolder(await createFolder(name));
      toast('Pasta criada.');
    } catch (e) { toast(e.message, { ms: 6000 }); }
  }
  async function existingFolder() {
    try { const f = await pickExistingFolder(CONFIG.GOOGLE_API_KEY); if (f) setFolder({ ...f, webViewLink: null }); }
    catch (e) { toast('Não foi possível abrir o seletor de pastas.', { ms: 5000 }); }
  }

  function draw() {
    const ids = finalIds();
    const done = ids.filter(isUp).length;
    const total = ids.length;
    ui.counts.replaceChildren(h('b', {}, fmtInt(done)), ` de ${fmtInt(total)} fotos enviadas`);
    ui.bar.firstChild.style.width = (total ? (done / total) * 100 : 0) + '%';
    ui.fileBar.hidden = !running;
    ui.fileBar.firstChild.style.width = (progress.size ? (progress.bytes / progress.size) * 100 : 0) + '%';
    if (running) ui.status.textContent = `${progress.phase} ${progress.file}${progress.size ? ` · ${fmtBytes(progress.bytes)} de ${fmtBytes(progress.size)}` : ''}`;
    const a = [];
    if (!p.export.folderId) a.push(h('button', { class: 'btn primary big', disabled: true }, 'Escolha a pasta acima'));
    else if (running) a.push(h('button', { class: 'btn big', onclick: pause }, icon('pause'), 'Pausar'));
    else if (done < total) a.push(h('button', { class: 'btn primary big', onclick: run }, icon('upload'), done ? `Continuar (faltam ${fmtInt(total - done)})` : `Exportar ${fmtInt(total)} fotos`));
    else if (total) {
      a.push(h('p', { class: 'ok' }, icon('check'), ' Tudo exportado.'));
      if (p.export.folderLink) a.push(h('a', { class: 'btn primary big', href: p.export.folderLink, target: '_blank', rel: 'noopener' }, icon('link'), 'Abrir a pasta no Drive'));
    }
    ui.action.replaceChildren(...a);
  }

  function pause() { ctrl?.abort(); }

  async function run() {
    if (running) return;
    running = true; ctrl = new AbortController();
    const signal = ctrl.signal;
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch {}
    draw(); drawFolder();
    try {
      if (p.demo) await runDemo(signal);
      else await runReal(signal);
      if (!signal.aborted) { ui.status.textContent = ''; toast('Exportação concluída.'); }
    } catch (e) {
      if (e.name === 'AbortError') ui.status.textContent = 'Pausado. Toque em Continuar quando quiser.';
      else if (e instanceof NeedsReconnect) {
        ui.status.replaceChildren('O acesso às fotos expirou. ', h('button', { class: 'btn small', onclick: ctx.reconnect }, 'Reconectar fotos'), ' e depois continue — nada se perde.');
      } else if (e instanceof AuthError) {
        ui.status.replaceChildren('A sessão com o Google terminou. ', h('button', { class: 'btn small', onclick: ctx.signIn }, 'Entrar'), ' e depois continue.');
      } else {
        ui.status.textContent = e.message + ' Toque em Continuar para tentar de novo.';
        waitOnline();
      }
    } finally {
      running = false; progress = { done: 0, total: 0, file: '', bytes: 0, size: 0, phase: '' };
      lock?.release?.().catch(() => {});
      if (alive) { draw(); drawFolder(); }
      syncNow(p).catch(() => {});
    }
  }

  // se a conexão caiu, continua sozinho quando voltar
  function waitOnline() {
    if (navigator.onLine) return;
    const go = () => { window.removeEventListener('online', go); if (alive && !running) run(); };
    window.addEventListener('online', go);
  }

  async function runReal(signal) {
    const folderId = p.export.folderId;
    progress.phase = 'Conferindo a pasta…'; draw();
    const f = await getFolder(folderId);
    if (!f || f.trashed) {
      mutate(p, () => { p.export.folderId = null; p.export.t = Date.now(); });
      throw new Error('A pasta de destino não existe mais (ou está na lixeira). Escolha outra.');
    }
    const existing = await listExported(folderId);
    for (const id of finalIds()) {
      if (signal.aborted) throw new DOMException('pausado', 'AbortError');
      if (isUp(id)) continue;
      const it = p.items[id];
      const key = await photoKey(id);
      if (existing.has(key)) { markUp(id, existing.get(key), folderId); continue; }
      progress.file = it.filename; progress.bytes = 0; progress.size = 0;
      let attempt = 0;
      for (;;) {
        try {
          const fileId = await sendOne(it, key, folderId, signal);
          markUp(id, fileId, folderId);
          break;
        } catch (e) {
          if (e.name === 'AbortError' || e instanceof AuthError || e instanceof NeedsReconnect) throw e;
          const network = e instanceof TypeError || e.retryable;
          if (!network || ++attempt > 4) throw new Error(network ? 'A conexão está instável.' : e.message);
          progress.phase = `Conexão falhou, tentando de novo (${attempt})…`; draw();
          await sleep(1500 * 2 ** attempt);
        }
      }
    }
  }

  async function sendOne(it, key, folderId, signal) {
    progress.phase = 'Baixando original'; draw();
    const base = await getBaseUrl(p.id, it.id);
    const res = await fetchMedia(base, it.type === 'VIDEO' ? '=dv' : '=d', { signal });
    const blob = await readWithProgress(res, signal);
    const mime = (blob.type && blob.type !== 'application/octet-stream') ? blob.type : it.mimeType;
    progress.phase = 'Enviando'; progress.bytes = 0; progress.size = blob.size; draw();

    const saved = JSON.parse(localStorage.getItem(upKey(p.id, it.id)) || 'null');
    let uri = null, offset = 0;
    if (saved && saved.size === blob.size && saved.folder === folderId) {
      const st = await queryResumable(saved.uri, blob.size).catch(() => null);
      if (st?.done) { localStorage.removeItem(upKey(p.id, it.id)); return st.fileId; }
      if (st) { uri = saved.uri; offset = st.offset; }
    }
    if (!uri) {
      const meta = { name: it.filename, parents: [folderId], appProperties: { app: 'seleta', seletaPid: key } };
      if (it.createTime) { meta.createdTime = it.createTime; meta.modifiedTime = it.createTime; }
      uri = await startResumable(meta, blob.size, mime);
      localStorage.setItem(upKey(p.id, it.id), JSON.stringify({ uri, size: blob.size, folder: folderId }));
    }
    try {
      const fileId = await uploadChunks(uri, blob, offset, { signal, onProgress: (b) => { progress.bytes = b; draw(); } });
      localStorage.removeItem(upKey(p.id, it.id));
      return fileId;
    } catch (e) {
      if (e.restart) { localStorage.removeItem(upKey(p.id, it.id)); e.retryable = true; }
      throw e;
    }
  }

  async function readWithProgress(res, signal) {
    const total = Number(res.headers.get('Content-Length')) || 0;
    if (!res.body || !total) return res.blob();
    const reader = res.body.getReader();
    const chunks = []; let got = 0;
    progress.size = total;
    for (;;) {
      if (signal.aborted) { reader.cancel(); throw new DOMException('pausado', 'AbortError'); }
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      progress.bytes = got; draw();
    }
    return new Blob(chunks, { type: res.headers.get('Content-Type') || '' });
  }

  function markUp(id, fileId, folder) {
    mutate(p, () => { p.export.uploaded[id] = { f: fileId, d: folder, t: Date.now() }; });
    draw();
  }

  async function runDemo(signal) {
    for (const id of finalIds()) {
      if (isUp(id)) continue;
      progress.file = p.items[id].filename; progress.phase = 'Enviando (simulado)'; progress.size = 3_200_000;
      for (let b = 0; b <= progress.size; b += 400_000) {
        if (signal.aborted) throw new DOMException('pausado', 'AbortError');
        progress.bytes = b; draw(); await sleep(60);
      }
      markUp(id, 'demo', p.export.folderId);
    }
  }

  drawFolder(); draw();
  return () => { alive = false; ctrl?.abort(); };
}
