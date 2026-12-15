const crypto = require('crypto');

/**
 * Constant-time token comparison using SHA-256 digests so lengths are not leaked.
 * @param {string} provided
 * @param {string} expected
 * @returns {boolean}
 */
const safeTokenEquals = (provided, expected) => {
  const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
};

module.exports = {
  safeTokenEquals
};

