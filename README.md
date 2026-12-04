# Live Job Tracker

A self-hosted, **India-first** job-search command center for fresher and entry-level software roles. It pulls live postings from public job APIs on a schedule, scores every posting against your resume with **local semantic embeddings**, explains *why* each score was given, and tracks your applications on a Kanban board.

Built with **Node.js, Express, MongoDB (Mongoose) and a dependency-free vanilla-JS dashboard** — no frontend framework and no build step.

> Screenshots use clearly fake demo data (`npm run seed:demo`). In the screenshots the embedding model could not be downloaded, so scores use the built-in keyword fallback — the UI says so openly in the match breakdown.

![Overview](docs/screenshots/overview.png)

## Key features

- **India-first by default** — the Location filter defaults to *India*; every posting is classified from its actual location text, with the evidence shown. *Remote — India eligible* and *Worldwide* are one click away.
- **Fresher / entry-level filters** — Fresher, Entry-level, Graduate Engineer Trainee, Software Developer Intern, SDE Intern, Junior Software Developer, Associate Software Engineer — derived from real title/description wording, never assumed.
- **Automated ingestion** from [Arbeitnow](https://www.arbeitnow.com/api/job-board-api) and [RemoteOK](https://remoteok.com/api) (no keys) plus the optional official [Adzuna](https://developer.adzuna.com/) India API (free key), on a cron schedule, filtered by your keywords.
- **Failure-isolated sources** — each API has a timeout, one retry on transient errors, and its own health status. One source being down never blocks the others or crashes the app.
- **Idempotent upserts** — repeated runs never create duplicate jobs, and never overwrite your status, notes or dates.
- **Explainable resume matching** — 0–100 score from embeddings + skill overlap, with matched skills, skills missing from your resume, frequent job keywords and a plain-English breakdown. It is a *text-similarity* score, **not** a hiring probability.
- **Multiple resumes** — upload PDFs or paste text, keep several, switch the active one; all jobs are rescored instantly from cached embeddings.
- **Kanban board** — Saved → Applied → Interview → Offer → Rejected with drag-and-drop, quick-move buttons, notes and follow-up dates (overdue ones are highlighted).
- **Search and filters** — job title, company, location, minimum match, source, status; sort by match, posting date, date added or company.
- **Analytics** — totals, status distribution, 8-week application activity, follow-ups due.
- **Automation visibility** — last successful fetch, per-source status and errors, a log of every cron/manual run.
- Responsive (desktop, tablet, mobile), light/dark aware, keyboard accessible.

| India-first search | Job details: location, experience evidence and match explanation |
|---|---|
| ![Search with India filter](docs/screenshots/search.png) | ![Job drawer](docs/screenshots/job-match-explanation.png) |

More: [board](docs/screenshots/board.png) · [resumes](docs/screenshots/resumes.png) · [mobile search](docs/screenshots/mobile-board.png) · [dark mode](docs/screenshots/dark-overview.png)

## Technology stack

Node.js ≥ 20 · Express 4 · MongoDB + Mongoose 8 · node-cron · axios · multer + pdf-parse · `@xenova/transformers` (`all-MiniLM-L6-v2`, ONNX, runs locally) · vanilla JS (native ES modules) / HTML / CSS · Node's built-in test runner · ESLint 9 · GitHub Actions · Docker.

## Job sources and their limits (read this)

I checked what each API provides for location. Honest summary:

| Source | Location data provided | India coverage | Needs key |
|---|---|---|---|
| **Arbeitnow** | Free-text `location` (a city/region), a `remote` flag, tags, `job_types`. **No country field.** | **Very little.** It is a Europe-focused board (mostly Germany/Switzerland/Austria), so expect almost no Indian jobs. Kept because it still produces remote and European roles for the *Worldwide* view. | No |
| **RemoteOK** | Free-text `location` (e.g. "Worldwide", "USA", sometimes a country) and an implicit "all remote". No structured country. | **Low.** An India-eligible remote job appears only when its location text actually names India or an Indian city. Many entries are empty or generic. | No |
| **Adzuna India** *(optional)* | Official India market (`/jobs/in/`), a location string plus a hierarchy such as `["India","Karnataka","Bengaluru"]`, posting date, a (truncated) description snippet. | **This is the source that adds real Indian jobs**, across Indian cities. | Yes — free at [developer.adzuna.com](https://developer.adzuna.com/) |

**To get a useful India feed, enable Adzuna:** create a free account, copy the *Application ID* and *Application Key* into `.env` as `ADZUNA_APP_ID` / `ADZUNA_APP_KEY`, restart, and click *Fetch new jobs*. With it off, the app works but the India view will be sparse. Check your Adzuna plan's request limits; each fetch sends at most 10 search requests. Adzuna's terms require attribution (links go to Adzuna's redirect pages). Its descriptions are short snippets, so experience-level detection from the description is limited for those postings; title wording still works.

Evaluated and **not** added: **Remotive** (restrictive terms: delayed data and rate-limit guidance) and **Jobicy** (region filters, but no confirmed India option). **LinkedIn, Indeed and Naukri** have no open public job API and scraping them violates their terms, so they are intentionally not used.

Run `npm run audit:sources` to see, for *your* live feeds, the real field names, the common location strings and how each is classified (read-only).

## How location filtering works

`services/location.js` classifies each posting from **its location text only** (plus a structured hint when the API gives one). It never uses the company name or the description.

| Class | Meaning | Shown under |
|---|---|---|
| `india` | Location names India or a recognised Indian city/state (Bengaluru/Bangalore, Hyderabad, Pune, Mumbai/Bombay, Delhi NCR/Gurgaon/Gurugram/Noida, Chennai, Kolkata, Ahmedabad, Jaipur and ~50 more, plus formats like "Bangalore, KA, IN") | **India** |
| `india-remote` | Remote **and** India is explicitly named ("Remote - India", "India (Remote)", a region list that includes India) | **India** and **Remote — India eligible** |
| `worldwide-remote` | Says Worldwide/Anywhere. India is *not* named, so eligibility is **not** assumed (employers often add payroll/timezone limits) | **Worldwide** only |
| `remote-restricted` | Remote but limited to other named countries/regions | **Worldwide** only |
| `remote-unspecified` | Marked remote, no region stated | **Worldwide** only |
| `other-location` | A location is given and it doesn't name India | **Worldwide** only |
| `unknown` | No location at all — kept separate, never counted as India or not-India | **Worldwide** only |

Ambiguities are handled conservatively: "Indiana", "Kochi, Japan" and "Hyderabad, Pakistan" are **not** India; the bare word "in" is never read as a country code. The **Location** selector (India / Remote — India eligible / Worldwide, default **India**) is remembered per browser; the default comes from `DEFAULT_LOCATION_FILTER`.

**What filters never do:** they never delete jobs, never change statuses/notes/follow-ups, and never affect analytics. On the Board, jobs you are tracking (anything past *Saved*) are always shown regardless of the Location/Experience filter. A hint line under the filters tells you exactly how many jobs the current filter hides and why. Jobs stored before this upgrade are classified automatically at startup from their stored data (a backfill that writes only the classification fields).

**Known limit:** an Indian town that isn't in the built-in list (e.g. a small city) is reported as `other-location` with the reason shown in the job drawer. The list is in `services/location.js` and easy to extend.

## Fresher and entry-level classification

`services/experienceLevel.js` labels a posting only when the text says so:

- **Title wording** (strong): "Intern/Internship" for developer roles → *Software Developer Intern*, plus *SDE Intern* when the title says SDE; "Graduate Engineer Trainee" / "GET" / "Software Engineer Trainee"; "Junior/Jr." developer; "Associate Software Engineer"; "Entry level" / "Graduate Software Engineer"; "Freshers" / "2026 batch".
- **Description wording** (weaker): "freshers welcome", "0-1 years", "entry-level", "no prior experience required", "recent graduates"…
- **Suppressed** when the title is senior-level (Senior/Lead/Principal/Manager…), when the text asks for 2+ years, or when it says "freshers need not apply". A mention of "internship" or "junior developers" in body text never labels a job.
- Non-software roles ("Mechanical Engineer Intern", "Business Development Intern") are never given developer labels. Postings with no signal simply have **no label** — they are not marked senior or fresher.
- With `INDIA_ENTRY_FOCUS=true` (default), software roles carrying these signals are also kept at fetch time even if their title misses `JOB_KEYWORDS`.

Each label's evidence ("title 'SDE Intern'", "description 'freshers welcome'") is shown in the job drawer.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Vanilla JS dashboard<br/>ES modules]
  end
  subgraph Server[Express app]
    R[Routes<br/>jobs · resumes · analytics · system]
    MW[Middleware<br/>security headers · validation · error handler · requireDb]
    F[jobFetcher]
    M[matcher]
    E[embeddings]
    S[scheduler cron]
  end
  DB[(MongoDB<br/>Job · Resume · Settings · FetchRun)]
  A1[Arbeitnow API]
  A2[RemoteOK API]
  ML[[all-MiniLM-L6-v2<br/>local ONNX]]

  UI -->|REST /api| MW --> R
  R --> F & M
  S -->|tick| F
  F -->|per-source timeout + retry| A1 & A2
  F --> E --> ML
  F & M & R --> DB
```

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Job ingestion workflow

```mermaid
flowchart TD
  T[Trigger: cron or manual button] --> L{Run already in progress?}
  L -- yes --> X[409 / skip tick]
  L -- no --> RUN[Create FetchRun log]
  RUN --> P[Fetch all sources in parallel<br/>timeout + 1 retry on transient errors]
  P --> N[Normalize: strip HTML, allow only http/https URLs, cap lengths]
  N --> D[De-duplicate by sourceId, filter by JOB_KEYWORDS]
  D --> EM[Embed only jobs without a cached embedding]
  EM --> SC[Score vs active resume]
  SC --> UP[bulkWrite upsert<br/>$set content+score, $setOnInsert tracking fields]
  UP --> FIN[Finish FetchRun: success / partial / failed + per-source results]
```

### Cron scheduling workflow

`FETCH_CRON` (default `0 */6 * * *`) is validated at startup; an invalid expression disables auto-fetch with a warning. Each tick (`services/scheduler.js`) never throws and reports one of: `ran`, `skipped-db` (MongoDB down), `skipped-running` (previous run still going) or `error`. Runs interrupted by a crash are marked failed on the next start, and every run — cron, manual or CLI — is recorded in the `fetchruns` collection and shown on the Overview page.

## Resume matching methodology

Implemented in `services/matcher.js` (formula unchanged from the original project; a regression test pins it).

```
score = round( 100 × ( w_topic × topicalSimilarity + w_skill × skillRatio ) )
```

| Component | How it is computed | Weight |
|---|---|---|
| Topical similarity | Cosine similarity of the resume and job embeddings (all-MiniLM-L6-v2, 384-dim, L2-normalized) | 70% |
| Skill overlap | Word-boundary matches against a curated ~70-term skill list; `shared / max(6, shared)` so it saturates at 6 shared skills | 30% |
| **Fallback** (no embeddings) | TF-vector cosine similarity replaces the embedding term | 50 / 50 |

The match drawer shows the real numbers behind each score: each component's similarity, weight and point contribution; **matched skills** (in both texts); **skills in the posting but not found in your resume**; frequent job terms flagged by presence in your resume. Nothing is invented — every item is derived from the same inputs as the score. Only skills in the tracked list are compared, so it is a hint, not a full skills audit.

**Embedding & caching.** A job is embedded once, when first stored (text = title + description + tags, truncated to 2000 characters). A resume is embedded once, when saved. Activating another resume or saving a new one therefore only requires vector math over cached job embeddings — no model inference. Embeddings are stored with `select: false` so they are never sent to the browser. If the model cannot be loaded, scoring degrades to the keyword fallback and each job records `matchMethod: "keywords"`; jobs stored while the model was down get embedded on a later run.

## Installation

```bash
npm install
cp .env.example .env      # then edit
npm start                 # http://localhost:4000
npm run dev               # auto-restart (nodemon)
```

You need a MongoDB: local (`mongod`) or a free [Atlas](https://www.mongodb.com/cloud/atlas) cluster. The first run downloads the ~25 MB embedding model and caches it; without network access the app still works using the keyword fallback.

Useful scripts: `npm run seed:fetch` (one ingestion pass from the CLI), `npm run seed:demo` (insert fake demo jobs), `npm run audit:sources` (inspect live feed locations), `npm run lint`, `npm test`.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MONGO_URI` | `mongodb://127.0.0.1:27017/job-tracker` | MongoDB connection string (credentials are redacted in logs) |
| `PORT` | `4000` | HTTP port |
| `JOB_KEYWORDS` | `software engineer` | Comma-separated; a posting is kept if its title/tags contain any |
| `JOB_LOCATIONS` | `remote,india` | Reserved (kept from the original config) |
| `FETCH_CRON` | `0 */6 * * *` | Auto-fetch schedule |
| `SOURCE_TIMEOUT_MS` | `10000` | Per-source HTTP timeout (min 1000) |
| `MAX_RESUME_MB` | `5` | Max PDF size (max 25) |
| `CORS_ORIGINS` | *(empty)* | Allowed cross-origin browsers; empty = same-origin only |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `DEFAULT_LOCATION_FILTER` | `india` | `india` / `remote-india` / `worldwide` — default for the Location selector |
| `INDIA_ENTRY_FOCUS` | `true` | Keep fresher/intern/trainee/junior/associate software roles even if the title misses `JOB_KEYWORDS` |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | *(empty)* | Enable the Adzuna India source (free key). Never commit these |
| `ADZUNA_MAX_DAYS_OLD` | `30` | Only fetch Adzuna postings from the last N days (1–90) |

Invalid values stop startup with a clear message. `.env` is git-ignored; never commit it.

## API documentation

All responses are JSON; errors are `{ "error": "message" }` with an appropriate status (400 validation, 404, 409 conflict, 413 too large, 415 wrong file type, 422 unreadable content, 502 all sources failed, 503 database unavailable).

**Jobs**

| Method & path | Description |
|---|---|
| `GET /api/jobs` | List. Query: `q` (title/tags), `company`, `location` (text contained in the place), `locationScope=india\|remote-india\|worldwide`, `level=any\|fresher\|entry-level\|graduate-trainee\|software-developer-intern\|sde-intern\|junior-developer\|associate-engineer`, `includeTracked=1` (never hide jobs past *saved* — used by the board), `source`, `status`, `minScore`, `maxScore` (0–100), `followUp=due`, `sort=score\|posted\|created\|company`, `limit` (≤500). Omitting `locationScope` returns everything (v1.1 behaviour). Returns an array; total matches in `X-Total-Count`. |
| `GET /api/jobs/stats` | Counts per status + `total` (kept from v1). |
| `GET /api/jobs/location-summary` | Counts per location class, India, remote-India and experience-labelled jobs. |
| `GET /api/jobs/facets` | Distinct sources, companies, locations (for filters). |
| `GET /api/jobs/:id` | One job. |
| `GET /api/jobs/:id/match` | Explainable breakdown vs the active resume. |
| `PATCH /api/jobs/:id` | Update `status`, `notes` (≤5000 chars), `followUpAt` (date or `null`). Other fields are rejected. `appliedAt` is set the first time a job leaves *saved*. |
| `DELETE /api/jobs/:id` | Remove a job. |
| `POST /api/jobs/fetch` | Run ingestion now. `409` if one is running; `502` (with per-source errors) if every source failed. |

**Resumes**

| Method & path | Description |
|---|---|
| `GET /api/resumes` | List (no text/embeddings), `activeResumeId`, limits. |
| `GET /api/resumes/:id` | One resume incl. extracted text. |
| `POST /api/resumes/text` | `{ name, text }` (≥50 chars). Saves, activates, rescores. |
| `POST /api/resumes/upload` | multipart: `resume` (PDF) + optional `name`. Validated by extension, MIME **and** `%PDF-` signature, size-limited, held in memory only (never written to disk). |
| `PATCH /api/resumes/:id` | Rename. |
| `POST /api/resumes/:id/activate` | Make active and rescore. |
| `DELETE /api/resumes/:id` | Delete. |

**Analytics & system**

| Method & path | Description |
|---|---|
| `GET /api/analytics` | `totalJobs, saved, applications, interviews, offers, rejected, byStatus, followUpsDue, weekly[8]`. *Applications* = every job past *saved*; *weekly* counts the week a job was first marked applied. |
| `GET /api/sources` | Per-source health (`ok` / `error` / `unknown` / `disabled` with the reason), last successful fetch, schedule, whether a run is active. |
| `GET /api/fetch-runs?limit=` | Execution log of cron/manual/CLI runs. |
| `GET /api/config` | Non-secret dashboard settings (default location filter, whether Adzuna is enabled). Never includes keys. |
| `GET /api/health` | Liveness + DB state (503 when the DB is down). |

## Testing

```bash
npm test                                   # unit tests; MongoDB suites are skipped without a DB
TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm test   # + integration tests against a real MongoDB
npm run test:model                         # opt-in: real all-MiniLM-L6-v2 (needs network once)
npm run lint
```

Each integration test file creates and drops its own database. India-edition coverage: Indian city detection (all requested cities, alternate spellings and formats), look-alike rejection (Indiana, Kochi-Japan, Hyderabad-Pakistan), India-remote eligibility, Worldwide handling, missing locations, experience-level rules and suppression, the Adzuna adapter (including API-key redaction), per-source failure isolation, duplicate prevention, status/notes preservation across re-fetch and backfill, and search/filter combinations. General coverage: job-source adapters, API failure scenarios (down / malformed / transient), duplicate prevention, upserts and tracking-field protection, embedding caching, rescoring without model calls, cron tick behaviour, run locking, cosine similarity, score arithmetic, explanations, resume upload validation (type, spoofed content, empty, oversize, corrupt, text-less PDFs), status transitions, input validation, centralized error handling, DB-down behaviour and static-file exposure.

## Deployment

**Docker Compose (app + MongoDB):**

```bash
docker compose up --build        # http://localhost:4000
```

**Container only** (e.g. Render, Railway, Fly.io with MongoDB Atlas): build the `Dockerfile`, set `MONGO_URI` (and optionally `FETCH_CRON`, `JOB_KEYWORDS`) as platform secrets, expose port `4000`; `/api/health` is the health check. Persist `/app/node_modules/@xenova/transformers/.cache` to avoid re-downloading the model on each deploy. Run a **single instance**: the fetch lock is in-process (a second instance is still safe — the unique index prevents duplicates — but both would fetch).

CI (`.github/workflows/ci.yml`) installs, lints, runs the full test suite against a MongoDB service container, smoke-starts the server and builds the Docker image — no secrets required.

## Security notes

Config validated at startup · secrets never logged · uploads validated and memory-only · strict CSP / `nosniff` / frame denial · CORS closed by default · user search text is regex-escaped · job URLs restricted to http(s) and all text HTML-escaped in the UI · PATCH accepts only tracking fields · errors never expose stack traces. This app has **no authentication** — it is designed for personal/self-hosted use; put it behind auth or a private network before exposing it publicly.

## Known limitations

- **India coverage depends on the sources.** Arbeitnow and RemoteOK contain few Indian jobs; enable Adzuna for real coverage. Even then, one free API is not the whole Indian market.
- **Location is text-derived.** A posting with a vague or missing location can't be placed; it is shown as *not stated*, not guessed. Towns missing from the city list read as "outside India" (with the reason shown).
- **Experience level is wording-based.** Short descriptions (Adzuna snippets) carry less signal; unlabeled doesn't mean senior.

- Single-user, no auth.
- Scoring is a text-similarity heuristic; the skill list is a fixed dictionary (~70 terms).
- `pdf-parse` (old pdf.js) cannot read some modern or scanned PDFs; those return a clear 422 — paste the text instead.
- Only the first 2000 characters of a posting are embedded.
- New postings land in *Saved* automatically (original behaviour), so "Saved" counts everything collected and not yet acted on.
- The in-process fetch lock does not coordinate multiple server instances.

## Job data sources

Arbeitnow and RemoteOK are free, keyless and have no restrictive scraping terms. Avoid scraping LinkedIn/Indeed (ToS); for broader coverage consider ToS-compliant APIs such as Adzuna.
