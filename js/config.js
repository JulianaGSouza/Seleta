// Configuração do Seleta.
// Preencha o Client ID do OAuth (Google Cloud Console → APIs e serviços → Credenciais).
// Também é possível colar o Client ID na própria tela inicial do app (fica salvo neste aparelho).
export const CONFIG = {
  GOOGLE_CLIENT_ID: '977602566350-tdsn7gl7s2l72padkk67h96neeguf0np.apps.googleusercontent.com',

  // Opcional: chave de API (restrita ao seu domínio) para escolher uma pasta EXISTENTE do Drive
  // com o seletor do Google. Sem ela, o app só cria pastas novas.
  GOOGLE_API_KEY: '',

  // As URLs de mídia do Google Fotos exigem o cabeçalho Authorization e não liberam CORS,
  // então o navegador busca miniaturas e originais através deste proxy (que não guarda nada).
  // '/api/media' funciona com o server.js deste projeto. Se usar o proxy-worker.js na
  // Cloudflare, coloque aqui a URL completa, ex.: 'https://seleta-proxy.seunome.workers.dev/media'.
  MEDIA_PROXY: '/api/media',
};

export function getClientId() {
  return localStorage.getItem('seleta:clientId') || CONFIG.GOOGLE_CLIENT_ID;
}
export function setClientId(id) {
  if (id) localStorage.setItem('seleta:clientId', id.trim());
  else localStorage.removeItem('seleta:clientId');
}
