const express = require('express');
const router = express.Router();
const dispatchController = require('../controllers/dispatchController');
const dispatchAuth = require('../middleware/dispatchAuth');

// Server-to-server dispatch-only SMS API
router.post('/sms', dispatchAuth, dispatchController.enqueueSms);

module.exports = router;

