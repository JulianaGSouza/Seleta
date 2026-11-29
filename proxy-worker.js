// Alternativa ao server.js: proxy de mídia como Cloudflare Worker (grátis no plano básico).
// Use se hospedar o app como site estático (GitHub Pages, Netlify…).
// Depois de publicar, coloque em js/config.js: MEDIA_PROXY: 'https://SEU-WORKER.workers.dev/media'
// e troque ALLOWED_ORIGIN abaixo pelo endereço do seu app.
const ALLOWED_ORIGIN = 'https://seu-usuario.github.io';

const cors = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'Authorization',
  'Access-Control-Allow-Methods': 'GET',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
};

export default {
  async fetch(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (url.pathname !== '/media') return new Response('Não encontrado', { status: 404 });
    let target;
    try { target = new URL(url.searchParams.get('u')); } catch { return new Response('URL inválida', { status: 400, headers: cors }); }
    if (target.protocol !== 'https:' || !target.hostname.endsWith('googleusercontent.com')) return new Response('URL não permitida', { status: 400, headers: cors });
    const auth = req.headers.get('Authorization');
    if (!auth?.startsWith('Bearer ')) return new Response('Sem token', { status: 401, headers: cors });
    const up = await fetch(target, { headers: { Authorization: auth } });
    const headers = new Headers(cors);
    for (const h of ['content-type', 'content-length']) if (up.headers.get(h)) headers.set(h, up.headers.get(h));
    headers.set('Cache-Control', 'private, no-store');
    return new Response(up.body, { status: up.status, headers });
  },
};
