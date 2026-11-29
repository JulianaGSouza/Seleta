// Google Drive (escopo drive.file): guarda os projetos como JSON e exporta as fotos.
import { gjson, gfetch, getToken, AuthError } from './auth.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const APP_TAG = 'seleta';
const DATA_FOLDER = 'Seleta (dados do app — não apagar)';

const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// ---------- Projetos ----------
let dataFolderId = null;
async function ensureDataFolder() {
  if (dataFolderId) return dataFolderId;
  const r = await gjson(`${API}/files?` + new URLSearchParams({
    q: `appProperties has { key='seletaKind' and value='data-folder' } and trashed=false`,
    fields: 'files(id)', spaces: 'drive',
  }));
  if (r.files?.length) return (dataFolderId = r.files[0].id);
  const f = await gjson(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: DATA_FOLDER, mimeType: 'application/vnd.google-apps.folder', appProperties: { seletaKind: 'data-folder', app: APP_TAG } }),
  });
  return (dataFolderId = f.id);
}

export async function listCloudProjects() {
  const r = await gjson(`${API}/files?` + new URLSearchParams({
    q: `appProperties has { key='seletaKind' and value='project' } and trashed=false`,
    fields: 'files(id,modifiedTime,appProperties)', pageSize: '200', spaces: 'drive',
  }));
  return (r.files || []).map((f) => ({ fileId: f.id, id: f.appProperties?.projectId, modifiedTime: f.modifiedTime }));
}

export async function readCloudProject(fileId) {
  const res = await gfetch(`${API}/files/${fileId}?alt=media`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Não foi possível ler o projeto no Drive.');
  return res.json();
}

function multipart(meta, body) {
  const b = 'seleta' + Math.random().toString(36).slice(2);
  return {
    type: `multipart/related; boundary=${b}`,
    body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`,
  };
}

export async function writeCloudProject(project) {
  const body = JSON.stringify(project);
  if (project.driveFileId) {
    const res = await gfetch(`${UPLOAD}/files/${project.driveFileId}?uploadType=media&fields=id`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
    });
    if (res.ok) return project.driveFileId;
    if (res.status !== 404) throw new Error(`Erro ${res.status} ao salvar no Drive.`);
  }
  const parent = await ensureDataFolder();
  const m = multipart({
    name: `projeto-${project.id}.json`, parents: [parent], mimeType: 'application/json',
    appProperties: { seletaKind: 'project', projectId: project.id, app: APP_TAG },
  }, body);
  const f = await gjson(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body });
  return f.id;
}

export async function trashCloudProject(fileId) {
  await gjson(`${API}/files/${fileId}?fields=id`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
  }).catch(() => {});
}

// ---------- Pastas de exportação ----------
export async function createFolder(name) {
  return gjson(`${API}/files?fields=id,name,webViewLink`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', appProperties: { app: APP_TAG, seletaKind: 'export-folder' } }),
  });
}
export async function getFolder(id) {
  try { return await gjson(`${API}/files/${id}?fields=id,name,trashed,webViewLink`); }
  catch (e) { if (e instanceof AuthError) throw e; return null; }
}

// ID curto e estável para marcar cada arquivo enviado (appProperties tem limite de tamanho).
export async function photoKey(photoId) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(photoId));
  return [...new Uint8Array(buf)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Lista o que já existe na pasta (para não duplicar). Retorna Map(photoKey -> fileId).
export async function listExported(folderId) {
  const out = new Map();
  let pageToken = '';
  do {
    const p = new URLSearchParams({
      q: `'${q(folderId)}' in parents and appProperties has { key='app' and value='${APP_TAG}' } and trashed=false`,
      fields: 'nextPageToken,files(id,appProperties)', pageSize: '1000', spaces: 'drive',
    });
    if (pageToken) p.set('pageToken', pageToken);
    const r = await gjson(`${API}/files?${p}`);
    for (const f of r.files || []) if (f.appProperties?.seletaPid) out.set(f.appProperties.seletaPid, f.id);
    pageToken = r.nextPageToken || '';
  } while (pageToken);
  return out;
}

// ---------- Upload retomável ----------
const CHUNK = 4 * 1024 * 1024; // múltiplo de 256 KB

export async function startResumable(meta, size, mimeType) {
  const res = await gfetch(`${UPLOAD}/files?uploadType=resumable&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(size) },
    body: JSON.stringify(meta),
  });
  if (!res.ok) {
    let msg = ''; try { msg = (await res.json()).error?.message; } catch {}
    throw new Error(`Não foi possível iniciar o envio (${res.status}${msg ? ': ' + msg : ''}).`);
  }
  const uri = res.headers.get('Location');
  if (!uri) throw new Error('O Drive não devolveu o endereço de envio.');
  return uri;
}

// Pergunta ao Drive quantos bytes já chegaram. Retorna {done, fileId} ou {offset} ou null (sessão perdida).
export async function queryResumable(uri, size) {
  const res = await fetch(uri, { method: 'PUT', headers: { Authorization: 'Bearer ' + getToken(), 'Content-Range': `bytes */${size}` } });
  if (res.status === 200 || res.status === 201) return { done: true, fileId: (await res.json()).id };
  if (res.status === 308) {
    const range = res.headers.get('Range');
    return { offset: range ? Number(range.split('-')[1]) + 1 : 0 };
  }
  return null;
}

export async function uploadChunks(uri, blob, start, { onProgress, signal }) {
  let offset = start;
  const size = blob.size;
  while (offset < size) {
    if (signal?.aborted) throw new DOMException('pausado', 'AbortError');
    const end = Math.min(offset + CHUNK, size);
    const res = await fetch(uri, {
      method: 'PUT', signal,
      headers: { Authorization: 'Bearer ' + getToken(), 'Content-Range': `bytes ${offset}-${end - 1}/${size}` },
      body: blob.slice(offset, end),
    });
    if (res.status === 200 || res.status === 201) { onProgress?.(size, size); return (await res.json()).id; }
    if (res.status === 308) {
      const range = res.headers.get('Range');
      offset = range ? Number(range.split('-')[1]) + 1 : end;
      onProgress?.(offset, size);
      continue;
    }
    if (res.status === 401) throw new AuthError();
    if (res.status === 404 || res.status === 410) { const e = new Error('Sessão de envio expirou.'); e.restart = true; throw e; }
    const e = new Error(`Erro ${res.status} ao enviar.`); e.retryable = res.status >= 500 || res.status === 429; throw e;
  }
  // tamanho zero (raro)
  const r = await queryResumable(uri, size);
  if (r?.done) return r.fileId;
  throw new Error('Envio incompleto.');
}

// ---------- Escolher pasta existente (opcional, precisa de GOOGLE_API_KEY) ----------
export async function pickExistingFolder(apiKey) {
  await new Promise((resolve, reject) => {
    if (window.google?.picker) return resolve();
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.onload = () => gapi.load('picker', { callback: resolve, onerror: reject });
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return new Promise((resolve) => {
    const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
      .setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes('application/vnd.google-apps.folder');
    const picker = new google.picker.PickerBuilder()
      .setLocale('pt-BR').setOAuthToken(getToken()).setDeveloperKey(apiKey).addView(view)
      .setTitle('Escolha a pasta de destino')
      .setCallback((d) => {
        if (d.action === google.picker.Action.PICKED) resolve({ id: d.docs[0].id, name: d.docs[0].name });
        else if (d.action === google.picker.Action.CANCEL) resolve(null);
      }).build();
    picker.setVisible(true);
  });
}
