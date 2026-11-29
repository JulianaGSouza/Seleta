// Miniaturas leves, carregadas sob demanda em fila, com cache temporário no aparelho.
import { getBaseUrl, fetchMedia } from './photos.js';
import { demoImage } from './demo.js';

export const SIZES = {
  s: '=w360-h360',     // grade e análise de parecidas
  m: '=w1280-h1280',   // tela cheia na pré-seleção
  l: '=w2560-h2560',   // detalhe / zoom
};
const CACHE = 'seleta-thumbs-v1';
const MAX_MEM = 250;
const mem = new Map(); // key -> objectURL (LRU simples)
const inflight = new Map();
const queue = [];
let active = 0;
const CONCURRENCY = 4;

function remember(key, url) {
  mem.set(key, url);
  if (mem.size > MAX_MEM) {
    const [k, u] = mem.entries().next().value;
    mem.delete(k); URL.revokeObjectURL(u);
  }
}
const cacheUrl = (id, size) => `https://seleta.local/t/${size}/${encodeURIComponent(id)}`;

async function fromCache(id, size) {
  if (!('caches' in window) || size === 'l') return null;
  try { const c = await caches.open(CACHE); const r = await c.match(cacheUrl(id, size)); return r ? r.blob() : null; } catch { return null; }
}
async function toCache(id, size, blob) {
  if (!('caches' in window) || size === 'l') return;
  try { const c = await caches.open(CACHE); await c.put(cacheUrl(id, size), new Response(blob, { headers: { 'Content-Type': blob.type, Date: new Date().toUTCString() } })); } catch {}
}

function pump() {
  while (active < CONCURRENCY && queue.length) {
    // prioridade: maior primeiro
    queue.sort((a, b) => b.prio - a.prio);
    const job = queue.shift();
    active++;
    job.run().finally(() => { active--; pump(); });
  }
}

// Retorna uma URL (blob:) para exibir. prio maior = carrega antes.
export function getThumb(project, id, size = 's', prio = 0) {
  const key = `${size}|${id}`;
  if (mem.has(key)) { const u = mem.get(key); mem.delete(key); mem.set(key, u); return Promise.resolve(u); }
  if (inflight.has(key)) { const j = inflight.get(key); j.bump?.(prio); return j.promise; }
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  const job = {
    prio,
    run: async () => {
      try {
        let blob;
        if (project.demo) blob = await demoImage(id, size);
        else {
          blob = await fromCache(id, size);
          if (!blob) {
            const base = await getBaseUrl(project.id, id);
            const r = await fetchMedia(base, SIZES[size]);
            blob = await r.blob();
            toCache(id, size, blob);
          }
        }
        const url = URL.createObjectURL(blob);
        remember(key, url);
        resolve(url);
      } catch (e) { reject(e); }
      finally { inflight.delete(key); }
    },
  };
  inflight.set(key, { promise, bump: (p) => { if (p > job.prio) job.prio = p; } });
  queue.push(job);
  pump();
  return promise;
}

export function memThumb(id, size) { return mem.get(`${size}|${id}`) || null; }

export async function hasCached(project, id, size) {
  if (project.demo || mem.has(`${size}|${id}`)) return true;
  return !!(await fromCache(id, size));
}

// Limpa o cache temporário (miniaturas antigas) para não ocupar o aparelho.
export async function trimCache(maxEntries = 4000) {
  if (!('caches' in window)) return;
  try {
    const c = await caches.open(CACHE);
    const keys = await c.keys();
    if (keys.length > maxEntries) for (const k of keys.slice(0, keys.length - maxEntries / 2)) await c.delete(k);
  } catch {}
}
export async function clearCache() { if ('caches' in window) await caches.delete(CACHE); }
