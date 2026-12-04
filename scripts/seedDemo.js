// Inserts clearly-labelled FAKE demo jobs (source "demo") for screenshots and
// local UI exploration. Not used by the app itself. Usage: npm run seed:demo
require('dotenv').config();
const { loadConfig } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const Job = require('../models/Job');
const FetchRun = require('../models/FetchRun');
const { classifyJob } = require('../services/classify');

const day = 86400000;
const ago = (d) => new Date(Date.now() - d * day);
// [title, company, location, remote, description, status, matchScore, daysAgo]
const RAW = [
  ['Software Developer Intern', 'Northwind Labs', 'Bengaluru, Karnataka', false, 'Node.js, MongoDB and REST APIs. Internship for final-year students.', 'saved', 82, 1],
  ['Graduate Engineer Trainee - Software', 'Indi Systems', 'Pune, Maharashtra', false, 'Software development trainee programme for 2026 graduates.', 'saved', 71, 1],
  ['Associate Software Engineer', 'Brightpath', 'Hyderabad, Telangana', false, 'React, Node.js and SQL. Freshers welcome.', 'saved', 68, 2],
  ['Junior Software Developer', 'Cloudwave India', 'Gurugram, Haryana', false, 'JavaScript, Python and Docker. 0-1 years of experience.', 'saved', 55, 3],
  ['SDE Intern', 'Pixelcraft', 'Jaipur, Rajasthan', false, 'Data structures, algorithms and backend services.', 'saved', 63, 3],
  ['Backend Developer', 'Remote Works', 'Remote - India', true, 'Node.js, Express and MongoDB. Open to candidates based in India.', 'saved', 77, 4],
  ['Full Stack Developer', 'Globex', 'Worldwide', true, 'React and Node.js. Fully remote.', 'saved', 66, 4],
  ['Software Engineer', 'Datafold Co', '', false, 'Python and SQL pipelines.', 'saved', 40, 5],
  ['Senior Backend Engineer', 'Euro GmbH', 'Berlin, Germany', false, 'Kubernetes, Go and PostgreSQL. 6+ years of experience.', 'saved', 30, 6],
  ['Node.js Developer', 'Acme Payments', 'Chennai, Tamil Nadu', false, 'Node.js, Express, MongoDB, Redis and REST APIs.', 'applied', 88, 8],
  ['Frontend Developer', 'Helio Systems', 'Remote - Europe', true, 'React and CSS. Europe time zones only.', 'applied', 45, 9],
  ['Software Engineer II', 'Orbit Health', 'Noida, Uttar Pradesh', false, 'TypeScript, GraphQL and MongoDB.', 'interview', 79, 12],
  ['Backend Developer', 'Stackline', 'Mumbai, Maharashtra', false, 'Java, Spring and AWS.', 'offer', 74, 20],
  ['DevOps Engineer', 'Zurich Tech AG', 'Zurich', false, 'Jenkins, Ansible and Docker.', 'rejected', 29, 25],
];
const DEMO = RAW.map(([title, company, location, remote, description, status, matchScore, posted], i) => {
  const base = { title, company, location, remote, description, tags: ['demo'], jobTypes: [] };
  return {
    ...base, sourceId: `demo-${i}`, source: 'demo', url: `https://example.com/demo/${i}`, postedAt: ago(posted),
    status, matchScore, matchedKeywords: [], matchMethod: 'keywords',
    appliedAt: status === 'saved' ? null : ago(Math.max(posted - 1, 1)),
    followUpAt: status === 'applied' && i === 9 ? ago(1) : status === 'interview' ? new Date(Date.now() + 2 * day) : null,
    notes: status === 'interview' ? 'Technical round on Thursday. Review system design basics.' : '',
    ...classifyJob(base),
  };
});

(async () => {
  const { config } = loadConfig();
  if (!(await connectDB(config.mongoUri, { maxAttempts: 3 }))) process.exit(1);
  for (const j of DEMO) await Job.updateOne({ sourceId: j.sourceId }, { $set: j }, { upsert: true });
  const t = new Date();
  await FetchRun.create({ trigger: 'cron', startedAt: ago(0.1), finishedAt: t, status: 'partial', fetched: 90, keptAfterFilter: 9, inserted: 9, updated: 0,
    sources: [{ source: 'arbeitnow', ok: true, fetched: 60, durationMs: 840 }, { source: 'remoteok', ok: false, error: 'HTTP 503: Service Unavailable', durationMs: 1710 }, { source: 'adzuna', ok: true, fetched: 42, durationMs: 1260 }] });
  console.log(`Seeded ${DEMO.length} demo jobs (source "demo").`);
  await disconnectDB();
})();
