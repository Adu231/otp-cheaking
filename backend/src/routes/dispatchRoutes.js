const express = require('express');
const router = express.Router();
const dispatchController = require('../controllers/dispatchController');
const dispatchAuth = require('../middleware/dispatchAuth');
const { dispatchLimiter } = require('../middleware/rateLimiter');

// Server-to-server dispatch-only SMS API
router.use(dispatchLimiter);
router.post('/sms', dispatchAuth, dispatchController.enqueueSms);

module.exports = router;

