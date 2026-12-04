import { api } from '../api.js';
import { esc, fmtDateTime, timeAgo, STATUSES, bus, errorState } from '../utils.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  if (text !== undefined) el.textContent = text;
  return el;
};

function statCard(label, value, sub, status) {
  return `<div class="card stat"><div class="stat-label">${status ? `<span class="dot" data-status="${status}"></span>` : ''}${esc(label)}</div>
    <div class="stat-value">${value}</div><div class="stat-sub">${esc(sub)}</div></div>`;
}

/** Weekly application bar chart (SVG, no libraries). */
function weeklyChart(weekly) {
  const W = 560, H = 200, padL = 28, padB = 26, padT = 18;
  const max = Math.max(1, ...weekly.map((w) => w.count));
  const niceMax = max <= 4 ? 4 : Math.ceil(max / 2) * 2;
  const bw = (W - padL) / weekly.length;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-bars', role: 'img', 'aria-label': `Applications per week, last ${weekly.length} weeks` });
  [0, 0.5, 1].forEach((f) => {
    const y = padT + (H - padT - padB) * (1 - f);
    root.append(svg('line', { x1: padL, x2: W, y1: y, y2: y, class: 'grid-line' }), svg('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end' }, String(Math.round(niceMax * f))));
  });
  weekly.forEach((w, i) => {
    const h = (H - padT - padB) * (w.count / niceMax);
    const x = padL + i * bw + bw * 0.18;
    const bar = svg('rect', { x, y: H - padB - Math.max(h, 2), width: bw * 0.64, height: Math.max(h, 2), rx: 4, class: w.count ? 'bar' : 'bar-zero' });
    bar.append(svg('title', {}, `Week of ${w.weekStart}: ${w.count} application${w.count === 1 ? '' : 's'}`));
    root.append(bar);
    if (w.count) root.append(svg('text', { x: x + bw * 0.32, y: H - padB - h - 5, 'text-anchor': 'middle', class: 'val' }, String(w.count)));
    const d = new Date(`${w.weekStart}T00:00:00Z`);
    root.append(svg('text', { x: x + bw * 0.32, y: H - 8, 'text-anchor': 'middle' }, d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })));
  });
  return root;
}

function donut(byStatus, total) {
  const R = 54, C = 2 * Math.PI * R;
  const root = svg('svg', { viewBox: '0 0 150 150', class: 'donut', role: 'img', 'aria-label': 'Jobs by status' });
  root.append(svg('circle', { cx: 75, cy: 75, r: R, class: 'track' }));
  let offset = 0;
  if (total) {
    STATUSES.forEach((s) => {
      const n = byStatus[s.key] || 0;
      if (!n) return;
      const len = (n / total) * C;
      root.append(svg('circle', { cx: 75, cy: 75, r: R, class: 'seg', 'data-status': s.key, 'stroke-dasharray': `${len} ${C - len}`, 'stroke-dashoffset': String(-offset), transform: 'rotate(-90 75 75)' }));
      offset += len;
    });
  }
  root.append(svg('text', { x: 75, y: 80, class: 'big' }, String(total)), svg('text', { x: 75, y: 96, class: 'small' }, 'jobs'));
  return root;
}

const runPill = (status) => `<span class="badge run-pill-${esc(status)}">${esc(status)}</span>`;

export async function mount(container) {
  let disposed = false;
  async function load() {
    container.innerHTML = `<div class="grid grid-stats">${'<div class="skeleton skeleton-stat"></div>'.repeat(6)}</div><div class="skeleton skeleton-card"></div>`;
    let a, sources, runs;
    try {
      [a, sources, runs] = await Promise.all([api.analytics(), api.sources(), api.fetchRuns(6)]);
    } catch (err) {
      container.innerHTML = errorState(err.message);
      container.querySelector('[data-retry]').onclick = load;
      return;
    }
    if (disposed) return;

    const pct = (n) => (a.totalJobs ? Math.round((n / a.totalJobs) * 100) : 0);
    container.innerHTML = `
      <div class="grid grid-stats">
        ${statCard('Jobs collected', a.totalJobs, 'all sources')}
        ${statCard('Saved', a.saved, 'not yet applied', 'saved')}
        ${statCard('Applications', a.applications, 'applied, interview, offer, rejected', 'applied')}
        ${statCard('Interviews', a.interviews, 'in progress', 'interview')}
        ${statCard('Offers', a.offers, 'received', 'offer')}
        ${statCard('Rejected', a.rejected, 'closed out', 'rejected')}
      </div>
      ${a.followUpsDue ? `<div class="banner banner-info mt-8" role="status"><strong>${a.followUpsDue}</strong> follow-up${a.followUpsDue === 1 ? ' is' : 's are'} due. <a href="#/board">Open the board →</a></div><div class="mt-14"></div>` : ''}
      <div class="grid grid-2">
        <section class="card card-pad"><div class="card-head"><h2>Weekly application activity</h2><span class="hint">last 8 weeks</span></div><div id="weekly"></div>
          ${a.applications === 0 ? '<p class="hint">No applications yet. Move a job to Applied on the board to start tracking.</p>' : ''}</section>
        <section class="card card-pad"><div class="card-head"><h2>Status distribution</h2></div>
          <div class="donut-wrap"><div id="donut"></div><div class="legend">${STATUSES.map((s) => `<div class="legend-row"><span class="legend-dot" data-status="${s.key}"></span>${s.label}<span class="n">${a.byStatus[s.key] || 0}</span><span class="pct">${pct(a.byStatus[s.key] || 0)}%</span></div>`).join('')}</div></div></section>
      </div>
      <div class="grid grid-2">
        <section class="card card-pad"><div class="card-head"><h2>Job sources</h2><span class="hint">${sources.running ? 'Fetch running…' : `Schedule: <code>${esc(sources.schedule || '')}</code>`}</span></div>
          <div class="stat-sub mt-8">Last successful fetch: <strong>${sources.lastSuccessfulFetchAt ? `${esc(timeAgo(sources.lastSuccessfulFetchAt))} (${esc(fmtDateTime(sources.lastSuccessfulFetchAt))})` : 'never'}</strong></div>
          <div class="mt-14">${sources.sources.map((s) => `
            <div class="source-row"><span class="health" data-state="${esc(s.state)}"></span>
              <div class="grow"><div class="source-name">${esc(s.label)}</div>
                <div class="source-detail">${s.state === 'disabled' ? esc(s.disabledReason) : s.state === 'unknown' ? 'No fetch attempted yet' : s.state === 'ok' ? `${s.lastFetched} postings in ${s.lastDurationMs} ms · ${esc(timeAgo(s.lastAttemptAt))}` : `Last attempt failed ${esc(timeAgo(s.lastAttemptAt))}: ${esc(s.lastError)}`}</div></div>
              <span class="hint">${s.state === 'disabled' ? 'not enabled' : s.lastSuccessAt ? `OK ${esc(timeAgo(s.lastSuccessAt))}` : 'never succeeded'}</span></div>`).join('')}</div></section>
        <section class="card card-pad"><div class="card-head"><h2>Recent fetch runs</h2></div>
          ${runs.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Trigger</th><th>Result</th><th>New</th></tr></thead><tbody>${runs.map((r) => `
            <tr title="${esc(r.error || (r.sources || []).filter((s) => !s.ok).map((s) => `${s.source}: ${s.error}`).join('; '))}"><td>${esc(timeAgo(r.startedAt))}</td><td>${esc(r.trigger)}</td><td>${runPill(r.status)}</td><td>${r.inserted}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">No runs yet. Scheduled and manual fetches will appear here.</p>'}</section>
      </div>`;
    container.querySelector('#weekly').append(weeklyChart(a.weekly));
    container.querySelector('#donut').append(donut(a.byStatus, a.totalJobs));
  }

  const offs = [bus.on('jobs:changed', load), bus.on('jobs:stats', load)];
  await load();
  return () => { disposed = true; offs.forEach((f) => f()); };
}
