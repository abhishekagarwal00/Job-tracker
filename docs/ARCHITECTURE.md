# Architecture

## Layers

| Layer | Files | Responsibility |
|---|---|---|
| Entry | `server.js` | Validate config, start HTTP immediately, connect MongoDB in the background with retry, start cron, graceful shutdown |
| App factory | `app.js` | Builds the Express app without listening (tests mount it directly) |
| Config | `config/env.js`, `config/db.js` | Pure env validation; Mongo connect with capped backoff (never `process.exit`) |
| Middleware | `middleware/*` | Security headers, CORS allow-list, `requireDb` (503 fast), centralized error handler |
| Routes | `routes/*` | Thin HTTP layer: parse + validate, call services |
| Services | `services/*` | Business logic: sources, fetcher, matcher, embeddings, analytics, scheduler, resume service |
| Models | `models/*` | `Job`, `Resume`, `Settings` (active resume pointer), `FetchRun` (execution log) |
| Frontend | `public/` | Native ES modules: `api.js`, `utils.js`, `views/*` (overview, board, jobsList, resumes, drawer, filters) |

## Design decisions

- **One scoring code path.** `matcher.computeScoreParts` produces every intermediate value; both the stored score and the user-facing explanation come from it, so they cannot drift (tested).
- **Failure isolation.** `runSource` converts any source failure (timeout, HTTP error, malformed payload) into a result object; the fetcher aggregates them into `success | partial | failed`.
- **Idempotency.** `bulkWrite` upserts keyed on a unique `sourceId`. Content/score fields go in `$set`; tracking fields (`status`, `notes`, `appliedAt`, `followUpAt`) only in `$setOnInsert`. Concurrent insert races hit the unique index and are tolerated.
- **Embedding cache.** Job and resume vectors are stored on their documents (`select: false`); only jobs lacking a vector are embedded; rescoring is vector math only.
- **Graceful degradation.** Model unavailable → keyword fallback; DB unavailable → API serves 503 and the cron tick skips; one source down → partial run.
- **No file storage.** PDFs are parsed from memory; only text is stored.
- **CSP-clean UI.** No inline scripts/styles; dynamic sizes use the CSSOM.
- **Known quirk handled:** `pdf-parse`'s bundled pdf.js misreads Buffers that are views into a pooled ArrayBuffer; the route passes it a fresh exact-size copy (regression-tested).

## Data model

- `Job`: `sourceId` (unique), `source`, content fields, `matchScore/matchedKeywords/matchMethod`, `embedding[384]`, `status`, `notes`, `appliedAt`, `followUpAt`. Indexes: status+score, postedAt, appliedAt, followUpAt.
- `Resume`: `name`, `rawText`, `skills`, `source`, file info, `embedding[384]`.
- `Settings`: singleton `{ activeResumeId }`.
- `FetchRun`: trigger, timestamps, status, per-source results, counts, error.

## India edition additions

- `services/location.js` and `services/experienceLevel.js` are pure functions (no DB, no network) combined by `services/classify.js`. They run on every upsert (`$set` of derived fields only) and in `services/backfill.js` at startup for jobs stored before the upgrade (selected by `classifierVersion`, idempotent, writes only classification fields).
- Source registry entries can declare `configure(config)`; disabled sources (no Adzuna key) are skipped at fetch time and reported as `disabled` with the reason. Credentials live only in env and are redacted from stored error messages.
- Filters are query-time: `locationScope` and `level` narrow discovery; `includeTracked=1` keeps any job past *saved* visible so tracking is never hidden. Nothing is deleted or re-written by filtering, and analytics ignore filters.
- Fields added to `Job`: `locationScope, inIndia, indiaRemoteEligible, locationCity, locationRegion, locationEvidence, levels[], levelEvidence[], experienceMinYears, jobTypes[], classifierVersion`.
