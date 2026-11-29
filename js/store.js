// Projetos: salvos na hora neste aparelho e sincronizados com o Drive do usuário.
// Cada decisão tem carimbo de tempo, então duas cópias (celular e computador) se juntam sem perder nada.
import { isSignedIn, AuthError } from './auth.js';
import { listCloudProjects, readCloudProject, writeCloudProject, trashCloudProject } from './drive.js';

const PKEY = (id) => `seleta:p:${id}`;
const listeners = new Set();
let status = { state: 'idle', at: 0 };

export function onSyncStatus(fn) { listeners.add(fn); fn(status); return () => listeners.delete(fn); }
function setStatus(state, extra = {}) { status = { state, at: Date.now(), ...extra }; listeners.forEach((f) => f(status)); }

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function newProject(name, { demo = false } = {}) {
  const now = Date.now();
  const p = {
    v: 1, id: uid(), name, nameT: now, createdAt: now, updatedAt: now, demo,
    items: {}, compare: { sens: 'normal', sensT: 0, groups: {} }, export: { uploaded: {} },
  };
  saveLocal(p);
  return p;
}

export function saveLocal(p) {
  try { localStorage.setItem(PKEY(p.id), JSON.stringify(p)); }
  catch (e) { console.error(e); setStatus('error', { msg: 'Pouco espaço neste aparelho para salvar.' }); }
}
export function loadLocal(id) {
  try { return JSON.parse(localStorage.getItem(PKEY(id)) || 'null'); } catch { return null; }
}
export function listLocal() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith('seleta:p:')) { const p = loadLocal(k.slice(9)); if (p && !p.deletedAt) out.push(p); }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---------- Ordem e contagens ----------
const orderCache = new WeakMap();
export function orderedIds(p) {
  const n = Object.keys(p.items).length;
  const c = orderCache.get(p);
  if (c && c.n === n) return c.ids;
  const ids = Object.values(p.items)
    .sort((a, b) => (a.createTime || '').localeCompare(b.createTime || '') || a.id.localeCompare(b.id))
    .map((x) => x.id);
  orderCache.set(p, { n, ids });
  return ids;
}
// Por padrão, toda foto importada já faz parte da seleção; só sai se for descartada na pré-seleção
// (que é opcional) ou eliminada na comparação. Decisões explícitas antigas continuam valendo.
export const isKept = (it) => it.d !== 'discard';
export const isFinal = (it) => isKept(it) && it.c !== 'out';
export function stats(p) {
  let total = 0, decided = 0, kept = 0, discarded = 0, final = 0;
  for (const it of Object.values(p.items)) {
    total++;
    if (it.d) decided++;
    if (isKept(it)) kept++;
    if (it.d === 'discard') discarded++;
    if (isFinal(it)) final++;
  }
  const up = p.export?.uploaded || {};
  const exported = Object.keys(up).filter((id) => up[id]?.d === p.export.folderId && p.items[id] && isFinal(p.items[id])).length;
  return { total, decided, kept, discarded, final, exported };
}

// ---------- Alterações ----------
const timers = new Map();
export function mutate(p, fn) {
  fn(p);
  p.updatedAt = Date.now();
  saveLocal(p);
  scheduleSync(p);
}
export function decide(p, id, d) {
  mutate(p, () => {
    const it = p.items[id]; if (!it) return;
    it.d = d || undefined; it.dt = Date.now();
    if (d !== 'keep') { it.c = undefined; it.ct = Date.now(); }
  });
}

export function scheduleSync(p, delay = 1500) {
  if (p.demo) { setStatus('saved', { local: true }); return; }
  setStatus('pending');
  clearTimeout(timers.get(p.id));
  timers.set(p.id, setTimeout(() => syncNow(p).catch(() => {}), delay));
}
export function flushAll() {
  for (const [id, t] of timers) { clearTimeout(t); const p = loadLocal(id); if (p) syncNow(p).catch(() => {}); }
  timers.clear();
}

// ---------- Mesclar duas cópias ----------
export function merge(a, b) {
  if (!a) return b; if (!b) return a;
  const out = structuredClone(a);
  if ((b.nameT || 0) > (a.nameT || 0)) { out.name = b.name; out.nameT = b.nameT; }
  out.deletedAt = Math.max(a.deletedAt || 0, b.deletedAt || 0) || undefined;
  out.driveFileId = a.driveFileId || b.driveFileId;
  for (const [id, bi] of Object.entries(b.items || {})) {
    const ai = out.items[id];
    if (!ai) { out.items[id] = structuredClone(bi); continue; }
    if ((bi.dt || 0) > (ai.dt || 0)) { ai.d = bi.d; ai.dt = bi.dt; }
    if ((bi.ct || 0) > (ai.ct || 0)) { ai.c = bi.c; ai.ct = bi.ct; }
    if (!ai.hash && bi.hash) ai.hash = bi.hash;
  }
  const ac = out.compare ||= { groups: {} }, bc = b.compare || { groups: {} };
  if ((bc.sensT || 0) > (ac.sensT || 0)) { ac.sens = bc.sens; ac.sensT = bc.sensT; }
  for (const [k, g] of Object.entries(bc.groups || {})) if (!ac.groups[k] || (g.t || 0) > (ac.groups[k].t || 0)) ac.groups[k] = structuredClone(g);
  const ae = out.export ||= { uploaded: {} }, be = b.export || {};
  if ((be.t || 0) > (ae.t || 0)) { ae.folderId = be.folderId; ae.folderName = be.folderName; ae.folderLink = be.folderLink; ae.t = be.t; }
  ae.uploaded = { ...(be.uploaded || {}), ...(ae.uploaded || {}) };
  out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
  return out;
}

// ---------- Nuvem ----------
const syncing = new Map();
export async function syncNow(p) {
  if (p.demo) return p;
  if (!isSignedIn()) { setStatus('offline-auth'); return p; }
  if (!navigator.onLine) { setStatus('offline'); return p; }
  if (syncing.get(p.id)) { await syncing.get(p.id); }
  const job = (async () => {
    setStatus('syncing');
    try {
      let local = loadLocal(p.id) || p;
      // junta com o que outro aparelho possa ter salvo nesse meio-tempo
      if (local.driveFileId) {
        const remote = await readCloudProject(local.driveFileId).catch((e) => { if (e instanceof AuthError) throw e; return null; });
        if (remote && remote.updatedAt > (local.lastPulled || 0)) {
          local = merge(local, remote);
          Object.assign(p, local);
        }
      }
      local.lastPulled = Date.now();
      p.lastPulled = local.lastPulled;
      saveLocal(local);
      const fileId = await writeCloudProject(local);
      if (local.driveFileId !== fileId) { local.driveFileId = fileId; p.driveFileId = fileId; saveLocal(local); }
      setStatus('saved');
    } catch (e) {
      setStatus(e instanceof AuthError ? 'offline-auth' : 'error', { msg: e.message });
      throw e;
    } finally { syncing.delete(p.id); }
  })();
  syncing.set(p.id, job);
  return job;
}

// Junta a cópia do Drive com a local (ao abrir um projeto).
export async function pullProject(p) {
  if (p.demo || !isSignedIn() || !p.driveFileId) return p;
  try {
    const remote = await readCloudProject(p.driveFileId);
    if (!remote) return p;
    const m = merge(loadLocal(p.id) || p, remote);
    saveLocal(m);
    return m;
  } catch (e) { if (e instanceof AuthError) setStatus('offline-auth'); return p; }
}

// Traz para este aparelho os projetos que estão no Drive (ex.: criados no celular).
export async function pullAll() {
  if (!isSignedIn()) return listLocal();
  setStatus('syncing');
  try {
    const remote = await listCloudProjects();
    for (const r of remote) {
      if (!r.id) continue;
      const local = loadLocal(r.id);
      if (local && local.updatedAt >= Date.parse(r.modifiedTime)) continue;
      const data = await readCloudProject(r.fileId);
      if (!data) continue;
      data.driveFileId = r.fileId;
      saveLocal(merge(local, data));
    }
    setStatus('saved');
  } catch (e) { setStatus(e instanceof AuthError ? 'offline-auth' : 'error', { msg: e.message }); }
  return listLocal();
}

export async function deleteProject(p) {
  p.deletedAt = Date.now();
  saveLocal(p);
  localStorage.removeItem(`seleta:access:${p.id}`);
  if (p.driveFileId && isSignedIn()) await trashCloudProject(p.driveFileId);
  localStorage.removeItem(PKEY(p.id));
}
