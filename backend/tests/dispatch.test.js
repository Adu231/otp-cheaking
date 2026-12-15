const assert = require('assert');
const SMSLog = require('../src/models/SMSLog');
const dispatchAuth = require('../src/middleware/dispatchAuth');
const { enqueueSms } = require('../src/controllers/dispatchController');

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
  // --- 1. dispatchAuth tests ---
  delete process.env.DISPATCH_API_SECRET;
  process.env.GATEWAY_SECRET_TOKEN = 'gateway-only-secret';

  // Missing DISPATCH_API_SECRET -> 503 fail-closed
  {
    const res = makeRes();
    let nextCalled = false;
    dispatchAuth({ headers: { authorization: 'Bearer anything' } }, res, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.success, false);
  }

  // Whitespace DISPATCH_API_SECRET -> 503 fail-closed
  process.env.DISPATCH_API_SECRET = '   ';
  {
    const res = makeRes();
    let nextCalled = false;
    dispatchAuth({ headers: { authorization: 'Bearer    ' } }, res, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 503);
  }

  process.env.DISPATCH_API_SECRET = 'dispatch-super-secret-value';

  // Missing Authorization header -> 401
  {
    const res = makeRes();
    let nextCalled = false;
    dispatchAuth({ headers: { 'x-gateway-token': 'gateway-only-secret' } }, res, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
  }

  // GATEWAY_SECRET_TOKEN rejected as Bearer token -> 401
  {
    const res = makeRes();
    let nextCalled = false;
    dispatchAuth({ headers: { authorization: 'Bearer gateway-only-secret' } }, res, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
  }

  // Valid DISPATCH_API_SECRET Bearer token -> next()
  {
    const res = makeRes();
    let nextCalled = false;
    dispatchAuth(
      { headers: { authorization: 'Bearer dispatch-super-secret-value' } },
      res,
      () => {
        nextCalled = true;
      }
    );
    assert.strictEqual(nextCalled, true);
  }

  // --- 2. enqueueSms validation, queueing, and idempotency tests ---
  const store = [];
  const origFindOne = SMSLog.findOne;
  const origCreate = SMSLog.create;
  const origConsoleLog = console.log;
  const loggedLines = [];
  console.log = (...args) => loggedLines.push(args.join(' '));

  SMSLog.findOne = async (query) => {
    return store.find((doc) => doc.clientReferenceId === query.clientReferenceId) || null;
  };
  SMSLog.create = async (doc) => {
    if (doc.clientReferenceId && store.some((d) => d.clientReferenceId === doc.clientReferenceId)) {
      const dupErr = new Error('Duplicate key');
      dupErr.code = 11000;
      throw dupErr;
    }
    const saved = { ...doc };
    store.push(saved);
    return saved;
  };

  try {
    // Invalid phone -> 400
    {
      const res = makeRes();
      await enqueueSms({ body: { to: '12345', message: 'Hello' } }, res);
      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.body.success, false);
    }

    // Empty message -> 400
    {
      const res = makeRes();
      await enqueueSms({ body: { to: '9876543210', message: '   ' } }, res);
      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.body.success, false);
    }

    // Oversized message (> 480 chars) -> 400
    {
      const res = makeRes();
      await enqueueSms({ body: { to: '9876543210', message: 'A'.repeat(481) } }, res);
      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.body.success, false);
    }

    // Empty clientReferenceId -> 400
    {
      const res = makeRes();
      await enqueueSms(
        { body: { to: '9876543210', message: 'Your OTP is 4829', clientReferenceId: '   ' } },
        res
      );
      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.body.success, false);
    }

    // Valid dispatch -> 202 Queued, phone normalized, OTP not logged
    let firstMessageId = null;
    {
      const res = makeRes();
      await enqueueSms(
        {
          body: {
            to: '9876543210',
            message: 'Your DharRide code is 4829',
            clientReferenceId: 'otp-req-001'
          }
        },
        res
      );
      assert.strictEqual(res.statusCode, 202);
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(res.body.status, 'Queued');
      assert.ok(res.body.messageId.startsWith('gw_'));
      firstMessageId = res.body.messageId;

      assert.strictEqual(store.length, 1);
      assert.strictEqual(store[0].mobileNumber, '+919876543210');
      assert.strictEqual(store[0].provider, 'AndroidGateway');
      assert.strictEqual(store[0].messageStatus, 'Queued');
      assert.strictEqual(store[0].clientReferenceId, 'otp-req-001');
      assert.ok(!loggedLines.join('\n').includes('4829'));
    }

    // Repeated clientReferenceId -> 202 deduplicated, no duplicate SMSLog
    {
      const res = makeRes();
      await enqueueSms(
        {
          body: {
            to: '+919876543210',
            message: 'Your DharRide code is 4829',
            clientReferenceId: 'otp-req-001'
          }
        },
        res
      );
      assert.strictEqual(res.statusCode, 202);
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(res.body.messageId, firstMessageId);
      assert.strictEqual(res.body.deduplicated, true);
      assert.strictEqual(store.length, 1);
    }
  } finally {
    SMSLog.findOne = origFindOne;
    SMSLog.create = origCreate;
    console.log = origConsoleLog;
  }

  console.log('ALL_DISPATCH_PHASE2_1_TESTS_PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

