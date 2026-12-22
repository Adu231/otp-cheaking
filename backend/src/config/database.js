const mongoose = require('mongoose');
const dns = require('dns');

// Automatically configure public DNS servers on local/non-Vercel environments
// to resolve MongoDB SRV records reliably (prevents querySrv ECONNREFUSED on Windows/ISP routers)
if (!process.env.VERCEL) {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  } catch (dnsError) {
    console.warn('[DATABASE] Could not set custom DNS servers:', dnsError.message);
  }
}

const globalCache = global.__smsgateMongooseCache || (global.__smsgateMongooseCache = {
  conn: null,
  promise: null
});

const connectDatabase = async () => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    console.warn(
      '\x1b[33m%s\x1b[0m',
      '[DATABASE WARNING] MONGODB_URI is not set in environment variables. Database features will be unavailable until configured.'
    );
    return null;
  }

  if (mongoose.connection.readyState === 1) {
    globalCache.conn = mongoose.connection;
    return globalCache.conn;
  }

  try {
    if (!globalCache.promise) {
      const options = {
        serverSelectionTimeoutMS: 15000
      };

      // If MONGODB_URI does not contain an explicit database path, default to 'otp_checking'
      if (!uri.match(/mongodb(?:\+srv)?:\/\/[^\/]+\/([a-zA-Z0-9_\-]+)/)) {
        options.dbName = 'otp_checking';
      }

      globalCache.promise = mongoose.connect(uri, options).then((conn) => {
        console.log(`[DATABASE] MongoDB Connected: ${conn.connection.host} (Database: ${conn.connection.name})`);
        return conn.connection;
      });
    }

    globalCache.conn = await globalCache.promise;
    return globalCache.conn;
  } catch (error) {
    globalCache.promise = null;
    globalCache.conn = null;
    console.error(`[DATABASE ERROR] Failed to connect to MongoDB: ${error.message}`);
    // Do not crash the entire process so users can inspect configuration
    return null;
  }
};

mongoose.connection.on('disconnected', () => {
  globalCache.conn = null;
  globalCache.promise = null;
  console.warn('[DATABASE] MongoDB connection disconnected.');
});

mongoose.connection.on('error', (err) => {
  console.error(`[DATABASE ERROR] MongoDB runtime error: ${err.message}`);
});

module.exports = connectDatabase;

