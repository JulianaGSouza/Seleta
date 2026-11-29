// Modo demonstração: fotos geradas no próprio aparelho, para experimentar sem conta Google.
const PALETTES = [
  ['#f6c28b', '#e9845d', '#5b7c6f', '#2f4a43'], // pôr do sol
  ['#a7d3e8', '#e8f4f8', '#7aa35a', '#3e6b35'], // campo
  ['#2c3e66', '#5170a3', '#c7d3e6', '#f2f2f2'], // neve à noite
  ['#f4e3c1', '#d9a45b', '#b5651d', '#5a3a1a'], // deserto
  ['#9ad1d4', '#3c8d93', '#1f5f63', '#f0e6c8'], // praia
  ['#e7d6f0', '#b48ac9', '#6b4e8a', '#2e2340'], // lavanda
  ['#ffe9a8', '#f9b24e', '#7c9a3e', '#3f5323'], // girassóis
  ['#d6e2e9', '#9fb7c6', '#58748a', '#26323d'], // cidade nublada
];
// cada cena tem algumas variações parecidas (como fotos tiradas em sequência)
const SCENES = [4, 1, 3, 2, 5, 1, 4, 2, 3, 1, 2, 2]; // total 30

function rnd(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

export function demoRecords() {
  const out = [];
  let n = 1;
  const base = Date.UTC(2026, 4, 3, 9, 0, 0);
  SCENES.forEach((variants, si) => {
    for (let v = 0; v < variants; v++) {
      const id = `demo-${si}-${v}`;
      out.push({
        id, filename: `IMG_${String(1000 + n++).padStart(4, '0')}.JPG`, mimeType: 'image/jpeg', type: 'PHOTO',
        createTime: new Date(base + si * 3 * 3600e3 + v * 20e3).toISOString(),
        w: si % 3 === 1 ? 3000 : 4000, h: si % 3 === 1 ? 4000 : 3000,
      });
    }
  });
  return out;
}

const cache = new Map();
export async function demoImage(id, size) {
  const key = id + size;
  if (cache.has(key)) return cache.get(key);
  const [, si, vi] = id.split('-').map(Number);
  const portrait = si % 3 === 1;
  const scale = size === 's' ? 0.3 : size === 'm' ? 1 : 1.8;
  const W = Math.round((portrait ? 720 : 960) * scale), H = Math.round((portrait ? 960 : 720) * scale);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const P = PALETTES[si % PALETTES.length];
  const r = rnd(si * 97 + 13);
  const jitter = rnd(si * 997 + vi * 31 + 7);
  const dx = (jitter() - 0.5) * 0.05 * W, dy = (jitter() - 0.5) * 0.04 * H;
  // céu
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, P[0]); sky.addColorStop(1, P[1]);
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  // sol/lua
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.beginPath(); g.arc(W * (0.2 + r() * 0.6) + dx, H * (0.15 + r() * 0.2) + dy, Math.min(W, H) * (0.06 + r() * 0.05), 0, 7); g.fill();
  // morros
  for (let layer = 0; layer < 3; layer++) {
    g.fillStyle = layer === 2 ? P[3] : P[2];
    g.globalAlpha = 0.55 + layer * 0.2;
    g.beginPath(); g.moveTo(0, H);
    const baseY = H * (0.55 + layer * 0.12);
    for (let x = 0; x <= W; x += W / 8) g.lineTo(x + dx * (layer + 1) * 0.3, baseY - r() * H * 0.12 + dy);
    g.lineTo(W, H); g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  // "pessoa" ou objeto principal, que muda um pouco entre variações
  const px = W * (0.35 + r() * 0.3) + dx * 2 + vi * W * 0.01, py = H * 0.72 + dy;
  g.fillStyle = '#1d1d1d';
  g.beginPath(); g.arc(px, py - H * 0.13, H * 0.035, 0, 7); g.fill();
  g.fillRect(px - H * 0.03, py - H * 0.1, H * 0.06, H * 0.13 + (vi % 2) * 4);
  // brilho levemente diferente
  g.fillStyle = `rgba(${vi % 2 ? '255,255,255' : '0,0,0'},${0.04 + jitter() * 0.06})`;
  g.fillRect(0, 0, W, H);
  // pequena marca de foco/borrão em algumas
  if (vi === 1) { g.filter = 'blur(2px)'; g.drawImage(c, 0, 0); g.filter = 'none'; }
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.font = `${Math.round(H * 0.035)}px system-ui, sans-serif`;
  g.fillText(`Demonstração · cena ${si + 1}${SCENES[si] > 1 ? ' · variação ' + (vi + 1) : ''}`, W * 0.04, H * 0.95);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  cache.set(key, blob);
  return blob;
}
