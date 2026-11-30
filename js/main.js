import { h, icon, toast, confirmDialog, promptDialog, fmtInt } from './ui.js';
import { getClientId, setClientId } from './config.js';
import { signIn, signOut, isSignedIn, onAuthChange, preloadAuth, AuthError, wasSignedInBefore } from './auth.js';
import { newProject, loadLocal, listLocal, pullAll, pullProject, stats, mutate, onSyncStatus, flushAll, deleteProject, syncNow } from './store.js';
import { hasFreshAccess, accessMinutesLeft, NeedsReconnect } from './photos.js';
import { trimCache } from './thumbs.js';
import { demoRecords } from './demo.js';
import { openImporter, resumePendingImport } from './importer.js';
import { renderSwipe } from './swipe.js';
import { renderReview } from './review.js';
import { renderCompare } from './compare.js';
import { renderExport } from './exporter.js';

const app = document.getElementById('app');
let cleanup = null;

// ---------- Tema ----------
function applyTheme() {
  const t = localStorage.getItem('seleta:theme') || 'auto';
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
function toggleTheme() {
  const dark = document.documentElement.dataset.theme === 'dark';
  localStorage.setItem('seleta:theme', dark ? 'light' : 'dark');
  applyTheme();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

// ---------- Indicador de salvamento ----------
function syncBadge() {
  const el = h('span', { class: 'sync', title: '' });
  const off = onSyncStatus((s) => {
    const map = {
      idle: ['cloud', ''], pending: ['cloud', 'Salvando…'], syncing: ['cloud', 'Salvando…'],
      saved: ['cloud', s.local ? 'Salvo neste aparelho' : 'Salvo'], offline: ['cloudOff', 'Sem internet — salvo no aparelho'],
      'offline-auth': ['cloudOff', 'Salvo no aparelho'], error: ['cloudOff', 'Não salvou na nuvem'],
    };
    const [ic, txt] = map[s.state] || map.idle;
    el.replaceChildren(icon(ic), h('span', { class: 'sync-text' }, txt));
    el.dataset.state = s.state;
    el.title = s.msg || txt;
  });
  el._off = off;
  return el;
}

function topbar({ back, title, right = [] }) {
  const badge = syncBadge();
  const bar = h('header', { class: 'topbar' },
    back ? h('a', { class: 'icon-btn', href: back, 'aria-label': 'Voltar' }, icon('back')) : h('span', { class: 'brand' }, 'Seleta'),
    title ? h('h1', { class: 'title' }, title) : h('span', { class: 'spacer' }),
    badge, ...right);
  bar._cleanup = () => badge._off();
  return bar;
}

function authBanner(project) {
  if (project?.demo || isSignedIn()) return null;
  return h('div', { class: 'banner' },
    h('p', {}, wasSignedInBefore() ? 'Sua sessão com o Google terminou. Entre de novo para ver as fotos e salvar na nuvem.' : 'Entre com sua conta Google para ver as fotos e salvar o progresso na nuvem.'),
    h('button', { class: 'btn primary', onclick: doSignIn }, 'Entrar com Google'));
}

async function doSignIn() {
  try { await signIn(); toast('Conectado.'); route(); }
  catch (e) { toast(e.message, { ms: 6000 }); }
}

// ---------- Início ----------
function renderHome() {
  const bar = topbar({ right: [h('button', { class: 'icon-btn', 'aria-label': 'Mudar tema', onclick: toggleTheme }, icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'))] });
  const list = h('div', { class: 'project-list' });
  const draw = (projects) => {
    list.replaceChildren(...(projects.length ? projects.map(projectCard) : [h('p', { class: 'muted center pad' }, 'Nenhum projeto ainda. Crie o primeiro abaixo.')]));
  };
  draw(listLocal());
  if (isSignedIn()) pullAll().then(draw);

  const clientId = getClientId();
  const setup = !clientId && h('section', { class: 'card setup' },
    h('h2', {}, 'Configurar acesso ao Google'),
    h('p', { class: 'muted' }, 'Cole o Client ID do OAuth criado no Google Cloud (veja o LEIA-ME). Ele fica salvo só neste aparelho.'),
    h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const v = e.target.cid.value.trim(); if (v) { setClientId(v); preloadAuth(); route(); } } },
      h('input', { class: 'input', name: 'cid', placeholder: '1234…apps.googleusercontent.com', 'aria-label': 'Client ID' }),
      h('button', { class: 'btn primary' }, 'Salvar')));

  const account = clientId && h('div', { class: 'account' },
    isSignedIn()
      ? [h('span', { class: 'muted' }, 'Conectado ao Google'), h('button', { class: 'btn ghost small', onclick: () => { signOut(); route(); } }, 'Sair')]
      : h('button', { class: 'btn primary', onclick: doSignIn }, 'Entrar com Google'));

  app.replaceChildren(bar, h('main', { class: 'page' },
    h('section', { class: 'hero' },
      h('h1', {}, 'Escolha as melhores fotos, com calma.'),
      h('p', { class: 'muted' }, 'Separe em etapas, pause quando quiser e continue de onde parou — no celular ou no computador.')),
    setup, account,
    h('h2', { class: 'section-title' }, 'Seus projetos'),
    list,
    h('div', { class: 'stack' },
      h('button', { class: 'btn primary big', onclick: createProject, disabled: !clientId || !isSignedIn() }, icon('plus'), 'Novo projeto'),
      h('button', { class: 'btn ghost', onclick: createDemo }, 'Experimentar sem conta (30 fotos de demonstração)'))));
  return () => bar._cleanup();
}

function projectCard(p) {
  const s = stats(p);
  const pct = s.total ? Math.round((s.final / s.total) * 100) : 0;
  return h('a', { class: 'project-card', href: `#/p/${p.id}` },
    h('div', { class: 'pc-main' },
      h('strong', {}, p.name, p.demo ? h('span', { class: 'tag' }, 'demo') : null),
      h('span', { class: 'muted' }, s.total ? `${fmtInt(s.total)} fotos · ${fmtInt(s.final)} escolhidas` : 'Sem fotos ainda')),
    h('div', { class: 'ring', style: { '--p': pct } }, h('span', {}, pct + '%')));
}

async function createProject() {
  const name = await promptDialog({ title: 'Novo projeto', label: 'Nome do álbum', placeholder: 'Ex.: Viagem Roma 2026', ok: 'Criar' });
  if (!name) return;
  const p = newProject(name);
  syncNow(p).catch(() => {});
  location.hash = `#/p/${p.id}`;
}
function createDemo() {
  const p = newProject('Demonstração', { demo: true });
  mutate(p, () => { for (const r of demoRecords()) p.items[r.id] = r; });
  location.hash = `#/p/${p.id}`;
}

// ---------- Projeto ----------
function accessBanner(p, onReconnect) {
  if (p.demo || !isSignedIn() || !Object.keys(p.items).length) return null;
  if (hasFreshAccess(p.id)) {
    const m = accessMinutesLeft(p.id);
    return m < 10 ? h('p', { class: 'note' }, `O acesso às fotos vence em ${m} min. Se vencer, o app pede para selecionar de novo — suas decisões ficam salvas.`) : null;
  }
  return h('div', { class: 'banner soft' },
    h('p', {}, 'Para ver fotos que ainda não estão no aparelho, selecione as mesmas fotos de novo no Google Fotos. O app reconhece cada uma e mantém suas decisões.'),
    h('button', { class: 'btn', onclick: onReconnect }, 'Reconectar fotos'));
}

async function renderProject(p) {
  const s = stats(p);
  const reconnect = () => openImporter(p, { reconnect: true, onDone: route });
  const more = h('button', { class: 'icon-btn', 'aria-label': 'Mais opções', onclick: () => projectMenu(p) }, icon('more'));
  const bar = topbar({ back: '#/', title: p.name, right: [more] });
  const empty = !s.total;
  const step = (href, ic, title, sub, disabled, primary) =>
    h(disabled ? 'div' : 'a', { class: 'step' + (disabled ? ' disabled' : '') + (primary ? ' primary' : ''), href: disabled ? null : href },
      h('span', { class: 'step-ic' }, icon(ic)), h('span', { class: 'step-txt' }, h('strong', {}, title), h('span', {}, sub)));

  const nextSwipe = s.decided < s.total;
  app.replaceChildren(bar, h('main', { class: 'page' },
    authBanner(p),
    accessBanner(p, reconnect),
    empty
      ? h('section', { class: 'card center' },
          h('h2', {}, 'Comece trazendo as fotos'),
          h('p', { class: 'muted' }, 'Escolha as fotos no Google Fotos — pode abrir um álbum e selecionar todas. Nada é apagado nem alterado lá.'),
          h('button', { class: 'btn primary big', disabled: !isSignedIn(), onclick: () => openImporter(p, { onDone: route }) }, icon('photos'), 'Escolher no Google Fotos'))
      : h('section', { class: 'summary' },
          h('div', { class: 'stat' }, h('b', {}, fmtInt(s.total)), h('span', {}, 'fotos')),
          h('div', { class: 'stat' }, h('b', {}, fmtInt(s.total - s.kept)), h('span', {}, 'descartadas')),
          h('div', { class: 'stat' }, h('b', {}, fmtInt(s.final)), h('span', {}, 'escolhidas'))),
    !empty && h('nav', { class: 'steps' },
      step(`#/p/${p.id}/compare`, 'compare', 'Comparar parecidas', s.kept > 1 ? 'Escolha as melhores de cada sequência' : 'Precisa de pelo menos 2 fotos', s.kept < 2, s.kept > 1),
      step(`#/p/${p.id}/swipe`, 'swipe', 'Pré-seleção (opcional)', s.decided ? (nextSwipe ? `Tirar mais algumas · faltam ${fmtInt(s.total - s.decided)}` : 'Concluída · ver de novo') : 'Todas já estão na seleção. Passe por elas só se quiser tirar algumas', false, false),
      step(`#/p/${p.id}/review`, 'grid', 'Revisar', 'Ver mantidas e descartadas, mudar de ideia', false),
      step(`#/p/${p.id}/export`, 'upload', 'Exportar para o Drive', s.final ? `${fmtInt(s.final)} fotos em qualidade original` : 'Escolha fotos primeiro', !s.final)),
    !empty && h('button', { class: 'btn ghost', disabled: !isSignedIn() || p.demo, onclick: () => openImporter(p, { onDone: route }) }, icon('plus'), 'Adicionar mais fotos')));
  // se o app foi recarregado enquanto você estava no Google Fotos, continua a seleção
  resumePendingImport(p, route);
  return () => bar._cleanup();
}

async function projectMenu(p) {
  const close = () => wrap.remove();
  const item = (label, fn, cls = '') => h('button', { class: 'menu-item ' + cls, onclick: () => { close(); fn(); } }, label);
  const wrap = h('div', { class: 'dialog-wrap', onclick: (e) => e.target === wrap && close() },
    h('div', { class: 'dialog sheet' },
      item('Renomear projeto', async () => {
        const n = await promptDialog({ title: 'Renomear', value: p.name });
        if (n) { mutate(p, () => { p.name = n; p.nameT = Date.now(); }); route(); }
      }),
      !p.demo && item('Reconectar fotos (selecionar de novo)', () => openImporter(p, { reconnect: true, onDone: route })),
      item('Excluir projeto', async () => {
        if (await confirmDialog({ title: 'Excluir projeto?', text: 'Isso apaga só as decisões deste projeto. As fotos no Google Fotos e os arquivos já exportados no Drive não são afetados.', ok: 'Excluir', danger: true })) {
          await deleteProject(p); location.hash = '#/';
        }
      }, 'danger'),
      item('Cancelar', () => {}, 'muted')));
  document.getElementById('overlay-root').append(wrap);
}

// ---------- Roteador ----------
async function route() {
  cleanup?.(); cleanup = null;
  document.getElementById('overlay-root').replaceChildren();
  document.body.classList.remove('immersive');
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] !== 'p' || !parts[1]) { cleanup = renderHome(); return; }
  let p = loadLocal(parts[1]);
  if (!p) { toast('Projeto não encontrado.'); location.hash = '#/'; return; }
  p = await pullProject(p);
  const ctx = { project: p, rerender: route, signIn: doSignIn, reconnect: () => openImporter(p, { reconnect: true, onDone: route }) };
  const view = parts[2];
  const renderers = { swipe: renderSwipe, review: renderReview, compare: renderCompare, export: renderExport };
  if (renderers[view]) {
    const bar = topbar({ back: `#/p/${p.id}`, title: { swipe: 'Pré-seleção', review: 'Revisar', compare: 'Comparar parecidas', export: 'Exportar' }[view] });
    const main = h('main', { class: 'page ' + view });
    app.replaceChildren(bar, authBanner(p) || '', main);
    const c = renderers[view](main, ctx);
    cleanup = () => { bar._cleanup(); c?.(); };
  } else cleanup = await renderProject(p);
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
window.addEventListener('online', () => { const id = location.hash.split('/')[2]; const p = id && loadLocal(id); if (p) syncNow(p).catch(() => {}); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });
window.addEventListener('pagehide', flushAll);
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason instanceof AuthError) toast('Entre de novo com o Google para continuar.', { action: 'Entrar', onAction: doSignIn, ms: 8000 });
  else if (e.reason instanceof NeedsReconnect) toast(e.reason.message, { ms: 6000 });
});
onAuthChange(() => {});

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
preloadAuth();
trimCache();
route();
