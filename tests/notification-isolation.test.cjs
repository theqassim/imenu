"use strict";
// Acceptance for the notification split, server side: two venues plus the platform.
// Drives the real owner-push.js and platform-push.js over a supabase lookalike and a
// fake FCM sender, so every assertion is about routing decisions, not about delivery.
const test = require("node:test");
const assert = require("node:assert");
const { createOwnerPush } = require("../owner-push");
const { createPlatformPush } = require("../platform-push");

const VENUE_A = "6650aaaaaaaaaaaaaaaaaaaa01";
const VENUE_B = "6650bbbbbbbbbbbbbbbbbbbb02";
const DEVICE_A1 = "device-a1-token-aaaaaaaaaaaaaaaa";
const DEVICE_A2 = "device-a2-token-bbbbbbbbbbbbbbbb";
const DEVICE_B1 = "device-b1-token-cccccccccccccccc";
const ADMIN_DEVICE = "device-admin-token-dddddddddddd";

function makeSupabase() {
  const tables = { push_subscriptions: [], platform_push_subscriptions: [] };
  let nextId = 1;

  function match(row, filters) {
    return filters.every(([op, column, value]) => {
      if (op === "eq") return String(row[column]) === String(value);
      if (op === "neq") return String(row[column]) !== String(value);
      return true;
    });
  }

  function builder(table) {
    const filters = [];
    const api = {
      eq(column, value) { filters.push(["eq", column, value]); return api; },
      neq(column, value) { filters.push(["neq", column, value]); return api; },
      then(resolve) {
        const rows = tables[table].filter((row) => match(row, filters));
        resolve({ data: rows.map((row) => ({ ...row })), error: null });
      },
      upsert(row, options) {
        const keys = String((options && options.onConflict) || "_id").split(",").map((k) => k.trim());
        const existing = tables[table].find((r) => keys.every((k) => String(r[k]) === String(row[k])));
        if (existing) Object.assign(existing, row);
        else tables[table].push({ id: nextId += 1, ...row });
        return Promise.resolve({ error: null });
      },
      insert(row) {
        tables[table].push({ id: nextId += 1, ...row });
        return Promise.resolve({ error: null });
      },
      delete() {
        const delFilters = [];
        const chain = {
          eq(column, value) { delFilters.push(["eq", column, value]); return chain; },
          neq(column, value) { delFilters.push(["neq", column, value]); return chain; },
          then(resolve) {
            for (let i = tables[table].length - 1; i >= 0; i -= 1) {
              if (match(tables[table][i], delFilters)) tables[table].splice(i, 1);
            }
            resolve({ error: null });
          },
        };
        return chain;
      },
      select() { return api; },
    };
    return api;
  }

  return { tables, from(table) { return builder(table); } };
}

function makeSender() {
  const sent = [];
  return {
    sent,
    sendFirebasePush: async (token, payload) => { sent.push({ token, payload }); },
  };
}

function tokensSentTo(sender, since) {
  return sender.sent.slice(since).map((message) => message.token).sort();
}

test("a venue alert reaches only that venue's devices", async () => {
  const supabase = makeSupabase();
  const sender = makeSender();
  const ownerPush = createOwnerPush({ supabase, sendFirebasePush: sender.sendFirebasePush, webPush: {} });

  await ownerPush.bindDevice(VENUE_A, DEVICE_A1);
  await ownerPush.bindDevice(VENUE_A, DEVICE_A2);
  await ownerPush.bindDevice(VENUE_B, DEVICE_B1);

  let mark = sender.sent.length;
  await ownerPush.sendToRestaurant(VENUE_A, { title: "تقييم جديد", body: "5 نجوم" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [DEVICE_A1, DEVICE_A2].sort());

  mark = sender.sent.length;
  await ownerPush.sendToRestaurant(VENUE_B, { title: "تقييم جديد", body: "4 نجوم" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [DEVICE_B1]);
});

test("a platform alert reaches only platform devices, and never carries a venue", async () => {
  const supabase = makeSupabase();
  const sender = makeSender();
  const ownerPush = createOwnerPush({ supabase, sendFirebasePush: sender.sendFirebasePush, webPush: {} });
  const platformPush = createPlatformPush({ supabase, sendFirebasePush: sender.sendFirebasePush });

  await ownerPush.bindDevice(VENUE_A, DEVICE_A1);
  await platformPush.bindDevice("admin-1", ADMIN_DEVICE, "android");

  let mark = sender.sent.length;
  await platformPush.sendToPlatform({ title: "طلب انضمام جديد", body: "مندوب جديد", section: "requests" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [ADMIN_DEVICE]);
  const platformMessage = sender.sent[sender.sent.length - 1];
  assert.strictEqual(platformMessage.payload.scope, "platform");
  assert.ok(!platformMessage.payload.restaurantId, "no venue id on a platform message");

  mark = sender.sent.length;
  await ownerPush.sendToRestaurant(VENUE_A, { title: "طلب جديد", body: "طاولة ٤" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [DEVICE_A1]);
  const venueMessage = sender.sent[sender.sent.length - 1];
  assert.ok(!venueMessage.payload.scope, "a venue message is not stamped platform");
  assert.strictEqual(venueMessage.payload.restaurantId, VENUE_A);
});

test("after logout the old device stops receiving", async () => {
  const supabase = makeSupabase();
  const sender = makeSender();
  const ownerPush = createOwnerPush({ supabase, sendFirebasePush: sender.sendFirebasePush, webPush: {} });

  await ownerPush.bindDevice(VENUE_A, DEVICE_A1);
  await ownerPush.bindDevice(VENUE_A, DEVICE_A2);
  await ownerPush.unbindDevice(DEVICE_A1);

  const mark = sender.sent.length;
  const result = await ownerPush.sendToRestaurant(VENUE_A, { title: "طلب جديد" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [DEVICE_A2]);
  assert.strictEqual(result.recipients, 1);
});

test("switching a phone to another venue moves it: the old venue stops reaching it", async () => {
  const supabase = makeSupabase();
  const sender = makeSender();
  const ownerPush = createOwnerPush({ supabase, sendFirebasePush: sender.sendFirebasePush, webPush: {} });

  await ownerPush.bindDevice(VENUE_B, DEVICE_B1);
  await ownerPush.bindDevice(VENUE_A, DEVICE_B1);

  let mark = sender.sent.length;
  const oldVenue = await ownerPush.sendToRestaurant(VENUE_B, { title: "طلب جديد" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [], "venue B must not reach a phone now signed in to A");
  assert.strictEqual(oldVenue.recipients, 0);

  mark = sender.sent.length;
  await ownerPush.sendToRestaurant(VENUE_A, { title: "طلب جديد" });
  assert.deepStrictEqual(tokensSentTo(sender, mark), [DEVICE_B1]);
});
