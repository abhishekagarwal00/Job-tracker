import { esc, debounce, bus, STATUSES, LEVELS } from '../utils.js';
import { api } from '../api.js';

// Filter state is shared by the Board and the Search view so a search carries over between them.
export const filterState = { q: '', company: '', location: '', minScore: '', source: '', status: '', sort: 'score', locationScope: 'india', level: '' };

const SCOPE_KEY = 'jt.locationScope';
export const LOCATION_SCOPES = [
  ['india', 'India'],
  ['remote-india', 'Remote — India eligible'],
  ['worldwide', 'Worldwide'],
];
/** Location preference: the user's saved choice, else the server default (India). Called once at startup. */
export async function initFilterPrefs() {
  let def = 'india';
  try { def = (await api.config()).defaultLocationFilter || 'india'; } catch { /* keep India */ }
  let saved = null;
  try { saved = localStorage.getItem(SCOPE_KEY); } catch { /* storage may be blocked */ }
  filterState.locationScope = LOCATION_SCOPES.some(([k]) => k === saved) ? saved : def;
}
function saveScope() { try { localStorage.setItem(SCOPE_KEY, filterState.locationScope); } catch { /* ignore */ } }

/** board: jobs you are tracking (status other than "saved") are never hidden by location/experience filters. */
export function filtersToParams({ includeStatus = false, board = false } = {}) {
  const p = { q: filterState.q.trim(), company: filterState.company.trim(), location: filterState.location.trim(), minScore: filterState.minScore, source: filterState.source, sort: filterState.sort, locationScope: filterState.locationScope, level: filterState.level };
  if (includeStatus) p.status = filterState.status;
  if (board) p.includeTracked = '1';
  return p;
}

export const hasActiveFilters = (includeStatus = false) =>
  Boolean(filterState.locationScope !== 'worldwide' || filterState.level || filterState.q.trim() || filterState.company.trim() || filterState.location.trim() || filterState.minScore || filterState.source || (includeStatus && filterState.status));

let facetsCache = null;
bus.on('jobs:changed', () => { facetsCache = null; });
async function getFacets() {
  if (!facetsCache) {
    try {
      facetsCache = await api.facets();
    } catch {
      facetsCache = { sources: [], companies: [], locations: [] };
    }
  }
  return facetsCache;
}

const SORTS = [
  ['score', 'Best match'],
  ['posted', 'Newest posted'],
  ['created', 'Recently added'],
  ['company', 'Company A–Z'],
];
const MIN_SCORES = [['', 'Any match'], ['30', '30% or more'], ['50', '50% or more'], ['60', '60% or more'], ['80', '80% or more']];

const opt = (value, label, current) => `<option value="${esc(value)}"${String(current) === String(value) ? ' selected' : ''}>${esc(label)}</option>`;

/** Renders the filter bar into `container`; calls onChange() (debounced for typing) when anything changes. */
export async function mountFilters(container, { showStatus = false, onChange }) {
  const facets = await getFacets();
  container.className = 'filters card';
  container.innerHTML = `
    <div class="field"><label for="f-q">Search job title</label>
      <input id="f-q" type="search" placeholder="e.g. backend engineer" value="${esc(filterState.q)}" autocomplete="off" /></div>
    <div class="field"><label for="f-scope">Location</label>
      <select id="f-scope" title="India: jobs located in India. Remote — India eligible: remote jobs that explicitly name India. Worldwide: everything.">${LOCATION_SCOPES.map(([v, l]) => opt(v, l, filterState.locationScope)).join('')}</select></div>
    <div class="field"><label for="f-level">Experience</label>
      <select id="f-level">${opt('', 'Any level', filterState.level)}${opt('any', 'Any fresher-friendly label', filterState.level)}${LEVELS.map((l) => opt(l.key, l.label, filterState.level)).join('')}</select></div>
    <div class="field"><label for="f-company">Company</label>
      <input id="f-company" type="text" list="dl-company" placeholder="Any" value="${esc(filterState.company)}" autocomplete="off" />
      <datalist id="dl-company">${facets.companies.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist></div>
    <div class="field"><label for="f-location">City / place contains</label>
      <input id="f-location" type="text" list="dl-location" placeholder="Any" value="${esc(filterState.location)}" autocomplete="off" />
      <datalist id="dl-location">${facets.locations.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist></div>
    <div class="field"><label for="f-min">Resume match</label>
      <select id="f-min">${MIN_SCORES.map(([v, l]) => opt(v, l, filterState.minScore)).join('')}</select></div>
    ${showStatus ? `<div class="field"><label for="f-status">Status</label>
      <select id="f-status">${opt('', 'All statuses', filterState.status)}${STATUSES.map((s) => opt(s.key, s.label, filterState.status)).join('')}</select></div>` : ''}
    <div class="field"><label for="f-source">Source</label>
      <select id="f-source">${opt('', 'All sources', filterState.source)}${facets.sources.map((s) => opt(s, s, filterState.source)).join('')}</select></div>
    <div class="field"><label for="f-sort">Sort by</label>
      <select id="f-sort">${SORTS.map(([v, l]) => opt(v, l, filterState.sort)).join('')}</select></div>
    <button class="btn" id="f-reset" type="button">Reset</button>`;

  const typing = debounce(onChange, 300);
  const bind = (id, key, immediate) => {
    const el = container.querySelector(id);
    if (!el) return;
    el.addEventListener(immediate ? 'change' : 'input', () => {
      filterState[key] = el.value;
      if (key === 'locationScope') saveScope();
      (immediate ? onChange : typing)();
    });
  };
  bind('#f-q', 'q'); bind('#f-company', 'company'); bind('#f-location', 'location');
  bind('#f-scope', 'locationScope', true); bind('#f-level', 'level', true); bind('#f-min', 'minScore', true); bind('#f-status', 'status', true); bind('#f-source', 'source', true); bind('#f-sort', 'sort', true);

  container.querySelector('#f-reset').addEventListener('click', () => {
    // Reset clears the search filters; the Location choice is a saved preference and stays.
    Object.assign(filterState, { q: '', company: '', location: '', minScore: '', source: '', status: '', sort: 'score', level: '' });
    mountFilters(container, { showStatus, onChange });
    onChange();
  });
}

/** One-line, honest explanation of what the Location filter is showing and hiding. */
export async function renderLocationHint(el, { board = false, onChange } = {}) {
  let s;
  try { s = await api.locationSummary(); } catch { el.innerHTML = ''; return; }
  const sc = filterState.locationScope;
  const bs = s.byScope || {};
  const elsewhere = (bs['other-location'] || 0) + (bs['remote-restricted'] || 0);
  const unclear = (bs.unknown || 0) + (bs['remote-unspecified'] || 0);
  let msg;
  if (sc === 'india') {
    msg = `Showing jobs located in India (${s.india} of ${s.total}). Hidden: ${elsewhere} elsewhere, ${bs['worldwide-remote'] || 0} worldwide-remote, ${unclear} with no stated location.`;
  } else if (sc === 'remote-india') {
    msg = `Showing remote jobs that explicitly name India (${s.remoteIndia}). ${bs['worldwide-remote'] || 0} "worldwide" remote jobs are not included, since India eligibility isn't confirmed.`;
  } else {
    msg = `Showing all ${s.total} jobs. India: ${s.india} · Remote, India named: ${s.remoteIndia} · Worldwide remote: ${bs['worldwide-remote'] || 0} · No location stated: ${unclear}.`;
  }
  if (board) msg += ' Jobs you are tracking are always shown.';
  const showAll = sc !== 'worldwide';
  el.innerHTML = `<div class="results-meta loc-hint"><span>${esc(msg)}</span>${showAll ? '<button class="btn btn-sm" id="hint-all" type="button">Show worldwide</button>' : ''}</div>`;
  el.querySelector('#hint-all')?.addEventListener('click', () => {
    filterState.locationScope = 'worldwide';
    saveScope();
    const sel = document.getElementById('f-scope');
    if (sel) sel.value = 'worldwide';
    onChange?.();
  });
}
