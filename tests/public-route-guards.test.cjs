const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

function loadLimiter() {
  const start = source.indexOf('function perIpLimit(');
  const end = source.indexOf('app.post("/api/v1/sales/join"', start);
  assert.ok(start > 0 && end > start, 'perIpLimit is defined before the sales/join route');
  const sandbox = {};
  vm.runInNewContext(source.slice(start, end) + '\nthis.perIpLimit = perIpLimit;', sandbox);
  return sandbox.perIpLimit;
}

function fakeRes() {
  const state = { headers: {} };
  const res = {
    set: (k, v) => { state.headers[k] = v; return res; },
    status: (n) => { state.status = n; return res; },
    json: (body) => { state.body = body; return res; },
    state,
  };
  return res;
}

test('the public sales join route is rate limited per IP', () => {
  const routeLine = source.slice(source.indexOf('app.post("/api/v1/sales/join"'), source.indexOf('app.post("/api/v1/sales/join"') + 200);
  assert.match(routeLine, /perIpLimit\(\{ windowMs: 10 \* 60 \* 1000, max: 5 \}\)/);
  assert.match(routeLine, /upload\.single\('image'\)/, 'the upload handler still runs after the limiter');
});

test('sixth request from one IP is refused with 429, another IP still passes', () => {
  const perIpLimit = loadLimiter();
  const limit = perIpLimit({ windowMs: 10 * 60 * 1000, max: 5 });
  const reqFor = (ip) => ({ socket: { remoteAddress: '::ffff:' + ip } });
  for (let i = 0; i < 5; i += 1) {
    let passed = false;
    limit(reqFor('203.0.113.9'), fakeRes(), () => { passed = true; });
    assert.equal(passed, true, 'request ' + (i + 1) + ' passes');
  }
  const blocked = fakeRes();
  let passed = false;
  limit(reqFor('203.0.113.9'), blocked, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(blocked.state.status, 429);
  assert.equal(blocked.state.body.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.state.headers['Retry-After']) > 0);

  let otherPassed = false;
  limit(reqFor('198.51.100.4'), fakeRes(), () => { otherPassed = true; });
  assert.equal(otherPassed, true, 'a different IP is not affected');
});

test('the window resets after it expires', async () => {
  const perIpLimit = loadLimiter();
  const limit = perIpLimit({ windowMs: 40, max: 1 });
  const req = { socket: { remoteAddress: '203.0.113.20' } };
  let first = false;
  limit(req, fakeRes(), () => { first = true; });
  assert.equal(first, true);
  let blocked = false;
  limit(req, fakeRes(), () => { blocked = true; });
  assert.equal(blocked, false);
  await new Promise((r) => setTimeout(r, 60));
  let afterWindow = false;
  limit(req, fakeRes(), () => { afterWindow = true; });
  assert.equal(afterWindow, true);
});

test('platform push subscribe and unsubscribe say what is missing instead of leaking a database error', () => {
  const subscribe = source.slice(source.indexOf('app.post("/api/v1/platform/push-subscribe"'), source.indexOf('app.post("/api/v1/platform/push-unsubscribe"'));
  const unsubscribe = source.slice(source.indexOf('app.post("/api/v1/platform/push-unsubscribe"'), source.indexOf('async function getFirebaseAccessToken'));
  for (const [name, block] of [['subscribe', subscribe], ['unsubscribe', unsubscribe]]) {
    assert.match(block, /ensurePlatformPushTable\(\)\.catch\(\(\) => false\)/, name + ' checks the table');
    assert.match(block, /PLATFORM_PUSH_NOT_CONFIGURED/, name + ' returns the configuration code');
    assert.match(block, /503/, name + ' answers 503');
  }
  assert.ok(subscribe.indexOf('PLATFORM_PUSH_NOT_CONFIGURED') < subscribe.indexOf('platformPush.bindDevice'), 'the check runs before binding');
  assert.ok(unsubscribe.indexOf('PLATFORM_PUSH_NOT_CONFIGURED') < unsubscribe.indexOf('platformPush.unbindDevice'), 'the check runs before unbinding');
});
