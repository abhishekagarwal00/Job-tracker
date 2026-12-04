const express = require('express');
const router = express.Router();
const { getAnalytics } = require('../services/analytics');
const { asyncHandler } = require('../middleware/errorHandler');

// GET /api/analytics — totals, status distribution, weekly application activity
router.get('/', asyncHandler(async (req, res) => res.json(await getAnalytics())));

module.exports = router;
