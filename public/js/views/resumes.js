import { api } from '../api.js';
import { esc, fmtDate, formatBytes, bus, toast, emptyState, errorState } from '../utils.js';

const MAX_SKILLS_SHOWN = 12;

function resumeCard(r, activeId) {
  const active = r._id === activeId;
  const facts = [
    r.source === 'pdf' ? `PDF · ${esc(r.fileName)} · ${formatBytes(r.fileSize)}${r.pageCount ? ` · ${r.pageCount} page${r.pageCount === 1 ? '' : 's'}` : ''}` : 'Pasted text',
    `${r.wordCount || 0} words`,
    `Added ${esc(fmtDate(r.createdAt))}`,
  ];
  const skills = r.skills || [];
  return `<article class="card resume-card ${active ? 'active' : ''}" data-id="${esc(r._id)}">
    <div class="resume-top"><div><div class="resume-name" data-name>${esc(r.name)}</div>
      <div class="resume-facts">${facts.map((f) => `<span>${f}</span>`).join('')}</div></div>
      ${active ? '<span class="badge badge-high">Active</span>' : ''}</div>
    ${skills.length ? `<div class="chip-row">${skills.slice(0, MAX_SKILLS_SHOWN).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}${skills.length > MAX_SKILLS_SHOWN ? `<span class="chip">+${skills.length - MAX_SKILLS_SHOWN} more</span>` : ''}</div>`
      : '<p class="hint">No tracked skills were detected in this resume’s text.</p>'}
    <div class="resume-actions">
      ${active ? '' : '<button class="btn btn-sm btn-primary" data-act="activate" type="button">Use for scoring</button>'}
      <button class="btn btn-sm" data-act="rename" type="button">Rename</button>
      <button class="btn btn-sm btn-danger" data-act="delete" type="button">Delete</button>
    </div></article>`;
}

export async function mount(container) {
  let disposed = false;
  let data = null;
  let pickedFile = null;

  container.innerHTML = `<div class="resume-layout"><section id="list" class="stack"></section><section class="card card-pad stack" id="add"></section></div>`;
  const listEl = container.querySelector('#list');
  const addEl = container.querySelector('#add');

  async function loadList() {
    listEl.innerHTML = '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    try {
      data = await api.resumes();
    } catch (err) {
      listEl.innerHTML = errorState(err.message);
      listEl.querySelector('[data-retry]').onclick = loadList;
      return;
    }
    if (disposed) return;
    renderList();
    renderAdd();
    bus.emit('resume:changed', data);
  }

  function renderList() {
    if (!data.resumes.length) {
      listEl.innerHTML = emptyState('No resumes yet', 'Upload a PDF or paste your resume text. Jobs are scored against whichever resume is active — keep one per role type and switch any time.');
      return;
    }
    listEl.innerHTML = `<p class="hint">${data.resumes.length} of ${data.limits.maxResumes} resumes. Switching the active resume rescores every job instantly using cached job embeddings.</p>${data.resumes.map((r) => resumeCard(r, data.activeResumeId)).join('')}`;
    listEl.querySelectorAll('.resume-card').forEach((card) => {
      const id = card.dataset.id;
      const resume = data.resumes.find((r) => r._id === id);
      card.querySelector('[data-act="activate"]')?.addEventListener('click', (e) => run(e.currentTarget, async () => {
        const res = await api.activateResume(id);
        toast(`“${resume.name}” is now active. Rescored ${res.rescored} jobs.`, 'success');
        bus.emit('jobs:changed');
      }));
      card.querySelector('[data-act="delete"]').addEventListener('click', (e) => {
        if (!window.confirm(`Delete “${resume.name}”? This cannot be undone.${id === data.activeResumeId ? '\n\nIt is your active resume; job scores stay as they are until you activate another.' : ''}`)) return;
        run(e.currentTarget, async () => { await api.deleteResume(id); toast('Resume deleted', 'success'); });
      });
      card.querySelector('[data-act="rename"]').addEventListener('click', () => startRename(card, resume));
    });
  }

  function startRename(card, resume) {
    const nameEl = card.querySelector('[data-name]');
    nameEl.innerHTML = `<form class="stack" data-rename><input type="text" maxlength="100" value="${esc(resume.name)}" aria-label="Resume name" /><div class="resume-actions"><button class="btn btn-sm btn-primary" type="submit">Save</button><button class="btn btn-sm" type="button" data-cancel>Cancel</button></div></form>`;
    const form = nameEl.querySelector('form');
    form.querySelector('input').focus();
    form.querySelector('[data-cancel]').onclick = renderList;
    form.onsubmit = (e) => {
      e.preventDefault();
      run(form.querySelector('[type=submit]'), async () => { await api.renameResume(resume._id, form.querySelector('input').value); toast('Renamed', 'success'); });
    };
  }

  async function run(btn, fn) {
    btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
    try { await fn(); await loadList(); } catch (err) { toast(err.message, 'error'); btn.removeAttribute('aria-busy'); btn.disabled = false; }
  }

  function renderAdd() {
    const maxBytes = data.limits.maxFileBytes;
    addEl.innerHTML = `
      <h2>Add a resume</h2>
      <div class="field"><label for="r-name">Name</label><input id="r-name" type="text" maxlength="100" placeholder="e.g. Backend resume" /></div>
      <div id="r-error" class="banner banner-error" hidden></div>
      <div class="field"><span class="label-text">Upload a PDF</span>
        ${pickedFile ? `<div class="picked-file"><span>${esc(pickedFile.name)} · ${formatBytes(pickedFile.size)}</span><button class="btn btn-sm" data-clear type="button">Remove</button></div>`
          : `<label class="dropzone" id="r-drop"><strong>Drop a PDF here or click to browse</strong><span class="hint">PDF only · up to ${formatBytes(maxBytes)} · text-based (not scanned images)</span><input type="file" id="r-file" accept="application/pdf,.pdf" /></label>`}
        <button class="btn btn-primary" id="r-upload" type="button" ${pickedFile ? '' : 'disabled'}>Upload &amp; activate</button></div>
      <div class="divider">or paste text</div>
      <div class="field"><label for="r-text">Resume text</label><textarea id="r-text" rows="8" placeholder="Paste your resume text here…"></textarea>
        <span class="hint">At least 50 characters.</span>
        <button class="btn btn-primary" id="r-save" type="button">Save &amp; activate</button></div>`;

    const showError = (m) => { const e = addEl.querySelector('#r-error'); e.textContent = m || ''; e.hidden = !m; };
    const nameVal = () => addEl.querySelector('#r-name').value.trim();

    function pick(file) {
      showError('');
      if (!file) return;
      if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf')) return showError('Only PDF files are supported.');
      if (file.size > maxBytes) return showError(`That file is ${formatBytes(file.size)}. The limit is ${formatBytes(maxBytes)}.`);
      if (file.size === 0) return showError('That file is empty.');
      const keep = nameVal();
      pickedFile = file;
      renderAdd();
      addEl.querySelector('#r-name').value = keep;
    }

    addEl.querySelector('#r-file')?.addEventListener('change', (e) => pick(e.target.files[0]));
    const drop = addEl.querySelector('#r-drop');
    if (drop) {
      ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag-over'); }));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag-over'); }));
      drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
    }
    addEl.querySelector('[data-clear]')?.addEventListener('click', () => { const keep = nameVal(); pickedFile = null; renderAdd(); addEl.querySelector('#r-name').value = keep; });

    addEl.querySelector('#r-upload').addEventListener('click', async (e) => {
      showError('');
      const btn = e.currentTarget;
      btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
      try {
        const res = await api.uploadResume(pickedFile, nameVal());
        toast(`“${res.resume.name}” saved and activated. Rescored ${res.rescored} jobs.`, 'success');
        pickedFile = null;
        bus.emit('jobs:changed');
        await loadList();
      } catch (err) {
        showError(err.message);
        btn.removeAttribute('aria-busy'); btn.disabled = false;
      }
    });

    addEl.querySelector('#r-save').addEventListener('click', async (e) => {
      showError('');
      const btn = e.currentTarget;
      const text = addEl.querySelector('#r-text').value;
      if (!nameVal()) return showError('Give this resume a name first.');
      if (text.trim().length < 50) return showError('Paste at least 50 characters of resume text.');
      btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
      try {
        const res = await api.addTextResume(nameVal(), text);
        toast(`“${res.resume.name}” saved and activated. Rescored ${res.rescored} jobs.`, 'success');
        bus.emit('jobs:changed');
        await loadList();
      } catch (err) {
        showError(err.message);
        btn.removeAttribute('aria-busy'); btn.disabled = false;
      }
    });
  }

  await loadList();
  return () => { disposed = true; };
}
