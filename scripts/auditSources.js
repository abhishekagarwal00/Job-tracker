// Prints what each job source ACTUALLY returns for location, and how the
// classifier reads it. Read-only: nothing is written to the database.
// Usage: npm run audit:sources
require('dotenv').config();
const axios = require('axios');
const { loadConfig } = require('../config/env');
const { getActiveSources, runSource } = require('../services/jobSources');
const { classifyJob } = require('../services/classify');

const RAW = [
  { name: 'arbeitnow', url: 'https://www.arbeitnow.com/api/job-board-api', pick: (d) => d?.data?.[0] },
  { name: 'remoteok', url: 'https://remoteok.com/api', pick: (d) => (Array.isArray(d) ? d[1] : null), headers: { 'User-Agent': 'job-tracker-app (personal project)' } },
];

(async () => {
  const { config } = loadConfig();
  console.log('=== Raw field names (first record of each feed) ===');
  for (const r of RAW) {
    try {
      const { data } = await axios.get(r.url, { timeout: config.sourceTimeoutMs, headers: r.headers });
      const first = r.pick(data);
      console.log(`${r.name}: ${first ? Object.keys(first).join(', ') : '(no records)'}`);
    } catch (err) {
      console.log(`${r.name}: FAILED - ${err.message}`);
    }
  }

  console.log('\n=== Location classification per source ===');
  for (const src of getActiveSources(config)) {
    const res = await runSource(src, { timeout: config.sourceTimeoutMs, retries: 0 });
    if (!res.ok) { console.log(`${src.name}: FAILED - ${res.error}`); continue; }
    const scopes = {};
    const places = {};
    res.jobs.forEach((j) => {
      const c = classifyJob(j);
      scopes[c.locationScope] = (scopes[c.locationScope] || 0) + 1;
      const key = `${j.location || '(empty)'} -> ${c.locationScope}`;
      places[key] = (places[key] || 0) + 1;
    });
    console.log(`\n${src.name}: ${res.jobs.length} postings`);
    console.log('  by class:', scopes);
    console.log('  most common location strings:');
    Object.entries(places).sort((a, b) => b[1] - a[1]).slice(0, 12).forEach(([k, n]) => console.log(`   ${String(n).padStart(4)}  ${k}`));
  }
  if (!config.adzuna.enabled) console.log('\nadzuna: disabled (set ADZUNA_APP_ID and ADZUNA_APP_KEY to include Indian postings)');
})();
