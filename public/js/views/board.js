import { api } from '../api.js';
import { esc, fmtDate, timeAgo, STATUSES, STATUS_LABEL, NEXT_STATUS, scoreBadge, locationChip, levelChips, bus, toast, emptyState, errorState } from '../utils.js';
import { mountFilters, filtersToParams, hasActiveFilters, renderLocationHint } from './filters.js';
import { openJobDrawer } from './drawer.js';

const DAY = 86400000;

function followUpChip(job) {
  if (!job.followUpAt) return '';
  const diff = new Date(job.followUpAt).getTime() - Date.now();
  const active = job.status === 'applied' || job.status === 'interview';
  const cls = active && diff < 0 ? 'due' : active && diff < 3 * DAY ? 'soon' : '';
  const label = active && diff < 0 ? 'Overdue' : 'Follow up';
  return `<span class="followup ${cls}" title="Follow-up date">${label} · ${esc(fmtDate(job.followUpAt, false))}</span>`;
}

export function cardHtml(job) {
  const next = NEXT_STATUS[job.status];
  return `
    <article class="job-card" data-id="${esc(job._id)}" data-status="${esc(job.status)}" draggable="true" tabindex="0" role="button" aria-label="${esc(job.title)} at ${esc(job.company)}">
      <div class="job-card-top">
        <div class="job-title">${esc(job.title)}</div>
        ${scoreBadge(job)}
      </div>
      <div class="job-company">${esc(job.company)}</div>
      <div class="chip-row">${locationChip(job)}${levelChips(job)}</div>
      <div class="job-meta">
        <span>${esc(job.location || 'Not specified')}</span>
        <span>${esc(job.source)}</span>
        ${job.postedAt ? `<span>${esc(timeAgo(job.postedAt))}</span>` : ''}
        ${job.notes ? '<span title="Has notes">Notes</span>' : ''}
      </div>
      ${job.followUpAt || next ? `<div class="job-actions">
        <span>${followUpChip(job)}</span>
        ${next ? `<button class="btn btn-sm" type="button" data-advance="${next}" title="Move to ${STATUS_LABEL[next]}">${STATUS_LABEL[next]} →</button>` : ''}
      </div>` : ''}
    </article>`;
}

export async function mount(container) {
  container.innerHTML = '<div id="filters"></div><div id="locHint"></div><div id="boardHost"></div>';
  const host = container.querySelector('#boardHost');
  let jobs = [];
  let total = 0;
  let disposed = false;

  async function load() {
    host.innerHTML = `<div class="board">${STATUSES.map(() => '<div class="column"><div class="column-body"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div></div>').join('')}</div>`;
    try {
      ({ jobs, total } = await api.listJobs({ ...filtersToParams({ board: true }), limit: 500 }));
      renderLocationHint(container.querySelector('#locHint'), { board: true, onChange: load });
      if (!disposed) draw();
    } catch (err) {
      host.innerHTML = errorState(err.message);
      host.querySelector('[data-retry]').onclick = load;
    }
  }

  function draw() {
    if (jobs.length === 0 && !hasActiveFilters()) {
      host.innerHTML = emptyState('No jobs yet', 'Fetch postings from the job boards to start building your pipeline.', '<button class="btn btn-primary" data-fetch type="button">Fetch new jobs</button>');
      host.querySelector('[data-fetch]').onclick = () => document.getElementById('fetchBtn').click();
      return;
    }
    const filtered = hasActiveFilters();
    host.innerHTML = `
      <div class="results-meta"><span>${filtered ? `${total} job${total === 1 ? '' : 's'} match your filters` : `${total} jobs`}${total > jobs.length ? ` · showing the first ${jobs.length}` : ''}</span>
        <span>Drag cards between columns, or use the quick-move button.</span></div>
      <div class="board">${STATUSES.map((col) => {
        const items = jobs.filter((j) => j.status === col.key);
        return `<section class="column" data-col="${col.key}" aria-label="${col.label}">
          <div class="column-head"><span class="title"><span class="dot" data-status="${col.key}"></span>${col.label}</span><span class="count">${items.length}</span></div>
          <div class="column-body">${items.length ? items.map(cardHtml).join('') : `<div class="empty-col">${filtered ? 'No matches' : 'Nothing here yet'}</div>`}</div>
        </section>`;
      }).join('')}</div>`;
    wire();
  }

  async function move(id, status) {
    const job = jobs.find((j) => j._id === id);
    if (!job || job.status === status) return;
    const prev = job.status;
    job.status = status; // optimistic
    draw();
    try {
      await api.updateJob(id, { status });
      toast(`“${job.title}” → ${STATUS_LABEL[status]}`, 'success', 2500);
      bus.emit('jobs:stats');
    } catch (err) {
      job.status = prev;
      draw();
      toast(`Could not move job: ${err.message}`, 'error');
    }
  }

  function wire() {
    host.querySelectorAll('.job-card').forEach((card) => {
      const id = card.dataset.id;
      card.addEventListener('click', (e) => {
        const adv = e.target.closest('[data-advance]');
        if (adv) { e.stopPropagation(); move(id, adv.dataset.advance); return; }
        openJobDrawer(id);
      });
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === card) openJobDrawer(id); });
      card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });
    host.querySelectorAll('.column').forEach((col) => {
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
      col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        col.classList.remove('drag-over');
        const id = e.dataTransfer.getData('text/plain');
        if (id) move(id, col.dataset.col);
      });
    });
  }

  await mountFilters(container.querySelector('#filters'), { onChange: load });
  const off = bus.on('jobs:changed', load);
  await load();
  return () => { disposed = true; off(); };
}
