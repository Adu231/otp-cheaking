const assert = require('assert');
const http = require('http');
const app = require('../src/app');
const SMSLog = require('../src/models/SMSLog');

const matchesFilter = (doc, filter) => {
  if (filter.provider && doc.provider !== filter.provider) return false;
  if (filter.messageStatus && doc.messageStatus !== filter.messageStatus) return false;
  if (filter.dispatchClaimedAt && filter.dispatchClaimedAt.$lt) {
    if (!doc.dispatchClaimedAt || doc.dispatchClaimedAt >= filter.dispatchClaimedAt.$lt) return false;
  }
  if (filter.claimAttempts) {
    if (filter.claimAttempts.$lt !== undefined && !(doc.claimAttempts < filter.claimAttempts.$lt)) return false;
    if (filter.claimAttempts.$exists === false && doc.claimAttempts !== undefined) return false;
  }
  if (filter.$or) {
    return filter.$or.some((sub) => matchesFilter(doc, sub));
  }
  return true;
};

async function runTests() {
  const originalEnvToken = process.env.GATEWAY_SECRET_TOKEN;
  const origCountDocuments = SMSLog.countDocuments;
  const origFindOneAndUpdate = SMSLog.findOneAndUpdate;
  const origUpdateMany = SMSLog.updateMany;
  const origCreate = SMSLog.create;
  const origSave = SMSLog.prototype.save;

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Fail-closed when GATEWAY_SECRET_TOKEN is missing -> HTTP 503
    delete process.env.GATEWAY_SECRET_TOKEN;
    {
      const res = await fetch(`${baseUrl}/api/gateway/queue-status`, {
        headers: { 'x-gateway-token': 'any-token' }
      });
      assert.strictEqual(res.status, 503);
    }

    // 2. Reject invalid/missing token -> HTTP 401
    process.env.GATEWAY_SECRET_TOKEN = 'test-gateway-secret';
    {
      const resMissing = await fetch(`${baseUrl}/api/gateway/queue-status`);
      assert.strictEqual(resMissing.status, 401);

      const resInvalid = await fetch(`${baseUrl}/api/gateway/queue-status`, {
        headers: { 'x-gateway-token': 'wrong-secret' }
      });
      assert.strictEqual(resInvalid.status, 401);
    }

    // 3. Valid token -> counts match 90s timeout & 3-attempt eligibility, zero mutations
    const now = Date.now();
    const initialDocs = [
      // Queued (eligible)
      { provider: 'AndroidGateway', messageStatus: 'Queued', claimAttempts: 0 },
      { provider: 'AndroidGateway', messageStatus: 'Queued', claimAttempts: 1 },
      // Expired Claimed with < 3 attempts (reclaimable + claimable)
      { provider: 'AndroidGateway', messageStatus: 'Claimed', dispatchClaimedAt: new Date(now - 95 * 1000), claimAttempts: 1 },
      { provider: 'AndroidGateway', messageStatus: 'Claimed', dispatchClaimedAt: new Date(now - 120 * 1000), claimAttempts: undefined },
      // Expired Claimed with >= 3 attempts (NOT reclaimable, NOT claimable)
      { provider: 'AndroidGateway', messageStatus: 'Claimed', dispatchClaimedAt: new Date(now - 120 * 1000), claimAttempts: 3 },
      // Active Claimed (< 90s lease, NOT reclaimable)
      { provider: 'AndroidGateway', messageStatus: 'Claimed', dispatchClaimedAt: new Date(now - 30 * 1000), claimAttempts: 1 },
      // Failed
      { provider: 'AndroidGateway', messageStatus: 'Failed', claimAttempts: 3 },
      // Different provider (excluded)
      { provider: 'SMSGate', messageStatus: 'Queued', claimAttempts: 0 }
    ];
    const snapshot = JSON.stringify(initialDocs);

    let countCalls = 0;
    SMSLog.countDocuments = async (filter) => {
      countCalls += 1;
      return initialDocs.filter((doc) => matchesFilter(doc, filter)).length;
    };
    SMSLog.findOneAndUpdate = async () => {
      throw new Error('findOneAndUpdate must not be called by queue-status');
    };
    SMSLog.updateMany = async () => {
      throw new Error('updateMany must not be called by queue-status');
    };
    SMSLog.create = async () => {
      throw new Error('create must not be called by queue-status');
    };
    SMSLog.prototype.save = async () => {
      throw new Error('save must not be called by queue-status');
    };

    {
      const res = await fetch(`${baseUrl}/api/gateway/queue-status`, {
        headers: { 'x-gateway-token': 'test-gateway-secret' }
      });
      const body = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(body.success, true);
      assert.deepStrictEqual(body.data, {
        queued: 2,
        claimable: 4,
        reclaimableClaimed: 2,
        failed: 1
      });
      assert.strictEqual(countCalls, 4);
      assert.strictEqual(JSON.stringify(initialDocs), snapshot);
    }

    console.log('ALL_QUEUE_STATUS_TESTS_PASSED');
  } finally {
    SMSLog.countDocuments = origCountDocuments;
    SMSLog.findOneAndUpdate = origFindOneAndUpdate;
    SMSLog.updateMany = origUpdateMany;
    SMSLog.create = origCreate;
    SMSLog.prototype.save = origSave;
    if (originalEnvToken === undefined) {
      delete process.env.GATEWAY_SECRET_TOKEN;
    } else {
      process.env.GATEWAY_SECRET_TOKEN = originalEnvToken;
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('TEST_FAILED:', err);
  process.exit(1);
});

