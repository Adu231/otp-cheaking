const assert = require('assert');
const http = require('http');
const mongoose = require('mongoose');
const app = require('../src/app');

async function runTests() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const originalReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  const originalDbDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'db');

  const restoreConnectionProps = () => {
    if (originalReadyStateDesc) {
      Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDesc);
    } else {
      delete mongoose.connection.readyState;
    }
    if (originalDbDesc) {
      Object.defineProperty(mongoose.connection, 'db', originalDbDesc);
    } else {
      delete mongoose.connection.db;
    }
  };

  try {
    // 1. Disconnected state -> HTTP 503
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => 0
    });
    {
      const res = await fetch(`${baseUrl}/api/ready`);
      const body = await res.json();
      assert.strictEqual(res.status, 503);
      assert.deepStrictEqual(body, {
        status: 'not_ready',
        database: 'disconnected'
      });
    }

    // 2. Connected state with successful ping -> HTTP 200
    let pingCalled = false;
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => 1
    });
    Object.defineProperty(mongoose.connection, 'db', {
      configurable: true,
      get: () => ({
        admin: () => ({
          ping: async () => {
            pingCalled = true;
            return { ok: 1 };
          }
        })
      })
    });
    {
      const res = await fetch(`${baseUrl}/api/ready`);
      const body = await res.json();
      assert.strictEqual(pingCalled, true);
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(body, {
        status: 'ready',
        database: 'connected'
      });
    }

    // 3. Connected readyState but ping fails -> HTTP 503
    Object.defineProperty(mongoose.connection, 'db', {
      configurable: true,
      get: () => ({
        admin: () => ({
          ping: async () => {
            throw new Error('ping timeout');
          }
        })
      })
    });
    {
      const res = await fetch(`${baseUrl}/api/ready`);
      const body = await res.json();
      assert.strictEqual(res.status, 503);
      assert.deepStrictEqual(body, {
        status: 'not_ready',
        database: 'disconnected'
      });
    }

    console.log('ALL_READY_ENDPOINT_TESTS_PASSED');
  } finally {
    restoreConnectionProps();
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('TEST_FAILED:', err);
  process.exit(1);
});

