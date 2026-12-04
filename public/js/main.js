import { api } from './api.js';
import { bus, esc, timeAgo, toast } from './utils.js';
import './views/drawer.js';
import { initFilterPrefs } from './views/filters.js';

const ROUTES = {
  overview: { title: 'Overview', load: () => import('./views/overview.js') },
  board: { title: 'Board', load: () => import('./views/board.js') },
  jobs: { title: 'Search jobs', load: () => import('./views/jobsList.js') },
  resumes: { title: 'Resumes', load: () => import('./views/resumes.js') },
};
const main = document.getElementById('main');
let cleanup = null;
let renderToken = 0;

async function route() {
  const name = (location.hash.match(/^#\/(\w+)/) || [])[1];
  const key = ROUTES[name] ? name : 'overview';
  const token = ++renderToken;
  cleanup?.();
  cleanup = null;

  document.getElementById('pageTitle').textContent = ROUTES[key].title;
  document.title = `${ROUTES[key].title} · Job Tracker`;
  document.querySelectorAll('#nav a').forEach((a) => {
    const on = a.dataset.route === key;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });

  main.innerHTML = '<div class="loading-block">Loading…</div>';
  try {
    const mod = await ROUTES[key].load();
    if (token !== renderToken) return;
    main.innerHTML = '';
    const dispose = await mod.mount(main);
    if (token !== renderToken) dispose?.(); else cleanup = dispose;
  } catch (err) {
    main.innerHTML = `<div class="empty-state card"><h3>Could not load this page</h3><p>${esc(err.message)}</p></div>`;
  }
}

// ---- Active resume label (sidebar) ----
async function refreshActiveResume(data) {
  try {
    const { resumes, activeResumeId } = data || (await api.resumes());
    const active = resumes.find((r) => r._id === activeResumeId);
    document.getElementById('activeResumeLabel').textContent = active ? active.name : 'None — add one';
  } catch {
    document.getElementById('activeResumeLabel').textContent = 'Unavailable';
  }
}

// ---- Fetch status + button ----
let pollTimer = null;
async function refreshFetchStatus() {
  const el = document.getElementById('fetchStatus');
  try {
    const s = await api.sources();
    const failing = s.sources.filter((x) => x.state === 'error');
    el.textContent = s.running ? 'Fetching…' : s.lastSuccessfulFetchAt ? `Last fetched ${timeAgo(s.lastSuccessfulFetchAt)}` : 'Not fetched yet';
    el.title = failing.length ? `Source errors: ${failing.map((f) => `${f.label}: ${f.lastError}`).join(' | ')}` : '';
    if (failing.length && !s.running) el.textContent += ` · ${failing.length} source${failing.length > 1 ? 's' : ''} failing`;
    clearTimeout(pollTimer);
    if (s.running) pollTimer = setTimeout(refreshFetchStatus, 4000);
  } catch {
    el.textContent = 'Server unavailable';
  }
}

document.getElementById('fetchBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
  try {
    const r = await api.triggerFetch();
    const failed = (r.sources || []).filter((s) => !s.ok);
    if (failed.length) toast(`Fetched with errors — ${failed.map((f) => `${f.source}: ${f.error}`).join('; ')}. ${r.inserted} new jobs.`, 'error', 8000);
    else toast(`Fetched ${r.fetched} postings: ${r.inserted} new, ${r.updated} updated.`, 'success');
  } catch (err) {
    if (err.body?.sources) toast(`All job sources failed: ${err.body.sources.map((s) => `${s.source}: ${s.error}`).join('; ')}`, 'error', 9000);
    else toast(err.message, 'error', 7000);
  } finally {
    btn.removeAttribute('aria-busy'); btn.disabled = false;
    bus.emit('jobs:changed');
    refreshFetchStatus();
  }
});

bus.on('resume:changed', (data) => refreshActiveResume(data));
bus.on('jobs:changed', () => { refreshActiveResume(); });
window.addEventListener('hashchange', () => { route(); refreshFetchStatus(); });

refreshActiveResume();
refreshFetchStatus();
initFilterPrefs().finally(route);
