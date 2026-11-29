// Fotos parecidas: embedding de IA (DINOv2, no navegador) ou, sem IA, hash perceptual (dHash 64 bits),
// sempre combinado com proximidade de data e hora.
// Depois, um "torneio" de pares escolhe a melhor (ou as melhores) de cada grupo.

// cos: limite de semelhança da IA (cosseno entre embeddings DINOv2, 1 = idênticas).
//   Medido no DINOv2-small: rajadas da mesma cena ~0,83–0,98; mesma cena reenquadrada ~0,65–0,96;
//   cenas diferentes quase sempre < 0,45.
// dist: limite do modo simples (dHash, só se a IA não carregar). minutes: janela de tempo.
// Todas as fotos de um grupo precisam ser parecidas com TODAS as outras (não só em cadeia).
export const SENS = {
  strict: { label: 'Bem parecidas', cos: 0.90, dist: 8, minutes: 5 },
  normal: { label: 'Normal', cos: 0.80, dist: 12, minutes: 20 },
  loose: { label: 'Mais amplo', cos: 0.70, dist: 16, minutes: 90 },
};
export const MAX_GROUP = 12; // séries maiores são divididas em partes seguidas

export async function dhashFromUrl(url) {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas'); c.width = 9; c.height = 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, 9, 8);
  const d = g.getImageData(0, 0, 9, 8).data;
  const gray = new Array(72);
  for (let i = 0; i < 72; i++) gray[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  let hex = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  // cor média (ajuda a separar cenas com mesma forma e cores diferentes)
  g.drawImage(img, 0, 0, 1, 1);
  const [r, gg, b] = g.getImageData(0, 0, 1, 1).data;
  return hex + ':' + [r, gg, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

const POP = new Uint8Array(256).map((_, i) => { let c = 0, n = i; while (n) { c += n & 1; n >>= 1; } return c; });
export function distance(a, b) {
  const [ha, ca] = a.split(':'), [hb, cb] = b.split(':');
  let d = 0;
  for (let i = 0; i < 16; i += 2) d += POP[parseInt(ha.substr(i, 2), 16) ^ parseInt(hb.substr(i, 2), 16)];
  if (ca && cb) {
    // penaliza diferença grande de cor média (0–~6 pontos)
    let cd = 0;
    for (let i = 0; i < 6; i += 2) cd += Math.abs(parseInt(ca.substr(i, 2), 16) - parseInt(cb.substr(i, 2), 16));
    d += Math.min(6, Math.max(0, (cd - 40) / 25));
  }
  return d;
}

// ---------- Semelhança ----------
// Embeddings (vetores da IA) ficam como Int8Array normalizados; cosseno = produto / normas.
export function cosine(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

// Duas fotos são "parecidas" se: com IA, cosseno >= limite; sem IA (modo simples), dHash perto o bastante.
export function similarPair(a, b, s) {
  if (a.emb && b.emb) return cosine(a.emb, b.emb) >= s.cos;
  if (a.hash && b.hash) return distance(a.hash, b.hash) <= s.dist;
  return false;
}

// Encontra todos os grupos máximos em que TODAS as fotos são parecidas entre si (cliques máximos).
function maximalCliques(nodes, adj, limit = 5000) {
  const out = [];
  const bk = (R, P, X) => {
    if (out.length >= limit) return;
    if (!P.length && !X.length) { if (R.length > 1) out.push(R); return; }
    // pivô: vértice com mais vizinhos em P (reduz ramificações)
    let piv = null, best = -1;
    for (const u of P.concat(X)) { let c = 0; for (const v of P) if (adj[u].has(v)) c++; if (c > best) { best = c; piv = u; } }
    for (const v of P.filter((v) => !adj[piv].has(v))) {
      bk(R.concat(v), P.filter((u) => adj[v].has(u)), X.filter((u) => adj[v].has(u)));
      P = P.filter((u) => u !== v); X = X.concat(v);
    }
  };
  bk([], nodes, []);
  return out;
}

// items: [{id, createTime, hash, emb}] já ordenados por data.
// Retorna grupos (arrays de ids, em ordem de data) com 2+ fotos. Uma foto pode estar em mais de um grupo.
export function groupSimilar(items, sensKey = 'normal', { maxGroup = MAX_GROUP } = {}) {
  const s = SENS[sensKey] || SENS.normal;
  const n = items.length;
  const t = items.map((it) => (it.createTime ? Date.parse(it.createTime) : NaN));
  const adj = items.map(() => new Set());
  for (let i = 0; i < n; i++) {
    if (!items[i].hash && !items[i].emb) continue;
    for (let j = i + 1; j < n; j++) {
      const hasTime = !isNaN(t[i]) && !isNaN(t[j]);
      if (hasTime ? t[j] - t[i] > s.minutes * 60e3 : j - i > 30) break;
      if (similarPair(items[i], items[j], s)) { adj[i].add(j); adj[j].add(i); }
    }
  }
  // componentes conectados (para rodar a busca de cliques em pedaços pequenos)
  const seen = new Uint8Array(n);
  const cands = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || !adj[i].size) continue;
    const comp = [], stack = [i]; seen[i] = 1;
    while (stack.length) { const u = stack.pop(); comp.push(u); for (const v of adj[u]) if (!seen[v]) { seen[v] = 1; stack.push(v); } }
    for (const c of maximalCliques(comp, adj)) {
      c.sort((a, b) => a - b);
      // sequência muito longa: divide em partes seguidas (em ordem de data) de tamanho parecido
      const parts = Math.ceil(c.length / maxGroup), size = Math.ceil(c.length / parts);
      for (let k = 0; k < c.length; k += size) { const part = c.slice(k, k + size); if (part.length > 1) cands.push(part); }
    }
  }
  // maiores primeiro; um grupo só entra se trouxer pelo menos uma foto que ainda não está em outro grupo
  // (evita repetir quase o mesmo grupo várias vezes e descarta grupos contidos em outros)
  cands.sort((a, b) => b.length - a.length || a[0] - b[0]);
  const covered = new Uint8Array(n), groups = [], keys = new Set();
  for (const c of cands) {
    const key = c.join(',');
    if (keys.has(key) || c.every((i) => covered[i])) continue;
    keys.add(key); groups.push(c); c.forEach((i) => (covered[i] = 1));
  }
  groups.sort((a, b) => a[0] - b[0] || a.length - b.length);
  return groups.map((g) => g.map((i) => items[i].id));
}

export function groupKey(ids) {
  const s = [...ids].sort().join('|');
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + ids.length;
}

// ---------- Torneio ----------
// Estado: champ (fica na esquerda), pool (próximas desafiantes), keep (já garantidas), out (eliminadas).
export function newTournament(ids) {
  return { champ: ids[0] || null, pool: ids.slice(1), keep: [], out: [], both: [], hist: [], done: ids.length < 2 };
}
export const pair = (s) => (s.done || !s.champ || !s.pool.length ? null : [s.champ, s.pool[0]]);
export const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

export function choose(s, choice) {
  if (s.done) return s;
  const snap = { champ: s.champ, pool: [...s.pool], keep: [...s.keep], out: [...s.out], both: [...(s.both || [])] };
  const next = { ...s, pool: [...s.pool], keep: [...s.keep], out: [...s.out], both: [...(s.both || [])], hist: [...(s.hist || []), snap].slice(-30) };
  const L = next.champ, R = next.pool.shift();
  if (choice === 'left') next.out.push(R);
  else if (choice === 'right') { next.out.push(L); next.champ = R; }
  else if (choice === 'both') { next.keep.push(L); next.champ = R; next.both.push(pairKey(L, R)); }
  else if (choice === 'none') { next.out.push(L, R); next.champ = next.pool.shift() || null; }
  if (!next.champ) next.done = true;
  else if (!next.pool.length) { next.done = true; }
  return next;
}
export function undo(s) {
  if (!s.hist.length) return s;
  const snap = s.hist[s.hist.length - 1];
  return { ...s, ...snap, pool: [...snap.pool], keep: [...snap.keep], out: [...snap.out], both: [...(snap.both || [])], hist: s.hist.slice(0, -1), done: !!snap.done };
}
export function winners(s) { return s.champ ? [...s.keep, s.champ] : [...s.keep]; }
export function remainingSteps(s) { return s.done ? 0 : s.pool.length; }
