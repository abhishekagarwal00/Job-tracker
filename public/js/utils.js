// Small, dependency-free helpers shared by every view.

export const STATUSES = [
  { key: 'saved', label: 'Saved' },
  { key: 'applied', label: 'Applied' },
  { key: 'interview', label: 'Interview' },
  { key: 'offer', label: 'Offer' },
  { key: 'rejected', label: 'Rejected' },
];
export const STATUS_LABEL = Object.fromEntries(STATUSES.map((s) => [s.key, s.label]));
// One-click "move forward" transitions used on cards.
export const NEXT_STATUS = { saved: 'applied', applied: 'interview', interview: 'offer' };

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes text for safe insertion into HTML (text nodes and quoted attributes). */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Only http(s) links are ever rendered as hrefs. */
export function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '#';
  } catch {
    return '#';
  }
}

export function fmtDate(iso, withYear = true) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** "5 min ago", "3 d ago", ... */
export function timeAgo(iso, now = Date.now()) {
  if (!iso) return 'never';
  const sec = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (sec < 45) return 'just now';
  const units = [['min', 60], ['h', 3600], ['d', 86400], ['wk', 604800], ['mo', 2592000]];
  let label = `${Math.max(1, Math.round(sec / 60))} min`;
  for (const [name, size] of units) if (sec >= size) label = `${Math.round(sec / size)} ${name}`;
  return `${label} ago`;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** Converts a date input value (YYYY-MM-DD) <-> ISO, in local-date terms. */
export const toDateInput = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');
export const fromDateInput = (v) => (v ? new Date(`${v}T12:00:00`).toISOString() : null);

// ---- Match score presentation (thresholds unchanged from the original app) ----
export function scoreClass(score) {
  if (score === null || score === undefined) return 'none';
  if (score >= 60) return 'high';
  if (score >= 30) return 'mid';
  return 'low';
}
export function scoreBadge(job) {
  const cls = scoreClass(job.matchScore);
  const label = cls === 'none' ? 'No resume' : `${job.matchScore}% match`;
  const tip = cls === 'none'
    ? 'Add or activate a resume to score jobs.'
    : 'Text-similarity score against your active resume. It is not a hiring probability.';
  return `<span class="badge badge-${cls}" title="${esc(tip)}">${esc(label)}</span>`;
}
export function methodLabel(method) {
  if (method === 'embeddings') return 'Semantic embeddings (all-MiniLM-L6-v2) blended with skill overlap';
  if (method === 'keywords') return 'Word-overlap fallback blended with skill overlap (embedding model was unavailable)';
  return 'Not scored';
}

// ---- Tiny event bus so the drawer can tell the current view to refresh ----
const listeners = new Map();
export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt).delete(fn);
  },
  emit(evt, payload) {
    (listeners.get(evt) || []).forEach((fn) => fn(payload));
  },
};

// ---- Toasts ----
export function toast(message, type = 'info', ms = 4500) {
  const host = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** Replaces a container's content with HTML built from escaped parts. */
export function setHtml(container, html) {
  container.innerHTML = html;
  return container;
}

export function emptyState(title, text, actionHtml = '') {
  return `<div class="empty-state card"><h3>${esc(title)}</h3><p>${esc(text)}</p>${actionHtml}</div>`;
}
export function errorState(message) {
  return `<div class="empty-state card"><h3>Something went wrong</h3><p>${esc(message)}</p><button class="btn" data-retry type="button">Try again</button></div>`;
}

// ---- Location + experience presentation ----
export const LEVELS = [
  { key: 'fresher', label: 'Fresher' },
  { key: 'entry-level', label: 'Entry-level' },
  { key: 'graduate-trainee', label: 'Graduate Engineer Trainee' },
  { key: 'software-developer-intern', label: 'Software Developer Intern' },
  { key: 'sde-intern', label: 'SDE Intern' },
  { key: 'junior-developer', label: 'Junior Software Developer' },
  { key: 'associate-engineer', label: 'Associate Software Engineer' },
];
const LEVEL_LABEL = Object.fromEntries(LEVELS.map((l) => [l.key, l.label]));
const SCOPE_INFO = {
  india: { label: 'India', cls: 'good' },
  'india-remote': { label: 'Remote · India', cls: 'good' },
  'worldwide-remote': { label: 'Worldwide remote', cls: 'warn' },
  'remote-restricted': { label: 'Remote · other regions', cls: 'none' },
  'remote-unspecified': { label: 'Remote · region not stated', cls: 'none' },
  'other-location': { label: 'Outside India', cls: 'none' },
  unknown: { label: 'Location not stated', cls: 'none' },
};
const SCOPE_TIP = {
  'worldwide-remote': 'Says Worldwide/Anywhere. India eligibility is not confirmed.',
  'remote-unspecified': 'Marked remote but no region is given, so India eligibility is unknown.',
  unknown: 'The source gave no location for this posting.',
};
export function locationChip(job) {
  const info = SCOPE_INFO[job.locationScope] || SCOPE_INFO.unknown;
  const label = job.locationScope === 'india' && job.locationCity ? `India · ${job.locationCity}` : info.label;
  return `<span class="loc-chip loc-${info.cls}" title="${esc(job.locationEvidence || SCOPE_TIP[job.locationScope] || '')}">${esc(label)}</span>`;
}
export function levelChips(job) {
  return (job.levels || []).map((k) => `<span class="lvl-chip" title="${esc((job.levelEvidence || []).find((e) => e.startsWith(LEVEL_LABEL[k] || '')) || '')}">${esc(LEVEL_LABEL[k] || k)}</span>`).join('');
}
