// Servidor mínimo do Seleta (Node 18+, sem dependências).
// 1) Serve os arquivos do app.
// 2) /api/media?u=<url>: repassa o pedido de mídia ao Google Fotos com o token do próprio usuário
//    e devolve os bytes em fluxo, com CORS. Nada é gravado em disco nem em memória além do trânsito.
//
// Uso: node server.js   (porta 8080, ou PORT=3000 node server.js)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm',
};
const PRIVATE = new Set(['server.js', 'proxy-worker.js', 'package.json']);

// só deixa passar endereços de mídia do Google (evita virar um proxy aberto)
function allowed(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && (url.hostname.endsWith('.googleusercontent.com') || url.hostname === 'googleusercontent.com');
  } catch { return false; }
}

async function proxy(req, res) {
  const target = new URL(req.url, 'http://x').searchParams.get('u');
  const auth = req.headers.authorization;
  if (!target || !allowed(target)) { res.writeHead(400).end('URL não permitida'); return; }
  if (!auth?.startsWith('Bearer ')) { res.writeHead(401).end('Sem token'); return; }
  const ac = new AbortController();
  req.on('close', () => ac.abort());
  try {
    const up = await fetch(target, { headers: { Authorization: auth }, redirect: 'follow', signal: ac.signal });
    const headers = { 'Cache-Control': 'private, no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Length, Content-Type' };
    for (const h of ['content-type', 'content-length', 'content-disposition']) { const v = up.headers.get(h); if (v) headers[h] = v; }
    res.writeHead(up.status, headers);
    if (up.body) Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
    else res.end();
  } catch (e) {
    if (!res.headersSent) res.writeHead(502).end('Falha ao buscar a mídia');
    else res.destroy();
  }
}

async function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT) || PRIVATE.has(path.replace(/^\//, ''))) { res.writeHead(404).end(); return; }
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error();
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Cache-Control': path.endsWith('sw.js') || path.endsWith('.html') ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    res.end(body);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado'); }
}

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization', 'Access-Control-Allow-Methods': 'GET' }).end();
    return;
  }
  if (req.url.startsWith('/api/media')) return proxy(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  return serveStatic(req, res);
}).listen(PORT, '0.0.0.0', () => console.log(`Seleta em http://0.0.0.0:${PORT}`));
