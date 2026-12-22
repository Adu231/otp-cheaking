const connectDatabase = require('../src/config/database');
const app = require('../src/app');

/**
 * Vercel Serverless Function entrypoint.
 * Ensures MongoDB connection is established/reused before delegating to Express.
 */
module.exports = async (req, res) => {
  await connectDatabase();
  return app(req, res);
};

