// Thin fetch wrapper. Every failure becomes an ApiError with a message that is
// safe to show to the user (the server never sends stack traces).

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, { json, form } = {}) {
  const init = { method, headers: {} };
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (form) {
    init.body = form;
  }

  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection and try again.', 0);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data);
  return { data, headers: res.headers };
}

const qs = (params) => {
  const u = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== '' && v !== null && v !== undefined) u.set(k, v);
  });
  const s = u.toString();
  return s ? `?${s}` : '';
};

export const api = {
  async listJobs(params = {}) {
    const { data, headers } = await request('GET', `/jobs${qs(params)}`);
    return { jobs: data, total: Number(headers.get('X-Total-Count') ?? data.length) };
  },
  getJob: async (id) => (await request('GET', `/jobs/${id}`)).data,
  getMatch: async (id) => (await request('GET', `/jobs/${id}/match`)).data,
  updateJob: async (id, patch) => (await request('PATCH', `/jobs/${id}`, { json: patch })).data,
  deleteJob: async (id) => (await request('DELETE', `/jobs/${id}`)).data,
  config: async () => (await request('GET', '/config')).data,
  locationSummary: async () => (await request('GET', '/jobs/location-summary')).data,
  facets: async () => (await request('GET', '/jobs/facets')).data,
  analytics: async () => (await request('GET', '/analytics')).data,
  sources: async () => (await request('GET', '/sources')).data,
  fetchRuns: async (limit = 8) => (await request('GET', `/fetch-runs?limit=${limit}`)).data,
  triggerFetch: async () => (await request('POST', '/jobs/fetch')).data,

  resumes: async () => (await request('GET', '/resumes')).data,
  addTextResume: async (name, text) => (await request('POST', '/resumes/text', { json: { name, text } })).data,
  uploadResume: async (file, name) => {
    const form = new FormData();
    form.append('resume', file);
    if (name) form.append('name', name);
    return (await request('POST', '/resumes/upload', { form })).data;
  },
  activateResume: async (id) => (await request('POST', `/resumes/${id}/activate`)).data,
  renameResume: async (id, name) => (await request('PATCH', `/resumes/${id}`, { json: { name } })).data,
  deleteResume: async (id) => (await request('DELETE', `/resumes/${id}`)).data,
};
