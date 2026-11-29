// Ponte com o worker da IA + armazenamento dos embeddings neste aparelho (IndexedDB).
// Os embeddings não vão para o Drive (são grandes e dá para recalcular); só ficam aqui.
export const MODEL_TAG = 'dinov2s-q8-v1';
const DB = 'seleta-emb', STORE = 'v';

let dbp = null;
function db() {
  if (!('indexedDB' in self)) return Promise.reject(new Error('sem IndexedDB'));
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
const k = (id) => `${MODEL_TAG}|${id}`;

export async function loadEmbeddings(ids) {
  const out = new Map();
  try {
    const d = await db();
    await new Promise((res) => {
      const tx = d.transaction(STORE, 'readonly'), st = tx.objectStore(STORE);
      for (const id of ids) { const r = st.get(k(id)); r.onsuccess = () => { if (r.result) out.set(id, new Int8Array(r.result)); }; }
      tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
    });
  } catch {}
  return out;
}
export async function saveEmbeddings(map) {
  if (!map.size) return;
  try {
    const d = await db();
    await new Promise((res) => {
      const tx = d.transaction(STORE, 'readwrite'), st = tx.objectStore(STORE);
      for (const [id, e] of map) st.put(e.buffer.slice(0), k(id));
      tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
    });
  } catch {}
}

// Abre o worker e carrega o modelo. onDownload(loaded, total) mostra o progresso do download.
// Resolve com { embed(id, blob) => Promise<Int8Array>, close() } ou rejeita se não der (sem internet / aparelho antigo).
export function startEmbedder({ onDownload, timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(new URL('./embed-worker.js', import.meta.url), { type: 'module' }); }
    catch (e) { reject(e); return; }
    const waiting = new Map();
    let timer = setTimeout(() => fail(new Error('demorou demais para carregar')), timeoutMs);
    const bump = () => { clearTimeout(timer); timer = setTimeout(() => fail(new Error('download parado')), timeoutMs); };
    let ready = false;
    function fail(err) { clearTimeout(timer); w.terminate(); if (!ready) reject(err); for (const p of waiting.values()) p.reject(err); waiting.clear(); }
    w.onerror = (e) => fail(new Error(e.message || 'erro no worker'));
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'download') { bump(); onDownload?.(m.loaded, m.total); }
      else if (m.type === 'fail') fail(new Error(m.error));
      else if (m.type === 'ready') {
        clearTimeout(timer); ready = true;
        resolve({
          embed(id, blob) {
            return new Promise((res, rej) => { waiting.set(id, { resolve: res, reject: rej }); w.postMessage({ type: 'embed', id, blob }); });
          },
          close() { w.terminate(); for (const p of waiting.values()) p.reject(new Error('fechado')); waiting.clear(); },
        });
      } else if (m.type === 'emb') {
        const p = waiting.get(m.id); if (!p) return; waiting.delete(m.id);
        m.error ? p.reject(new Error(m.error)) : p.resolve(m.emb);
      }
    };
    w.postMessage({ type: 'init' });
  });
}
