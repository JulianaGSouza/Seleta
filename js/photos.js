// Google Photos Picker API: sessões, listagem dos itens escolhidos e acesso às mídias.
import { gjson, gfetch, getToken, AuthError } from './auth.js';
import { CONFIG } from './config.js';

const API = 'https://photospicker.googleapis.com/v1';
const URL_TTL = 55 * 60 * 1000; // baseUrl vale 60 min; usamos 55 por segurança

const parseDur = (s, def) => (s ? Math.round(parseFloat(s) * 1000) : def);

export async function createSession() {
  return gjson(`${API}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pickingConfig: { maxItemCount: '2000' } }),
  });
}
export const getSession = (id) => gjson(`${API}/sessions/${encodeURIComponent(id)}`);
export const deleteSession = (id) => gjson(`${API}/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});

export async function listPicked(sessionId, onPage) {
  const out = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ sessionId, pageSize: '100' });
    if (pageToken) q.set('pageToken', pageToken);
    const r = await gjson(`${API}/mediaItems?${q}`);
    for (const m of r.mediaItems || []) out.push(m);
    onPage?.(out.length);
    pageToken = r.nextPageToken || '';
  } while (pageToken);
  return out;
}

// ---------- Sessão do seletor ----------
// No celular, o link "puro" pode abrir o app do Google Fotos (Android); no computador, "/autoclose"
// fecha a aba sozinho quando a pessoa toca em "Concluído".
export const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform || ''));
export const pickerLink = (pickerUri, mobile = isMobile()) => (mobile ? pickerUri : pickerUri.replace(/\/$/, '') + '/autoclose');

// Sessão pendente guardada neste aparelho: se o navegador fechar/recarregar o app enquanto a
// pessoa está no Google Fotos, ao voltar o app continua de onde parou.
const pendKey = (pid) => `seleta:picking:${pid}`;
export function savePending(pid, data) { try { localStorage.setItem(pendKey(pid), JSON.stringify(data)); } catch {} }
export function readPending(pid) {
  try {
    const d = JSON.parse(localStorage.getItem(pendKey(pid)) || 'null');
    if (d && d.expires > Date.now() + 30_000) return d;
    if (d) localStorage.removeItem(pendKey(pid));
  } catch {}
  return null;
}
export function clearPending(pid) { try { localStorage.removeItem(pendKey(pid)); } catch {} }

export async function newPickerSession() {
  const s = await createSession();
  return {
    id: s.id,
    pickerUri: s.pickerUri,
    interval: Math.max(2000, parseDur(s.pollingConfig?.pollInterval, 3000)),
    // expira no que vier antes: expireTime da sessão ou timeoutIn do polling
    expires: Math.min(
      s.expireTime ? Date.parse(s.expireTime) : Infinity,
      Date.now() + parseDur(s.pollingConfig?.timeoutIn, 30 * 60 * 1000),
    ),
  };
}

// Converte um PickedMediaItem no registro guardado no projeto (sem URLs, que expiram).
export function toRecord(m) {
  const f = m.mediaFile || {};
  const md = f.mediaFileMetadata || {};
  return {
    id: m.id,
    filename: f.filename || `foto-${m.id.slice(-8)}.jpg`,
    mimeType: f.mimeType || 'image/jpeg',
    type: m.type === 'VIDEO' ? 'VIDEO' : 'PHOTO',
    createTime: m.createTime || null,
    w: Number(md.width) || null,
    h: Number(md.height) || null,
  };
}

// ---------- Acesso temporário (baseUrls) — fica só neste aparelho ----------
const accessKey = (pid) => `seleta:access:${pid}`;

export function saveAccess(pid, sessionId, pickedItems) {
  const urls = {};
  for (const m of pickedItems) if (m.mediaFile?.baseUrl) urls[m.id] = m.mediaFile.baseUrl;
  const prev = readAccess(pid);
  // mantém URLs ainda válidas de outros itens
  const merged = prev && Date.now() - prev.at < URL_TTL ? { ...prev.urls, ...urls } : urls;
  localStorage.setItem(accessKey(pid), JSON.stringify({ sessionId, at: Date.now(), urls: merged }));
}
function readAccess(pid) {
  try { return JSON.parse(localStorage.getItem(accessKey(pid)) || 'null'); } catch { return null; }
}
export function hasFreshAccess(pid) {
  const a = readAccess(pid);
  return !!a && Date.now() - a.at < URL_TTL;
}
export function accessMinutesLeft(pid) {
  const a = readAccess(pid);
  return a ? Math.max(0, Math.floor((URL_TTL - (Date.now() - a.at)) / 60000)) : 0;
}

const refreshing = new Map();
// Tenta renovar as URLs pela mesma sessão do Picker (funciona enquanto a sessão existir).
async function refreshAccess(pid) {
  const a = readAccess(pid);
  if (!a?.sessionId) return false;
  if (!refreshing.has(pid)) {
    refreshing.set(pid, (async () => {
      try {
        const items = await listPicked(a.sessionId);
        saveAccess(pid, a.sessionId, items);
        return true;
      } catch (e) {
        if (e instanceof AuthError) throw e;
        return false;
      } finally { setTimeout(() => refreshing.delete(pid), 1000); }
    })());
  }
  return refreshing.get(pid);
}

export class NeedsReconnect extends Error {
  constructor() { super('O acesso às fotos expirou. Selecione as fotos de novo para reconectar.'); this.name = 'NeedsReconnect'; }
}

export async function getBaseUrl(pid, id) {
  let a = readAccess(pid);
  if (!a || Date.now() - a.at >= URL_TTL || !a.urls[id]) {
    const ok = await refreshAccess(pid);
    a = readAccess(pid);
    if (!ok || !a?.urls[id]) throw new NeedsReconnect();
  }
  return a.urls[id];
}

// ---------- Buscar bytes ----------
let directWorks = localStorage.getItem('seleta:directMedia') === '1';

export async function fetchMedia(baseUrl, suffix, { signal } = {}) {
  const url = baseUrl + suffix;
  const headers = { Authorization: 'Bearer ' + getToken() };
  if (directWorks || !CONFIG.MEDIA_PROXY) {
    try {
      const r = await fetch(url, { headers, signal });
      if (r.ok) return r;
      if (r.status === 401 || r.status === 403) throw new NeedsReconnect();
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof NeedsReconnect) throw e;
      if (!CONFIG.MEDIA_PROXY) throw new Error('O navegador bloqueou o acesso direto às fotos (CORS). Configure o proxy de mídia.');
      directWorks = false;
    }
  }
  const proxied = `${CONFIG.MEDIA_PROXY}?u=${encodeURIComponent(url)}`;
  const r = await fetch(proxied, { headers, signal });
  if (r.status === 401 || r.status === 403) throw new NeedsReconnect();
  if (!r.ok) throw new Error(`Falha ao baixar a foto (erro ${r.status}).`);
  return r;
}
