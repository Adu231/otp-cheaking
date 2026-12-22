const express = require('express');
const router = express.Router();
const gatewayController = require('../controllers/gatewayController');
const gatewayAuth = require('../middleware/gatewayAuth');
const { gatewayLimiter } = require('../middleware/rateLimiter');

// Android Gateway polling, status, and read-only queue inspection endpoints
router.use(gatewayLimiter);
router.get('/pending', gatewayAuth, gatewayController.getPendingTasks);
router.post('/status', gatewayAuth, gatewayController.updateStatus);
router.get('/queue-status', gatewayAuth, gatewayController.getQueueStatus);

module.exports = router;

