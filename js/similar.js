// Fotos parecidas: hash perceptual (dHash 64 bits) + proximidade de data e hora.
// Depois, um "torneio" de pares escolhe a melhor (ou as melhores) de cada grupo.

export const SENS = {
  strict: { label: 'Bem parecidas', dist: 9, minutes: 5 },
  normal: { label: 'Normal', dist: 14, minutes: 20 },
  loose: { label: 'Mais amplo', dist: 19, minutes: 90 },
};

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

// items: [{id, createTime, hash}] já ordenados por data. Retorna grupos (arrays de ids) com 2+ fotos.
export function groupSimilar(items, sensKey = 'normal') {
  const { dist, minutes } = SENS[sensKey] || SENS.normal;
  const n = items.length;
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const t = items.map((it) => (it.createTime ? Date.parse(it.createTime) : NaN));
  for (let i = 0; i < n; i++) {
    if (!items[i].hash) continue;
    for (let j = i + 1; j < n; j++) {
      const hasTime = !isNaN(t[i]) && !isNaN(t[j]);
      if (hasTime ? t[j] - t[i] > minutes * 60e3 : j - i > 30) break;
      if (!items[j].hash) continue;
      if (distance(items[i].hash, items[j].hash) <= dist) parent[find(j)] = find(i);
    }
  }
  const groups = new Map();
  items.forEach((it, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(it.id); });
  return [...groups.values()].filter((g) => g.length > 1);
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
  return { champ: ids[0], pool: ids.slice(1), keep: [], out: [], hist: [], done: ids.length < 2 };
}
export const pair = (s) => (s.done ? null : [s.champ, s.pool[0]]);

export function choose(s, choice) {
  if (s.done) return s;
  const snap = { champ: s.champ, pool: [...s.pool], keep: [...s.keep], out: [...s.out] };
  const next = { ...s, pool: [...s.pool], keep: [...s.keep], out: [...s.out], hist: [...s.hist, snap].slice(-15) };
  const L = next.champ, R = next.pool.shift();
  if (choice === 'left') next.out.push(R);
  else if (choice === 'right') { next.out.push(L); next.champ = R; }
  else if (choice === 'both') { next.keep.push(L); next.champ = R; }
  else if (choice === 'none') { next.out.push(L, R); next.champ = next.pool.shift() || null; }
  if (!next.champ) next.done = true;
  else if (!next.pool.length) { next.done = true; }
  return next;
}
export function undo(s) {
  if (!s.hist.length) return s;
  const snap = s.hist[s.hist.length - 1];
  return { ...s, ...snap, pool: [...snap.pool], keep: [...snap.keep], out: [...snap.out], hist: s.hist.slice(0, -1), done: false };
}
export function winners(s) { return s.champ ? [...s.keep, s.champ] : [...s.keep]; }
export function remainingSteps(s) { return s.done ? 0 : s.pool.length; }
