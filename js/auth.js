// Login com Google (Google Identity Services, fluxo de token no navegador).
// Escopos mínimos: Picker do Google Fotos + arquivos do Drive criados/abertos pelo app.
import { getClientId } from './config.js';

export const SCOPES = [
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
  'https://www.googleapis.com/auth/drive.file',
];

const TOKEN_KEY = 'seleta:token';
let tokenClient = null;
let gisPromise = null;
const listeners = new Set();

export class AuthError extends Error {
  constructor(msg = 'Sua sessão com o Google expirou.') { super(msg); this.name = 'AuthError'; }
}

export function onAuthChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { listeners.forEach((fn) => fn(isSignedIn())); }

function readToken() {
  try {
    const t = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
    if (t && t.exp > Date.now() + 30_000) return t;
  } catch {}
  return null;
}

export function isSignedIn() { return !!readToken(); }
export function wasSignedInBefore() { return localStorage.getItem('seleta:hadLogin') === '1'; }

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisPromise = null; reject(new Error('Não foi possível carregar o login do Google. Verifique a conexão.')); };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

// Pré-carrega o script para que o clique em "Entrar" abra a janela na hora (evita bloqueio de pop-up).
export function preloadAuth() { if (getClientId()) loadGis().catch(() => {}); }

// Precisa ser chamado a partir de um clique do usuário.
export async function signIn() {
  const clientId = getClientId();
  if (!clientId) throw new Error('Falta configurar o Client ID do Google.');
  await loadGis();
  return new Promise((resolve, reject) => {
    if (!tokenClient || tokenClient._cid !== clientId) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES.join(' '),
        callback: () => {},
      });
      tokenClient._cid = clientId;
    }
    tokenClient.callback = (resp) => {
      if (resp.error) return reject(new Error(resp.error_description || resp.error));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, ...SCOPES)) {
        return reject(new Error('Para funcionar, o app precisa das duas permissões: escolher fotos e salvar arquivos no Drive.'));
      }
      const t = { access: resp.access_token, exp: Date.now() + (Number(resp.expires_in) || 3600) * 1000 };
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify(t));
      localStorage.setItem('seleta:hadLogin', '1');
      emit();
      resolve(t.access);
    };
    tokenClient.error_callback = (err) => reject(new Error(err?.type === 'popup_closed' ? 'A janela de login foi fechada.' : 'Não foi possível entrar com o Google.'));
    tokenClient.requestAccessToken({ prompt: wasSignedInBefore() ? '' : 'consent' });
  });
}

export function signOut() {
  const t = readToken();
  if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.access, () => {});
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem('seleta:hadLogin');
  emit();
}

export function getToken() {
  const t = readToken();
  if (!t) throw new AuthError();
  return t.access;
}

// fetch autenticado nas APIs do Google. Em 401, encerra a sessão local e lança AuthError.
export async function gfetch(url, opts = {}) {
  const headers = new Headers(opts.headers || {});
  headers.set('Authorization', 'Bearer ' + getToken());
  const res = await fetch(url, { ...opts, headers });
  if (res.status === 401) {
    sessionStorage.removeItem(TOKEN_KEY);
    emit();
    throw new AuthError();
  }
  return res;
}

export async function gjson(url, opts = {}) {
  const res = await gfetch(url, opts);
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch {}
    const e = new Error(`Erro ${res.status} do Google${detail ? ': ' + detail : ''}`);
    e.status = res.status;
    throw e;
  }
  return res.status === 204 ? null : res.json();
}
