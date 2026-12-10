"use strict";
// Owner push isolation: one venue per device, and every payload carries its
// venue id so the phone can refuse anything else.
//
// Layer 1 drives the real module (owner-push.js) over a supabase-js lookalike
// table and a fake FCM sender, with two venues and two devices.
// Layer 2 pins the two source-level facts the fix depends on in server.js: the
// FCM message is data-only (so Android cannot display it without the app
// checking the venue) and it carries restaurantId.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { createOwnerPush } = require("../owner-push");

const VENUE_A = "6650aaaaaaaaaaaaaaaaaaaa01";
const VENUE_B = "6650bbbbbbbbbbbbbbbbbbbb02";
const DEVICE_ONE = "fcm-token-device-one-aaaaaaaaaaaa";
const DEVICE_TWO = "fcm-token-device-two-bbbbbbbbbbbb";

function makeFakeSupabase() {
  const rows = [];
  let nextId = 1;

  function from() {
    const state = { op: null, filters: [], payload: null };
    const matches = (row) => state.filters.every(([col, value, negated]) =>
      negated ? String(row[col]) !== String(value) : String(row[col]) === String(value));

    function exec() {
      if (state.op === "select") {
        return { data: rows.filter(matches).map((row) => Object.assign({}, row)), error: null };
      }
      if (state.op === "delete") {
        for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i])) rows.splice(i, 1);
        return { error: null };
      }
      if (state.op === "upsert") {
        const row = Object.assign({}, state.payload);
        const existing = rows.find((r) => r.restaurant_id === row.restaurant_id && r.endpoint === row.endpoint);
        if (existing) Object.assign(existing, row);
        else rows.push(Object.assign({ id: String(nextId++) }, row));
        return { error: null };
      }
      if (state.op === "insert") {
        rows.push(Object.assign({ id: String(nextId++) }, state.payload));
        return { error: null };
      }
      return { data: null, error: null };
    }

    const chain = {
      select() { state.op = "select"; return chain; },
      delete() { state.op = "delete"; return chain; },
      upsert(row) { state.op = "upsert"; state.payload = row; return chain; },
      insert(row) { state.op = "insert"; state.payload = row; return chain; },
      eq(col, value) { state.filters.push([col, value, false]); return chain; },
      neq(col, value) { state.filters.push([col, value, true]); return chain; },
      single() {
        const result = exec();
        return Promise.resolve({ data: (result.data || [])[0] || null, error: null });
      },
      then(resolve, reject) { return Promise.resolve(exec()).then(resolve, reject); },
    };
    return chain;
  }

  return { client: { from }, rows };
}

function makeHarness() {
  const { client, rows } = makeFakeSupabase();
  const pushes = [];
  const webPushes = [];
  const push = createOwnerPush({
    supabase: client,
    sendFirebasePush: async (token, payload) => { pushes.push({ token, payload }); },
    webPush: { sendNotification: async (subscription, body) => { webPushes.push({ subscription, body }); } },
  });
  return { push, rows, pushes, webPushes };
}

test("two venues, two devices: venue A's notification reaches only venue A's device", async () => {
  const { push, pushes } = makeHarness();
  await push.bindDevice(VENUE_A, DEVICE_ONE);
  await push.bindDevice(VENUE_B, DEVICE_TWO);

  const result = await push.sendToRestaurant(VENUE_A, { title: "⭐ تقييم جديد", body: "من زائر" });

  assert.deepStrictEqual(pushes.map((p) => p.token), [DEVICE_ONE]);
  assert.strictEqual(result.sent, 1);
  assert.strictEqual(result.recipients, 1);
  assert.ok(!pushes.some((p) => p.token === DEVICE_TWO), "venue B's device must not be pushed for venue A");
  assert.strictEqual(pushes[0].payload.restaurantId, VENUE_A);
});

test("the other direction holds too: venue B's notification reaches only venue B's device", async () => {
  const { push, pushes } = makeHarness();
  await push.bindDevice(VENUE_A, DEVICE_ONE);
  await push.bindDevice(VENUE_B, DEVICE_TWO);

  await push.sendToRestaurant(VENUE_B, { title: "⭐ تقييم جديد" });

  assert.deepStrictEqual(pushes.map((p) => p.token), [DEVICE_TWO]);
  assert.strictEqual(pushes[0].payload.restaurantId, VENUE_B);
});

test("a phone that signs in to a second venue stops receiving the first venue's notifications", async () => {
  const { push, rows, pushes } = makeHarness();
  await push.bindDevice(VENUE_A, DEVICE_ONE);      // signed in to A this morning
  await push.bindDevice(VENUE_B, DEVICE_ONE);      // signed in to B now, same phone

  assert.strictEqual(rows.length, 1, "the phone must hold exactly one venue binding");
  assert.strictEqual(rows[0].restaurant_id, VENUE_B);

  await push.sendToRestaurant(VENUE_A, { title: "⭐ تقييم جديد" });
  assert.deepStrictEqual(pushes, [], "venue A must no longer reach this phone");
});

test("signing out removes the device binding for every venue", async () => {
  const { push, rows, pushes } = makeHarness();
  await push.bindDevice(VENUE_A, DEVICE_ONE);
  await push.bindDevice(VENUE_B, DEVICE_TWO);

  await push.unbindDevice(DEVICE_ONE);

  assert.deepStrictEqual(rows.map((r) => r.endpoint), ["fcm:" + DEVICE_TWO]);
  await push.sendToRestaurant(VENUE_A, { title: "⭐ تقييم جديد" });
  assert.deepStrictEqual(pushes, []);
});

test("browser (web push) subscriptions carry the venue id too", async () => {
  // Rows written by /api/v1/owner/push-subscribe live in the same table.
  const { client, rows } = makeFakeSupabase();
  rows.push({ id: "w1", restaurant_id: VENUE_A, endpoint: "https://push.example/abc", p256dh: "k", auth: "a" });
  rows.push({ id: "w2", restaurant_id: VENUE_B, endpoint: "https://push.example/def", p256dh: "k", auth: "a" });
  const webPushes2 = [];
  const push2 = createOwnerPush({
    supabase: client,
    sendFirebasePush: async () => {},
    webPush: { sendNotification: async (subscription, body) => { webPushes2.push({ subscription, body }); } },
  });

  await push2.sendToRestaurant(VENUE_A, { title: "⭐ تقييم جديد" });

  assert.strictEqual(webPushes2.length, 1);
  assert.strictEqual(webPushes2[0].subscription.endpoint, "https://push.example/abc");
  assert.strictEqual(JSON.parse(webPushes2[0].body).restaurantId, VENUE_A);
});

test("a browser subscription that switches venue keeps only the new venue", async () => {
  const { push, rows, webPushes } = makeHarness();
  const endpoint = "https://push.example/browser-1";
  await push.bindWebSubscription(VENUE_A, endpoint, { p256dh: "k", auth: "a" });
  await push.bindWebSubscription(VENUE_B, endpoint, { p256dh: "k", auth: "a" });

  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].restaurant_id, VENUE_B);

  await push.sendToRestaurant(VENUE_A, { title: "⭐ تقييم جديد" });
  assert.deepStrictEqual(webPushes, []);
});

test("server.js sends a data-only FCM message that names the venue", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = source.indexOf("async function sendFirebasePush(");
  assert.ok(start > -1, "sendFirebasePush must exist");
  const end = source.indexOf("async function sendPushToRestaurant(", start);
  const body = source.slice(start, end);

  assert.ok(!/^\s*notification:\s*\{/m.test(body),
    "an FCM notification block would let Android display the message without the venue check");
  assert.ok(/restaurantId:\s*String\(payloadObj\.restaurantId/.test(body),
    "the payload must carry restaurantId");
  assert.ok(/data:\s*\{/.test(body));
});

test("server.js wires the endpoints and the rating push through the scoped module", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(/require\("\.\/owner-push"\)/.test(source), "server.js must load owner-push");
  assert.ok(/ownerPush\.bindDevice\(restaurant\._id, deviceToken\)/.test(source),
    "fcm-subscribe must bind the device to the signed-in venue");
  assert.ok(/ownerPush\.unbindDevice\(deviceToken\)/.test(source),
    "fcm-unsubscribe must remove the device whatever venue it was on");
  assert.ok(/return await ownerPush\.sendToRestaurant\(restaurantId, payloadObj\)/.test(source),
    "sendPushToRestaurant must go through the scoped module");
});

test("the app refuses a push for a venue it is not signed in to", () => {
  const service = fs.readFileSync(path.join(__dirname, "..", "android-owner", "app", "src", "main",
    "java", "com", "imenu", "owner", "OwnerFirebaseMessagingService.java"), "utf8");
  assert.ok(/belongsToSignedInVenue\(message\)/.test(service),
    "onMessageReceived must gate on the signed-in venue before showing anything");
  assert.ok(/getString\("restaurant_id", ""\)/.test(service));
  assert.ok(/!signedInVenue\.equals\(targetVenue\)/.test(service));
});
