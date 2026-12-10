"use strict";
// Platform push isolation: the super admin app gets its own table, its own scope
// stamp, and never a venue id. Layer 1 drives the real module over a supabase-js
// lookalike and a fake FCM sender. Layer 2 pins the source-level facts the split
// depends on in server.js and in the two apps' messaging services.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { createPlatformPush } = require("../platform-push");

const ADMIN_ONE = "6650cccccccccccccccccccc03";
const ADMIN_TWO = "6650dddddddddddddddddddd04";
const DEVICE_ONE = "fcm-token-admin-one-aaaaaaaaaaaaa";
const DEVICE_TWO = "fcm-token-admin-two-bbbbbbbbbbbbb";

function makeFakeSupabase() {
  const rows = [];
  return {
    rows,
    from(table) {
      assert.strictEqual(table, "platform_push_subscriptions");
      return {
        upsert(row) {
          const existing = rows.find((r) => r.endpoint === row.endpoint);
          if (existing) Object.assign(existing, row);
          else rows.push({ ...row });
          return Promise.resolve({ error: null });
        },
        delete() {
          const filter = { endpoint: null };
          const builder = {
            eq(column, value) {
              filter[column] = value;
              const index = rows.findIndex((r) => r[column] === value);
              if (index >= 0) rows.splice(index, 1);
              return Promise.resolve({ error: null });
            },
          };
          return builder;
        },
        select() {
          return Promise.resolve({ data: rows.map((r) => ({ endpoint: r.endpoint })), error: null });
        },
      };
    },
  };
}

function makeSender() {
  const sent = [];
  return {
    sent,
    sendFirebasePush: async (token, payload) => {
      sent.push({ token, payload });
    },
  };
}

test("a super admin device is bound once per token and rebound on the same row", async () => {
  const supabase = makeFakeSupabase();
  const push = createPlatformPush({ supabase, sendFirebasePush: async () => {} });

  await push.bindDevice(ADMIN_ONE, DEVICE_ONE, "android");
  await push.bindDevice(ADMIN_TWO, DEVICE_ONE, "android");

  assert.strictEqual(supabase.rows.length, 1, "one row per device token");
  assert.strictEqual(supabase.rows[0].admin_user_id, ADMIN_TWO, "the newest sign-in owns the device");
});

test("every platform send carries scope=platform and no venue id", async () => {
  const supabase = makeFakeSupabase();
  const sender = makeSender();
  const push = createPlatformPush({ supabase, sendFirebasePush: sender.sendFirebasePush });

  await push.bindDevice(ADMIN_ONE, DEVICE_ONE, "android");
  await push.bindDevice(ADMIN_TWO, DEVICE_TWO, "android");

  const result = await push.sendToPlatform({
    title: "طلب انضمام جديد",
    body: "مندوب جديد طلب الانضمام",
    type: "sales_request",
    section: "requests",
  });

  assert.deepStrictEqual(result, { recipients: 2, sent: 2 });
  for (const message of sender.sent) {
    assert.strictEqual(message.payload.scope, "platform");
    assert.ok(!("restaurantId" in message.payload) || !message.payload.restaurantId,
      "a platform payload must never carry a venue id");
    assert.strictEqual(message.payload.section, "requests");
  }
});

test("unbinding a device stops its platform messages", async () => {
  const supabase = makeFakeSupabase();
  const sender = makeSender();
  const push = createPlatformPush({ supabase, sendFirebasePush: sender.sendFirebasePush });

  await push.bindDevice(ADMIN_ONE, DEVICE_ONE, "android");
  await push.unbindDevice(DEVICE_ONE);
  const result = await push.sendToPlatform({ title: "x", body: "y" });

  assert.deepStrictEqual(result, { recipients: 0, sent: 0 });
  assert.strictEqual(sender.sent.length, 0);
});

test("server.js stamps scope on the FCM data payload and hooks new join requests", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /scope: String\(payloadObj\.scope \|\| ""\)/);
  assert.match(server, /platformPush\.sendToPlatform\(/);
  assert.match(server, /"\/api\/v1\/platform\/push-subscribe"/);
  assert.match(server, /create table if not exists public\.platform_push_subscriptions/i);
});
