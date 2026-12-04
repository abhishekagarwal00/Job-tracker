const mongoose = require('mongoose');

const STATUSES = ['saved', 'applied', 'interview', 'offer', 'rejected'];

const jobSchema = new mongoose.Schema(
  {
    // Identity from the source API — used to dedupe on re-fetch
    sourceId: { type: String, required: true, unique: true },
    source: { type: String, required: true, index: true }, // e.g. 'arbeitnow', 'remoteok'

    title: { type: String, required: true },
    company: { type: String, default: 'Unknown' },
    location: { type: String, default: 'Not specified' },
    remote: { type: Boolean, default: false },
    url: { type: String, required: true },
    description: { type: String, default: '' },
    tags: { type: [String], default: [] },
    postedAt: { type: Date },

    // Source-provided job types (e.g. Arbeitnow "job_types"), used as classification evidence.
    jobTypes: { type: [String], default: [] },

    // Derived by services/classify.js (location + experience level). These never
    // touch tracking fields and are recomputed on every fetch / startup backfill.
    locationScope: { type: String, enum: ['india', 'india-remote', 'worldwide-remote', 'remote-restricted', 'remote-unspecified', 'other-location', 'unknown'], default: 'unknown' },
    inIndia: { type: Boolean, default: false },
    indiaRemoteEligible: { type: Boolean, default: false },
    locationCity: { type: String, default: null },
    locationRegion: { type: String, default: null },
    locationEvidence: { type: String, default: '' },
    levels: { type: [String], default: [] },
    levelEvidence: { type: [String], default: [] },
    experienceMinYears: { type: Number, default: null },
    classifierVersion: { type: Number, default: 0 },

    // Resume-match scoring (0-100), recomputed whenever the active resume changes.
    // This is a text-similarity heuristic, NOT a hiring-probability estimate.
    matchScore: { type: Number, default: null },
    matchedKeywords: { type: [String], default: [] },
    matchMethod: { type: String, enum: ['embeddings', 'keywords', 'none'], default: 'none' },

    // Cached sentence embedding (384-dim, from all-MiniLM-L6-v2), computed
    // once at fetch time so resume rescoring never needs to re-embed jobs.
    embedding: { type: [Number], default: [], select: false },

    // Tracking
    status: { type: String, enum: STATUSES, default: 'saved' },
    notes: { type: String, default: '', maxlength: 5000 },
    appliedAt: { type: Date, default: null },
    followUpAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Query-path indexes (board listing, filters, analytics).
jobSchema.index({ status: 1, matchScore: -1 });
jobSchema.index({ postedAt: -1 });
jobSchema.index({ appliedAt: 1 });
jobSchema.index({ followUpAt: 1 });
jobSchema.index({ inIndia: 1, postedAt: -1 });
jobSchema.index({ indiaRemoteEligible: 1 });
jobSchema.index({ levels: 1 });
jobSchema.index({ locationScope: 1 });

jobSchema.statics.STATUSES = STATUSES;

module.exports = mongoose.model('Job', jobSchema);
