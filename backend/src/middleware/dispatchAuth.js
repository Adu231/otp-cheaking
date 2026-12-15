const { sendError } = require('../utils/responseHandler');
const { safeTokenEquals } = require('../utils/tokenUtils');

/**
 * Dispatch API Authentication Middleware (Fail-Closed)
 * Validates incoming server-to-server dispatch requests using DISPATCH_API_SECRET.
 * Completely separate from GATEWAY_SECRET_TOKEN used by Android devices.
 */
const dispatchAuth = (req, res, next) => {
  const configuredSecret =
    typeof process.env.DISPATCH_API_SECRET === 'string'
      ? process.env.DISPATCH_API_SECRET.trim()
      : '';

  if (!configuredSecret) {
    return sendError(
      res,
      'Dispatch API authentication is not configured on the server.',
      null,
      503
    );
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return sendError(
      res,
      'Unauthorized dispatch client. Missing Bearer credentials.',
      null,
      401
    );
  }

  const clientToken = authHeader.slice(7).trim();
  if (!clientToken || !safeTokenEquals(clientToken, configuredSecret)) {
    return sendError(
      res,
      'Unauthorized dispatch client. Invalid credentials.',
      null,
      401
    );
  }

  next();
};

module.exports = dispatchAuth;

