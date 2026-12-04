import { api } from '../api.js';
import { esc, safeUrl, fmtDate, locationChip, levelChips, STATUSES, STATUS_LABEL, scoreClass, scoreBadge, methodLabel, toDateInput, fromDateInput, bus, toast } from '../utils.js';

const drawer = document.getElementById('drawer');
const backdrop = document.getElementById('drawerBackdrop');
let current = null; // { job, status, dirty }
let lastFocus = null;

export function closeDrawer(force = false) {
  if (!force && current && isDirty() && !window.confirm('Discard your unsaved changes?')) return;
  drawer.classList.remove('open');
  backdrop.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  current = null;
  lastFocus?.focus?.();
}

function isDirty() {
  if (!current) return false;
  const { job } = current;
  const notes = drawer.querySelector('#d-notes')?.value ?? job.notes;
  const follow = drawer.querySelector('#d-follow')?.value ?? toDateInput(job.followUpAt);
  return current.status !== job.status || notes !== (job.notes || '') || follow !== toDateInput(job.followUpAt);
}

export async function openJobDrawer(id) {
  lastFocus = document.activeElement;
  drawer.innerHTML = `<div class="drawer-body"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div>`;
  open();
  try {
    const job = await api.getJob(id);
    current = { job, status: job.status };
    render();
    loadMatch(job._id);
  } catch (err) {
    drawer.innerHTML = `<div class="drawer-head"><h2>Could not load job</h2><button class="icon-btn" data-close aria-label="Close">&times;</button></div>
      <div class="drawer-body"><p class="banner banner-error">${esc(err.message)}</p></div>`;
    drawer.querySelector('[data-close]').onclick = () => closeDrawer(true);
  }
}

function open() {
  drawer.classList.add('open');
  backdrop.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  drawer.focus?.();
}

function render() {
  const { job } = current;
  drawer.innerHTML = `
    <div class="drawer-head">
      <div>
        <h2>${esc(job.title)}</h2>
        <div class="drawer-sub">${esc(job.company)} · ${esc(job.location || 'Location not specified')}${job.remote && !/remote/i.test(job.location || '') ? ' · Remote' : ''}</div>
        <div class="job-meta">
          <span>${esc(job.source)}</span>
          ${job.postedAt ? `<span>Posted ${esc(fmtDate(job.postedAt))}</span>` : ''}
          ${job.appliedAt ? `<span>Applied ${esc(fmtDate(job.appliedAt))}</span>` : ''}
        </div>
      </div>
      <button class="icon-btn" data-close aria-label="Close job details">&times;</button>
    </div>

    <div class="drawer-body">
      <section>
        <div class="section-title">Status</div>
        <div class="segmented" id="d-status" role="group" aria-label="Application status">
          ${STATUSES.map((s) => `<button type="button" data-status="${s.key}" aria-pressed="${s.key === current.status}">${s.label}</button>`).join('')}
        </div>
      </section>

      <section class="two-col">
        <div class="field"><label for="d-follow">Follow-up date</label>
          <input id="d-follow" type="date" value="${esc(toDateInput(job.followUpAt))}" />
          <span class="hint">Highlighted on the board when it is due.</span></div>
        <div class="field"><span class="label-text">Resume match</span><div>${scoreBadge(job)}</div></div>
      </section>

      <section class="field">
        <label for="d-notes">Notes</label>
        <textarea id="d-notes" rows="4" maxlength="5000" placeholder="Contacts, interview prep, salary notes…">${esc(job.notes || '')}</textarea>
      </section>

      <section>
        <div class="section-title">Location &amp; experience level</div>
        <div class="chip-row">${locationChip(job)}${levelChips(job)}${(job.levels || []).length ? '' : '<span class="hint">No fresher/entry-level wording found in this posting.</span>'}</div>
        <p class="hint mt-8">${esc(job.locationEvidence || '')}</p>
        ${(job.levelEvidence || []).length ? `<ul class="explain-list">${job.levelEvidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
      </section>

      <section id="d-match"><div class="section-title">Why this score?</div><div class="skeleton skeleton-card"></div></section>

      <section>
        <div class="section-title">Job description</div>
        ${job.description ? `<div class="desc">${esc(job.description.slice(0, 6000))}${job.description.length > 6000 ? '\n\n… (truncated — open the posting for the full text)' : ''}</div>` : '<p class="hint">This posting has no description text.</p>'}
        ${job.tags?.length ? `<div class="chip-row" id="d-tags">${job.tags.slice(0, 15).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}
      </section>
    </div>

    <div class="drawer-foot">
      <button class="btn btn-danger" id="d-delete" type="button">Remove</button>
      <div class="topbar-actions">
        <a class="btn" href="${esc(safeUrl(job.url))}" target="_blank" rel="noopener noreferrer">Open posting ↗</a>
        <button class="btn btn-primary" id="d-save" type="button">Save changes</button>
      </div>
    </div>`;

  drawer.querySelector('[data-close]').onclick = () => closeDrawer();
  drawer.querySelectorAll('#d-status button').forEach((btn) => {
    btn.onclick = () => {
      current.status = btn.dataset.status;
      drawer.querySelectorAll('#d-status button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    };
  });
  drawer.querySelector('#d-save').onclick = save;
  drawer.querySelector('#d-delete').onclick = remove;
}

async function save() {
  const btn = drawer.querySelector('#d-save');
  const { job } = current;
  const patch = {};
  const notes = drawer.querySelector('#d-notes').value;
  const follow = drawer.querySelector('#d-follow').value;
  if (current.status !== job.status) patch.status = current.status;
  if (notes !== (job.notes || '')) patch.notes = notes;
  if (follow !== toDateInput(job.followUpAt)) patch.followUpAt = fromDateInput(follow);
  if (!Object.keys(patch).length) { closeDrawer(true); return; }

  btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
  try {
    await api.updateJob(job._id, patch);
    toast(patch.status ? `Moved to ${STATUS_LABEL[patch.status]}` : 'Changes saved', 'success');
    bus.emit('jobs:changed');
    closeDrawer(true);
  } catch (err) {
    toast(err.message, 'error');
    btn.removeAttribute('aria-busy'); btn.disabled = false;
  }
}

async function remove() {
  const { job } = current;
  if (!window.confirm(`Remove "${job.title}" from your tracker? It may reappear on the next fetch if the posting is still live.`)) return;
  try {
    await api.deleteJob(job._id);
    toast('Job removed', 'success');
    bus.emit('jobs:changed');
    closeDrawer(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadMatch(id) {
  const host = drawer.querySelector('#d-match');
  try {
    const m = await api.getMatch(id);
    if (!current || current.job._id !== id) return; // drawer moved on
    host.innerHTML = matchHtml(m);
    host.querySelectorAll('.meter > span').forEach((el) => { el.style.width = `${el.dataset.pct}%`; });
  } catch (err) {
    host.innerHTML = `<div class="section-title">Why this score?</div><p class="banner banner-error">${esc(err.message)}</p>`;
  }
}

function matchHtml(m) {
  if (!m.available) {
    return `<div class="section-title">Why this score?</div>
      <p class="banner banner-info">${esc(m.reason)} ${m.reason.includes('resume') ? '<a href="#/resumes" data-nav-close>Go to Resumes →</a>' : ''}</p>`;
  }
  const cls = scoreClass(m.score);
  const matched = m.matchedSkills.length
    ? m.matchedSkills.map((s) => `<span class="chip chip-match">${esc(s)}</span>`).join('')
    : '<span class="hint">No tracked skills overlap.</span>';
  const missing = m.missingSkills.length
    ? m.missingSkills.map((s) => `<span class="chip chip-miss">${esc(s)}</span>`).join('')
    : '<span class="hint">Every tracked skill in this posting also appears in your resume.</span>';
  return `
    <div class="section-title">Why this score?</div>
    <div class="match-hero">
      <div class="match-score ${cls}">${m.score}%</div>
      <div><strong>Resume match</strong> <span class="hint">vs. “${esc(m.resumeName || 'active resume')}”</span>
        <div class="hint">${esc(methodLabel(m.method))}</div></div>
    </div>
    ${m.components.map((c) => `
      <div class="component">
        <div class="component-top"><span>${esc(c.name)} <span class="hint">(${c.weight}% weight)</span></span><strong>${c.similarity}% → ${c.points} pts</strong></div>
        <div class="meter"><span data-pct="${c.similarity}"></span></div>
      </div>`).join('')}
    <ul class="explain-list">${m.explanation.slice(0, -1).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>

    <div class="section-title mt-16">Matched skills</div>
    <div class="chip-row">${matched}</div>
    <div class="section-title mt-14">In the posting but not found in your resume</div>
    <div class="chip-row">${missing}</div>
    <p class="hint">Only skills from the app’s tracked list are compared, so this is a hint — not a full skills audit.</p>

    ${m.jobKeywords.length ? `<div class="section-title mt-14">Frequent terms in this posting</div>
      <div class="chip-row">${m.jobKeywords.map((k) => `<span class="kw ${k.inResume ? 'in' : ''}" title="${k.inResume ? 'Also in your resume' : 'Not found in your resume'}">${esc(k.term)}${k.inResume ? ' ✓' : ''}</span>`).join('')}</div>` : ''}
    <p class="disclaimer mt-14">${esc(m.explanation[m.explanation.length - 1])}</p>`;
}

backdrop.addEventListener('click', () => closeDrawer());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer.classList.contains('open')) closeDrawer(); });
drawer.addEventListener('click', (e) => { if (e.target.closest('[data-nav-close]')) closeDrawer(true); });
