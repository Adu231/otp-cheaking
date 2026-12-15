const assert = require('assert');
const SMSLog = require('../src/models/SMSLog');
const { getPendingTasks } = require('../src/controllers/gatewayController');
const { enqueueSms } = require('../src/controllers/dispatchController');
const {
  apiLimiter,
  gatewayLimiter,
  dispatchLimiter
} = require('../src/middleware/rateLimiter');

const makeRes = () => {
  const res = { statusCode: null, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    return res;
  };
  return res;
};

async function runTests() {
  // --- 1. Claim-lease recovery, concurrent claims, and retry limits ---
  const origUpdateMany = SMSLog.updateMany;
  const origFindOneAndUpdate = SMSLog.findOneAndUpdate;
  const origConsoleLog = console.log;
  console.log = () => {};

  let jobs = [];

  // In-memory atomic simulation of MongoDB updateMany & findOneAndUpdate
  SMSLog.updateMany = async (filter, update) => {
    const expiry = filter.dispatchClaimedAt.$lt;
    const minAttempts = filter.claimAttempts.$gte;
    let modified = 0;
    for (const job of jobs) {
      if (
        job.provider === filter.provider &&
        job.messageStatus === 'Claimed' &&
        job.dispatchClaimedAt < expiry &&
        (job.claimAttempts || 0) >= minAttempts
      ) {
        Object.assign(job, update.$set);
        modified++;
      }
    }
    return { modifiedCount: modified };
  };

  SMSLog.findOneAndUpdate = async (filter, update) => {
    const claimedBranch = filter.$or[1];
    const expiry = claimedBranch.dispatchClaimedAt.$lt;
    const maxAttempts = claimedBranch.$or[0].claimAttempts.$lt;

    const match = jobs.find((job) => {
      if (job.provider !== filter.provider) return false;
      if (job.messageStatus === 'Queued') return true;
      if (
        job.messageStatus === 'Claimed' &&
        job.dispatchClaimedAt < expiry &&
        (job.claimAttempts || 0) < maxAttempts
      ) {
        return true;
      }
      return false;
    });

    if (!match) return null;
    Object.assign(match, update.$set);
    match.claimAttempts = (match.claimAttempts || 0) + (update.$inc.claimAttempts || 0);
    return { ...match };
  };

  try {
    // (a) Expired lease recovery (Claimed > 90s ago, claimAttempts: 1 -> reclaimed, claimAttempts: 2)
    jobs = [
      {
        provider: 'AndroidGateway',
        providerMessageId: 'gw_expired_1',
        mobileNumber: '+919876543210',
        message: 'Hello, code: 1111',
        messageStatus: 'Claimed',
        dispatchClaimedAt: new Date(Date.now() - 120 * 1000),
        claimAttempts: 1
      }
    ];
    {
      const res = makeRes();
      await getPendingTasks({ gatewayId: 'gw-device-a' }, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.tasks.length, 1);
      assert.strictEqual(res.body.tasks[0].id, 'gw_expired_1');
      assert.strictEqual(jobs[0].claimAttempts, 2);
      assert.strictEqual(jobs[0].claimedBy, 'gw-device-a');
    }

    // (b) Concurrent claims: only one poller wins the active job, second gets 0 tasks
    jobs = [
      {
        provider: 'AndroidGateway',
        providerMessageId: 'gw_queued_1',
        mobileNumber: '+919876543210',
        message: 'Hello, code: 2222',
        messageStatus: 'Queued',
        dispatchClaimedAt: null,
        claimAttempts: 0
      }
    ];
    {
      const res1 = makeRes();
      const res2 = makeRes();
      await Promise.all([
        getPendingTasks({ gatewayId: 'gw-device-1' }, res1),
        getPendingTasks({ gatewayId: 'gw-device-2' }, res2)
      ]);
      const totalClaimed = res1.body.tasks.length + res2.body.tasks.length;
      assert.strictEqual(totalClaimed, 1);
      assert.strictEqual(jobs[0].messageStatus, 'Claimed');
      assert.strictEqual(jobs[0].claimAttempts, 1);
    }

    // (c) Retry limit: expired Claimed job with claimAttempts >= 3 is marked Failed, not reclaimed
    jobs = [
      {
        provider: 'AndroidGateway',
        providerMessageId: 'gw_maxed_1',
        mobileNumber: '+919876543210',
        message: 'Hello, code: 3333',
        messageStatus: 'Claimed',
        dispatchClaimedAt: new Date(Date.now() - 120 * 1000),
        claimAttempts: 3
      }
    ];
    {
      const res = makeRes();
      await getPendingTasks({ gatewayId: 'gw-device-a' }, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.tasks.length, 0);
      assert.strictEqual(jobs[0].messageStatus, 'Failed');
    }
  } finally {
    SMSLog.updateMany = origUpdateMany;
    SMSLog.findOneAndUpdate = origFindOneAndUpdate;
    console.log = origConsoleLog;
  }

  // --- 2. Rate-limiter scope & independence ---
  assert.strictEqual(typeof apiLimiter, 'function');
  assert.strictEqual(typeof gatewayLimiter, 'function');
  assert.strictEqual(typeof dispatchLimiter, 'function');
  assert.notStrictEqual(gatewayLimiter, apiLimiter);
  assert.notStrictEqual(dispatchLimiter, apiLimiter);

  // --- 3. Concurrent idempotency race (11000 duplicate-key recovery) ---
  const origFindOne = SMSLog.findOne;
  const origCreate = SMSLog.create;
  console.log = () => {};
  const idempStore = [];
  let findCalls = 0;

  SMSLog.findOne = async (query) => {
    findCalls++;
    // First 2 pre-checks return null to simulate simultaneous arrival before insert
    if (findCalls <= 2) return null;
    return idempStore.find((d) => d.clientReferenceId === query.clientReferenceId) || null;
  };
  SMSLog.create = async (doc) => {
    if (idempStore.some((d) => d.clientReferenceId === doc.clientReferenceId)) {
      const err = new Error('E11000 duplicate key');
      err.code = 11000;
      throw err;
    }
    idempStore.push({ ...doc });
    return doc;
  };

  try {
    const resA = makeRes();
    const resB = makeRes();
    await Promise.all([
      enqueueSms(
        { body: { to: '9876543210', message: 'Code 9999', clientReferenceId: 'race-ref-1' } },
        resA
      ),
      enqueueSms(
        { body: { to: '9876543210', message: 'Code 9999', clientReferenceId: 'race-ref-1' } },
        resB
      )
    ]);

    assert.strictEqual(resA.statusCode, 202);
    assert.strictEqual(resB.statusCode, 202);
    assert.strictEqual(resA.body.messageId, resB.body.messageId);
    assert.strictEqual(idempStore.length, 1);
    assert.ok(resA.body.deduplicated === true || resB.body.deduplicated === true);
  } finally {
    SMSLog.findOne = origFindOne;
    SMSLog.create = origCreate;
    console.log = origConsoleLog;
  }

  console.log('ALL_RELIABILITY_PHASE2_2_TESTS_PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

