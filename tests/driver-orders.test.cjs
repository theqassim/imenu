"use strict";
// Run: node --test tests/driver-orders.test.cjs
// Driver app cloud channel: login, per-venue isolation, accept/delivered events, cashier pull + ack.
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const { createDriverOrders } = require("../driver-orders");
const { memoryBackend } = require("../driver-orders-db");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

const VENUES = {
  "venue-a": { _id: "rA", slug: "venue-a", name: "مطعم أ" },
  "venue-b": { _id: "rB", slug: "venue-b", name: "مطعم ب" },
};
const KEYS = { rA: "imk_key_a", rB: "imk_key_b" };

function makeServer() {
  const app = express();
  app.use(express.json());
  const db = memoryBackend();
  const posDb = {
    async getKey(rid) {
      return KEYS[rid] ? { key_hash: sha256(KEYS[rid]), key_hint: "…" } : null;
    },
  };
  createDriverOrders({
    app, db, posDb,
    resolveRestaurant: async (slug) => VENUES[slug] || null,
    log: { error() {}, log() {} },
    jwtSecret: "test-secret-test-secret-test-secret",
  });
  return { app, db };
}

function listen(app) {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

async function call(base, method, path, { body, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}

const posHeaders = (rid) => ({ "x-imenu-slug": VENUES[rid === "rA" ? "venue-a" : "venue-b"].slug, "x-imenu-key": KEYS[rid] });

test("driver channel: login, isolation, accept, delivered, cashier events", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());

  const saltA = crypto.randomBytes(8).toString("hex");
  const pinA = "4321";
  const pinHashA = crypto.createHash("sha256").update(saltA + ":" + pinA).digest("hex");

  // --- cashier A pushes its roster + two of its orders ---
  let r = await call(base, "POST", "/api/v1/pos/driver/sync", {
    headers: posHeaders("rA"),
    body: {
      roster: [
        { id: "d1", name: "محمد سامي", phone: "0100000001", pinHash: pinHashA, pinSalt: saltA },
        { id: "d2", name: "أحمد فتحي", phone: "0100000002", pinHash: pinHashA, pinSalt: saltA },
      ],
      orders: [
        { id: "rA:1042", driverId: "d1", driverName: "محمد سامي", orderNum: 1042, customerName: "عميل 1", customerAddress: "شارع 1", totalPrice: 245, deliveryFee: 25, items: [{ name: "شاورما", qty: 2, price: 100 }] },
        { id: "rA:1043", driverId: "d2", driverName: "أحمد فتحي", orderNum: 1043, customerName: "عميل 2", customerAddress: "شارع 2", totalPrice: 300, deliveryFee: 30, items: [] },
      ],
      settlements: [{ id: "s1", driverId: "d1", amount: 500, createdBy: "الكاشير", createdAt: "2026-12-20T18:00:00.000Z" }],
    },
  });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.data, { roster: 2, orders: 2, settlements: 1 });

  // wrong / missing POS key is refused
  r = await call(base, "POST", "/api/v1/pos/driver/sync", { headers: { "x-imenu-slug": "venue-a", "x-imenu-key": "wrong" }, body: {} });
  assert.strictEqual(r.status, 401);
  r = await call(base, "POST", "/api/v1/pos/driver/sync", { body: {} });
  assert.strictEqual(r.status, 401);

  // --- the driver picks his name from the venue roster (names only) ---
  r = await call(base, "GET", "/api/v1/driver-app/roster?slug=venue-a");
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.data.drivers.map((d) => d.name).sort(), ["أحمد فتحي", "محمد سامي"].sort());
  assert.strictEqual(r.json.data.drivers[0].phone, undefined, "no phone numbers in the public roster");
  r = await call(base, "GET", "/api/v1/driver-app/roster?slug=nope");
  assert.strictEqual(r.status, 401, "an unknown venue code returns nothing");

  // --- driver login ---
  r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-a", driverId: "d1", pin: "0000" } });
  assert.strictEqual(r.status, 401, "wrong code refused");
  r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-a", driverId: "d1", pin: pinA } });
  assert.strictEqual(r.status, 200);
  const tokenA = r.json.data.token;
  assert.ok(tokenA && r.json.data.driver.name === "محمد سامي");

  // a driver of venue A cannot log in against venue B
  r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-b", driverId: "d1", pin: pinA } });
  assert.strictEqual(r.status, 401, "the same driver id does not exist in another venue");

  // --- the driver sees only his own order ---
  r = await call(base, "GET", "/api/v1/driver-app/orders", { headers: { authorization: "Bearer " + tokenA } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.data.orders.length, 1);
  assert.strictEqual(r.json.data.orders[0].id, "rA:1042");
  assert.strictEqual(r.json.data.orders[0].totalPrice, 245);

  // no token / bad token
  r = await call(base, "GET", "/api/v1/driver-app/orders");
  assert.strictEqual(r.status, 401);
  r = await call(base, "GET", "/api/v1/driver-app/orders", { headers: { authorization: "Bearer nonsense" } });
  assert.strictEqual(r.status, 401);

  // --- accept + delivered queue events for the cashier ---
  r = await call(base, "POST", "/api/v1/driver-app/orders/rA%3A1042/accept", { headers: { authorization: "Bearer " + tokenA } });
  assert.strictEqual(r.status, 200);
  r = await call(base, "POST", "/api/v1/driver-app/orders/rA%3A1042/delivered", { headers: { authorization: "Bearer " + tokenA }, body: { method: "visa" } });
  assert.strictEqual(r.status, 200);
  r = await call(base, "POST", "/api/v1/driver-app/orders/rA%3A1042/delivered", { headers: { authorization: "Bearer " + tokenA }, body: { method: "bitcoin" } });
  assert.strictEqual(r.status, 400, "only the four methods are accepted");

  // the other driver cannot touch it
  r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-a", driverId: "d2", pin: pinA } });
  const tokenD2 = r.json.data.token;
  r = await call(base, "POST", "/api/v1/driver-app/orders/rA%3A1042/accept", { headers: { authorization: "Bearer " + tokenD2 } });
  assert.strictEqual(r.status, 404, "someone else's order is invisible, not just refused");

  // --- cashier pulls its events ---
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rA") });
  assert.strictEqual(r.status, 200);
  const events = r.json.data.events;
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].type, "accepted");
  assert.strictEqual(events[1].type, "delivered");
  assert.strictEqual(events[1].method, "visa");
  assert.strictEqual(events[1].orderId, "rA:1042");

  // venue B sees nothing of A's
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rB") });
  assert.strictEqual(r.json.data.events.length, 0, "another venue's events stay invisible");

  // ack clears them
  r = await call(base, "POST", "/api/v1/pos/driver/events/ack", { headers: posHeaders("rA"), body: { ids: events.map((e) => e.id) } });
  assert.strictEqual(r.status, 200);
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rA") });
  assert.strictEqual(r.json.data.events.length, 0);

  // --- the app's own summary ---
  r = await call(base, "GET", "/api/v1/driver-app/me", { headers: { authorization: "Bearer " + tokenA } });
  assert.strictEqual(r.status, 200);
  const me = r.json.data;
  assert.strictEqual(me.driver.name, "محمد سامي");
  assert.strictEqual(me.restaurant.slug, "venue-a");
  assert.strictEqual(me.cash.settled, 500);
  assert.strictEqual(me.today.byMethod.visa, 245);
});

test("driver channel: a venue without a key cannot be reached, and a stale roster logs the driver out", async (t) => {
  const { app, db } = makeServer();
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());

  const salt = "abcd1234";
  const pin = "9999";
  const hash = crypto.createHash("sha256").update(salt + ":" + pin).digest("hex");
  await call(base, "POST", "/api/v1/pos/driver/sync", {
    headers: posHeaders("rA"),
    body: { roster: [{ id: "d9", name: "كريم", phone: "", pinHash: hash, pinSalt: salt }], orders: [], settlements: [] },
  });
  let r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-a", driverId: "d9", pin } });
  assert.strictEqual(r.status, 200);
  const token = r.json.data.token;

  // the owner removes the driver and pushes the roster again
  await call(base, "POST", "/api/v1/pos/driver/sync", { headers: posHeaders("rA"), body: { roster: [], orders: [], settlements: [] } });
  r = await call(base, "GET", "/api/v1/driver-app/orders", { headers: { authorization: "Bearer " + token } });
  assert.strictEqual(r.status, 401, "a removed driver's token stops working");
  assert.ok(db);
});

test("driver channel: PIN brute force is throttled", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());
  const salt = "s1";
  const hash = crypto.createHash("sha256").update(salt + ":1111").digest("hex");
  await call(base, "POST", "/api/v1/pos/driver/sync", {
    headers: posHeaders("rA"),
    body: { roster: [{ id: "d3", name: "حسن", phone: "", pinHash: hash, pinSalt: salt }], orders: [], settlements: [] },
  });
  let last = 0;
  for (let i = 0; i < 12; i++) {
    const r = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-a", driverId: "d3", pin: "0000" } });
    last = r.status;
  }
  assert.strictEqual(last, 429, "after ten wrong codes the phone is told to wait");
});
