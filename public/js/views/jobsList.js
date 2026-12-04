import { api } from '../api.js';
import { esc, fmtDate, timeAgo, scoreBadge, locationChip, levelChips, bus, emptyState, errorState } from '../utils.js';
import { mountFilters, filtersToParams, hasActiveFilters, renderLocationHint } from './filters.js';
import { openJobDrawer } from './drawer.js';

export async function mount(container) {
  container.innerHTML = '<div id="filters"></div><div id="locHint"></div><div id="listHost"></div>';
  const host = container.querySelector('#listHost');
  let disposed = false;

  async function load() {
    host.innerHTML = '<div class="card card-pad"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div>';
    try {
      const { jobs, total } = await api.listJobs({ ...filtersToParams({ includeStatus: true }), limit: 200 });
      renderLocationHint(container.querySelector('#locHint'), { onChange: load });
      if (!disposed) draw(jobs, total);
    } catch (err) {
      host.innerHTML = errorState(err.message);
      host.querySelector('[data-retry]').onclick = load;
    }
  }

  function draw(jobs, total) {
    if (!jobs.length) {
      host.innerHTML = hasActiveFilters(true)
        ? emptyState('No jobs match these filters', 'Try a broader title, loosen the experience level, or switch Location to Worldwide to include jobs outside India or with no stated location.')
        : emptyState('No jobs collected yet', 'Use “Fetch new jobs” to pull postings from the job boards.');
      return;
    }
    host.innerHTML = `
      <div class="results-meta"><span>${total} result${total === 1 ? '' : 's'}${total > jobs.length ? ` · showing the first ${jobs.length}` : ''}</span></div>
      <div class="card table-wrap"><table>
        <thead><tr><th>Job</th><th>Match</th><th>Status</th><th>Location</th><th>Posted</th><th>Source</th></tr></thead>
        <tbody>${jobs.map((j) => `
          <tr class="clickable" data-id="${esc(j._id)}" tabindex="0">
            <td><div class="job-title">${esc(j.title)}</div><div class="cell-sub">${esc(j.company)}</div><div class="chip-row">${levelChips(j)}</div></td>
            <td>${scoreBadge(j)}</td>
            <td><span class="status-pill" data-status="${esc(j.status)}">${esc(j.status[0].toUpperCase() + j.status.slice(1))}</span></td>
            <td>${esc(j.location || '—')}<div class="chip-row">${locationChip(j)}</div></td>
            <td title="${esc(fmtDate(j.postedAt))}">${j.postedAt ? esc(timeAgo(j.postedAt)) : '—'}</td>
            <td>${esc(j.source)}</td>
          </tr>`).join('')}</tbody></table></div>`;
    host.querySelectorAll('tr.clickable').forEach((tr) => {
      tr.addEventListener('click', () => openJobDrawer(tr.dataset.id));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openJobDrawer(tr.dataset.id); });
    });
  }

  await mountFilters(container.querySelector('#filters'), { showStatus: true, onChange: load });
  const off = bus.on('jobs:changed', load);
  await load();
  return () => { disposed = true; off(); };
}
