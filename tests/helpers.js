// Shared test utilities. Integration tests need a real MongoDB: set
// TEST_MONGO_URI (e.g. mongodb://127.0.0.1:27017) and each test file gets its
// own throw-away database so files can run in parallel.
const mongoose = require('mongoose');
const http = require('node:http');

process.env.NODE_ENV = 'test';

const HAS_DB = Boolean(process.env.TEST_MONGO_URI);
const SKIP_DB = HAS_DB ? false : 'TEST_MONGO_URI not set (needs a MongoDB instance)';

async function connectTestDb(name) {
  const url = new URL(process.env.TEST_MONGO_URI);
  url.pathname = `/jt-test-${name}-${process.pid}`;
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 5000 });
}

async function dropAndDisconnect() {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

async function clearAll() {
  const { collections } = mongoose.connection;
  await Promise.all(Object.values(collections).map((c) => c.deleteMany({})));
}

/** Starts the Express app on an ephemeral port; returns a tiny JSON fetch client. */
async function startApp(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, path, { json, form, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (json !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form) {
      init.body = form;
    }
    const res = await fetch(base + path, init);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  }
  return {
    base,
    get: (p) => request('GET', p),
    post: (p, json) => request('POST', p, { json }),
    patch: (p, json) => request('PATCH', p, { json }),
    del: (p) => request('DELETE', p),
    upload: (p, form) => request('POST', p, { form }),
    raw: request,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** Builds a form with a single "resume" file field. */
function resumeForm(buffer, { filename = 'resume.pdf', type = 'application/pdf', name } = {}) {
  const form = new FormData();
  form.append('resume', new Blob([buffer], { type }), filename);
  if (name) form.append('name', name);
  return form;
}

/** Generates a real one-page PDF (via pdf-lib) containing the given text lines. Pass [] for a page with only a drawn shape and no text (like a scanned/image-only resume). */
async function makePdf(lines) {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  if (lines.length === 0) page.drawRectangle({ x: 50, y: 600, width: 300, height: 100 });
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 740 - i * 16, size: 11, font }));
  return Buffer.from(await doc.save({ useObjectStreams: false })); // classic xref: the old pdf.js inside pdf-parse can't read some object streams
}

/** Fake axios-like client: routes are { [url]: value | Error | (cfg)=>value }. */
function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async get(url, cfg) {
      calls.push({ url, cfg });
      const r = routes[url];
      if (r === undefined) throw new Error(`no fake route for ${url}`);
      const v = typeof r === 'function' ? r(cfg, calls.filter((c) => c.url === url).length) : r;
      if (v instanceof Error) throw v;
      return { data: v };
    },
  };
}

function httpError(status, message = `Request failed with status code ${status}`) {
  const e = new Error(message);
  e.response = { status };
  return e;
}

const ARBEITNOW_URL = 'https://www.arbeitnow.com/api/job-board-api';
const REMOTEOK_URL = 'https://remoteok.com/api';

module.exports = {
  HAS_DB, SKIP_DB, connectTestDb, dropAndDisconnect, clearAll, startApp, resumeForm, makePdf,
  fakeHttp, httpError, ARBEITNOW_URL, REMOTEOK_URL,
};
