const mongoose = require('mongoose');

// One document per ingestion run (cron or manual) — the execution log shown
// in the UI and used to report "last successful fetch" and per-source health.
const sourceResultSchema = new mongoose.Schema(
  {
    source: { type: String, required: true },
    ok: { type: Boolean, required: true },
    fetched: { type: Number, default: 0 },
    error: { type: String, default: null },
    durationMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const fetchRunSchema = new mongoose.Schema(
  {
    trigger: { type: String, enum: ['cron', 'manual', 'cli'], required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    status: { type: String, enum: ['running', 'success', 'partial', 'failed'], default: 'running' },
    sources: { type: [sourceResultSchema], default: [] },
    fetched: { type: Number, default: 0 },
    keptAfterFilter: { type: Number, default: 0 },
    inserted: { type: Number, default: 0 },
    updated: { type: Number, default: 0 },
    error: { type: String, default: null },
  },
  { timestamps: false }
);

fetchRunSchema.index({ startedAt: -1 });

module.exports = mongoose.model('FetchRun', fetchRunSchema);
