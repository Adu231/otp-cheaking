const crypto = require('crypto');
const { sendError } = require('../utils/responseHandler');

/**
 * Constant-time token comparison using SHA-256 digests so lengths are not leaked.
 */
const safeTokenEquals = (provided, expected) => {
  const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
};

/**
 * Sanitize optional client-supplied gateway identifier for operational logging only.
 * Note: x-gateway-id is NOT an authentication credential.
 */
const sanitizeGatewayId = (rawId) => {
  if (typeof rawId !== 'string') return 'unidentified-gateway';
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 64) return 'unidentified-gateway';
  return /^[a-zA-Z0-9._:-]+$/.test(trimmed) ? trimmed : 'unidentified-gateway';
};

/**
 * Gateway Authentication Middleware (Fail-Closed)
 * Validates incoming requests from the Android SMS Gateway Flutter client.
 */
const gatewayAuth = (req, res, next) => {
  const configuredToken =
    typeof process.env.GATEWAY_SECRET_TOKEN === 'string'
      ? process.env.GATEWAY_SECRET_TOKEN.trim()
      : '';

  // Fail closed: refuse all gateway operations when server-side secret is missing
  if (!configuredToken) {
    return sendError(
      res,
      'Gateway authentication is not configured on the server.',
      null,
      503
    );
  }

  // Extract token from 'x-gateway-token' header or Authorization Bearer header
  let clientToken = req.headers['x-gateway-token'];
  if (!clientToken && typeof req.headers.authorization === 'string') {
    if (req.headers.authorization.startsWith('Bearer ')) {
      clientToken = req.headers.authorization.slice(7);
    } else {
      clientToken = req.headers.authorization;
    }
  }

  if (typeof clientToken !== 'string' || clientToken.trim().length === 0) {
    return sendError(
      res,
      'Unauthorized gateway device. Missing gateway credentials.',
      null,
      401
    );
  }

  if (!safeTokenEquals(clientToken.trim(), configuredToken)) {
    return sendError(
      res,
      'Unauthorized gateway device. Invalid gateway credentials.',
      null,
      401
    );
  }

  // Operational metadata only; not used as an authentication factor
  req.gatewayId = sanitizeGatewayId(req.headers['x-gateway-id']);
  next();
};

module.exports = gatewayAuth;

