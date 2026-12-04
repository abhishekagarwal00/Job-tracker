const mongoose = require('mongoose');

// Each saved resume is its own document (auto ObjectId), so a user can keep
// several — e.g. one tailored for backend roles, one for frontend — and
// switch which one is "active" for scoring. See models/Settings.js.
const resumeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    rawText: { type: String, default: '', select: false },
    skills: { type: [String], default: [] }, // skills found in the text by the matcher's dictionary

    // Where it came from + file info shown in the UI. The PDF itself is NOT
    // stored; only extracted text is kept (nothing on disk to protect).
    source: { type: String, enum: ['text', 'pdf'], default: 'text' },
    fileName: { type: String, default: '' },
    fileSize: { type: Number, default: 0 }, // bytes
    pageCount: { type: Number, default: 0 },
    wordCount: { type: Number, default: 0 },

    // Cached sentence embedding (384-dim, from all-MiniLM-L6-v2), computed
    // once when the resume is saved.
    embedding: { type: [Number], default: [], select: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Resume', resumeSchema);
