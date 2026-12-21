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
  "venue-a": { _id: "rA", slug: "venue-a", name: "مطعم أ", customUI: { driverLinks: { enabled: true } } },
  "venue-b": { _id: "rB", slug: "venue-b", name: "مطعم ب", customUI: { driverLinks: { enabled: true } } },
};
const KEYS = { rA: "imk_key_a", rB: "imk_key_b" };

function makeServer(opts = {}) {
  const app = express();
  app.use(express.json());
  const db = memoryBackend();
  const keys = opts.keys || KEYS;
  const venues = opts.venues || VENUES;
  const posDb = {
    async getKey(rid) {
      return keys[rid] ? { key_hash: sha256(keys[rid]), key_hint: "…" } : null;
    },
  };
  const store = {
    async getRestaurantByOwner() { return venues["venue-a"]; },
    async getRestaurantById(id) { return Object.values(venues).find((v) => v._id === String(id)) || null; },
    async updateRestaurantCustomUI() {},
  };
  const protect = (req, res, next) => {
    const h = String(req.headers.authorization || "");
    req.user = h === "Bearer owner-token" ? { id: "u1", role: "owner" } : null;
    next();
  };
  createDriverOrders({
    app, db, posDb, store, protect,
    resolveRestaurant: async (slug) => venues[slug] || null,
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
  return { status: res.status, headers: res.headers, json };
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

test("outside driver link: one order only, accept then delivered, then it is dead", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());

  // the cashier has the order on its machine and asks for a link
  let r = await call(base, "POST", "/api/v1/pos/driver/link", {
    headers: posHeaders("rA"),
    body: {
      orderId: "rA:2001",
      driverName: "مندوب شركة",
      driverPhone: "0155555555",
      order: {
        id: "rA:2001", orderNum: 2001, customerName: "عميل خارجي", customerPhone: "01099998888",
        customerAddress: "المعادي — شارع 9", landmark: "جنب البنك", totalPrice: 320, deliveryFee: 30, subTotal: 330,
        items: [{ name: "بيتزا", qty: 2, price: 150 }], orderNote: "من غير بصل",
      },
    },
  });
  assert.strictEqual(r.status, 200);
  const token = r.json.data.token;
  assert.ok(token && token.length > 25, "unguessable token");
  assert.strictEqual(r.json.data.path, "/d/" + token);

  // a wrong key cannot mint a link
  r = await call(base, "POST", "/api/v1/pos/driver/link", { headers: { "x-imenu-slug": "venue-a", "x-imenu-key": "nope" }, body: { orderId: "rA:2001" } });
  assert.strictEqual(r.status, 401);

  // the page shows that one order only
  r = await call(base, "GET", "/api/v1/driver-link/" + encodeURIComponent(token));
  assert.strictEqual(r.status, 200);
  const order = r.json.data.order;
  assert.strictEqual(String(order.orderNum), "2001");
  assert.strictEqual(order.customerName, "عميل خارجي");
  assert.strictEqual(order.landmark, "جنب البنك");
  assert.strictEqual(order.totalPrice, 320);
  assert.strictEqual(order.items.length, 1);
  assert.strictEqual(order.driverName, "مندوب شركة");
  assert.strictEqual(order.acceptedAt, null);

  // an unknown token reveals nothing
  r = await call(base, "GET", "/api/v1/driver-link/rA~notarealtokenatall123456");
  assert.strictEqual(r.status, 404);

  assert.strictEqual(r.headers.get("cache-control"), "no-store");
  r = await call(base, "POST", "/api/v1/driver-link/" + encodeURIComponent(token) + "/delivered", { body: { method: "cash" } });
  assert.strictEqual(r.status, 409, "must accept first");
  // accept then delivered
  r = await call(base, "POST", "/api/v1/driver-link/" + encodeURIComponent(token) + "/accept", { body: {} });
  assert.strictEqual(r.status, 200);
  r = await call(base, "POST", "/api/v1/driver-link/" + encodeURIComponent(token) + "/delivered", { body: { method: "bitcoin" } });
  assert.strictEqual(r.status, 400, "only the four methods");
  r = await call(base, "POST", "/api/v1/driver-link/" + encodeURIComponent(token) + "/delivered", { body: { method: "instapay" } });
  assert.strictEqual(r.status, 200);

  // the cashier gets the same two events as the in-house app
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rA") });
  const events = r.json.data.events;
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].type, "accepted");
  assert.strictEqual(events[0].orderId, "rA:2001");
  assert.strictEqual(events[1].type, "delivered");
  assert.strictEqual(events[1].method, "instapay");
  assert.strictEqual(events[1].driverName, "مندوب شركة");
  assert.ok(events.every((e) => e.outside && !e.driverId));
  await call(base, "POST", "/api/v1/pos/driver/events/ack", { headers: posHeaders("rA"), body: { ids: events.map((e) => e.id) } });
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rA") });
  assert.strictEqual(r.json.data.events.length, 0, "cashier confirms the durable event IDs");

  // the link is dead afterwards
  r = await call(base, "GET", "/api/v1/driver-link/" + encodeURIComponent(token));
  assert.strictEqual(r.status, 410);
  r = await call(base, "POST", "/api/v1/driver-link/" + encodeURIComponent(token) + "/delivered", { body: { method: "cash" } });
  assert.strictEqual(r.status, 410);

  // and it never leaked another venue's order
  r = await call(base, "GET", "/api/v1/driver-link/" + encodeURIComponent("rB~" + token.split("~").slice(1).join("~")));
  assert.strictEqual(r.status, 404, "a token for one venue cannot read another venue");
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


test("outside links expire or revoke on cashier close; current link and customer details stay order-specific", async (t) => {
  const { app, db } = makeServer();
  const srv = await listen(app);
  t.after(() => srv.close());
  const base = "http://127.0.0.1:" + srv.address().port;
  const tokenPath = (token) => "/api/v1/driver-link/" + encodeURIComponent(token);
  const mint = async (rid) => (await call(base, "POST", "/api/v1/pos/driver/link", {
    headers: posHeaders(rid), body: { orderId: "same-local-id", driverName: "مندوب", order: { id: "same-local-id", totalPrice: 320, due: 220, customerName: rid } },
  })).json.data.token;
  const a = await mint("rA");
  const b = await mint("rB");
  const newerA = await mint("rA");
  assert.equal((await call(base, "GET", tokenPath(a))).status, 404, "replacement voids the older link");
  let r = await call(base, "GET", tokenPath(newerA));
  assert.equal(r.json.data.order.customerName, "rA");
  assert.equal(r.json.data.order.due, 220);
  const sync = async (rid, body) => call(base, "POST", "/api/v1/pos/driver/sync", { headers: posHeaders(rid), body });
  await sync("rA", { linkUpdates: [{ id: "same-local-id", totalPrice: 360, due: 180, customerName: "Updated only at A" }] });
  assert.equal((await call(base, "GET", tokenPath(newerA))).json.data.order.due, 180);
  await sync("rA", { closedLinks: ["same-local-id"] });
  assert.equal((await call(base, "GET", tokenPath(newerA))).status, 410, "manual completion/cancellation revokes the link");
  r = await call(base, "GET", tokenPath(b));
  assert.equal(r.json.data.order.customerName, "rB");
  await db.patchRow("rB", "link:same-local-id", null, { expiresAt: new Date(Date.now() - 5).toISOString() });
  assert.equal((await call(base, "GET", tokenPath(b))).status, 410, "hard expiration needs no cashier");
  assert.equal((await db.listSettlements("rA", "")).length, 0);
});

test("roster storage keeps identical POS driver IDs at different venues", async () => {
  const db = memoryBackend();
  await db.setRoster("rA", [{ id: "1", name: "A" }]);
  await db.setRoster("rB", [{ id: "1", name: "B" }]);
  assert.equal((await db.getDriver("rA", "1")).name, "A");
  assert.equal((await db.getDriver("rB", "1")).name, "B");
});


test("company driver account link: long-lived page, his own snapshot only, settle request reaches the cashier", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  t.after(() => srv.close());
  const base = "http://127.0.0.1:" + srv.address().port;
  const mint = (rid, driverKey) => call(base, "POST", "/api/v1/pos/driver/account-link", { headers: posHeaders(rid), body: { driverKey, driverName: "مندوب شركة", driverPhone: "0155" } });
  let r = await mint("rA", "o:p:0155");
  assert.strictEqual(r.status, 200);
  const token = r.json.data.token;
  assert.ok(r.json.data.path.startsWith("/d/me/"));
  const house = await mint("rA", "i:p:0155");
  assert.strictEqual(house.status, 400, "in-house drivers do not get this link: " + JSON.stringify(house.json));
  assert.strictEqual((await call(base, "POST", "/api/v1/pos/driver/account-link", { headers: { "x-imenu-slug": "venue-a", "x-imenu-key": "nope" }, body: { driverKey: "o:p:0155" } })).status, 401);

  r = await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent(token));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.data.driver.name, "مندوب شركة");
  assert.strictEqual(r.json.data.account, null, "no snapshot until the cashier pushes");

  await call(base, "POST", "/api/v1/pos/driver/sync", { headers: posHeaders("rA"), body: {
    venueName: "مطعم أ",
    accounts: [{ key: "o:p:0155", held: 275, pending: 90, orders: [{ orderNum: 1042, createdAt: "2026-12-20 20:00:00", totalPrice: 245, state: "delivered", status: "completed", method: "cash" }], handovers: [{ amount: 100, by: "الكاشير", createdAt: "2026-12-20 19:00:00" }] }],
  } });
  r = await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent(token));
  assert.strictEqual(r.json.data.account.held, 275);
  assert.strictEqual(r.json.data.account.orders.length, 1);
  assert.strictEqual(r.json.data.account.handovers[0].amount, 100);
  assert.strictEqual(r.json.data.venue.name, "مطعم أ");

  const parts = token.split("~");
  assert.strictEqual((await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent(parts[0] + "~" + parts[1] + "~" + "x".repeat(32)))).status, 404);
  assert.strictEqual((await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent("rB~" + parts[1] + "~" + parts[2]))).status, 404);

  assert.strictEqual((await call(base, "POST", "/api/v1/driver-account/" + encodeURIComponent(token) + "/settle", { body: { amount: 300 } })).status, 400);
  r = await call(base, "POST", "/api/v1/driver-account/" + encodeURIComponent(token) + "/settle", { body: { amount: 275 } });
  assert.strictEqual(r.status, 200);
  r = await call(base, "GET", "/api/v1/pos/driver/events", { headers: posHeaders("rA") });
  const ev = r.json.data.events.find((e) => e.type === "settle_request");
  assert.strictEqual(ev.outside, true);
  assert.strictEqual(ev.driverKey, "o:p:0155");
  assert.strictEqual(ev.amount, 275);

  const again = await mint("rA", "o:p:0155");
  assert.strictEqual((await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent(token))).status, 404);
  assert.strictEqual((await call(base, "GET", "/api/v1/driver-account/" + encodeURIComponent(again.json.data.token))).status, 200);
});


test("driver links are their own switch: a venue can use them with customer ordering off, and they stay off by default", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  t.after(() => srv.close());
  const base = "http://127.0.0.1:" + srv.address().port;
  // the test venues have driver links on and customer ordering off
  let r = await call(base, "POST", "/api/v1/pos/driver/link", { headers: posHeaders("rA"), body: { orderId: "rA:9", driverName: "مندوب", order: { id: "rA:9", totalPrice: 100 } } });
  assert.strictEqual(r.status, 200, "works with the menu ordering off");
  const venue = { _id: "rC", slug: "venue-c", name: "مطعم ج" };
  const off = makeServer({ venues: { "venue-c": venue }, keys: { rC: "imk_key_c" } });
  const srv2 = await listen(off.app);
  t.after(() => srv2.close());
  const base2 = "http://127.0.0.1:" + srv2.address().port;
  const h = { "x-imenu-slug": "venue-c", "x-imenu-key": "imk_key_c" };
  r = await call(base2, "POST", "/api/v1/pos/driver/link", { headers: h, body: { orderId: "rC:1", driverName: "مندوب", order: { id: "rC:1", totalPrice: 100 } } });
  assert.strictEqual(r.status, 403, "off by default even with the right key");
  assert.match(r.json.message, /مش مفعّلة/);
});

test("driver-link settings are the owner's, behind his own login", async (t) => {
  const { app } = makeServer();
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());

  const anon = await call(base, "GET", "/api/v1/driver-links/settings");
  assert.strictEqual(anon.status, 401, "no login, no settings");

  const owner = await call(base, "GET", "/api/v1/driver-links/settings", { headers: { authorization: "Bearer owner-token" } });
  assert.strictEqual(owner.status, 200);
  assert.strictEqual(owner.json.data.enabled, true);
  assert.strictEqual(owner.json.data.slug, "venue-a");
});

test("a driver cannot pair into a venue whose driver links are off", async (t) => {
  const offVenue = { _id: "rC", slug: "venue-off", name: "مطعم مقفول", customUI: {} };
  const { app } = makeServer({ venues: { "venue-off": offVenue } });
  const srv = await listen(app);
  const base = "http://127.0.0.1:" + srv.address().port;
  t.after(() => srv.close());

  const roster = await call(base, "GET", "/api/v1/driver-app/roster?slug=venue-off");
  assert.strictEqual(roster.status, 403);
  assert.match(roster.json.message, /متقفلتش/);

  const login = await call(base, "POST", "/api/v1/driver-app/login", { body: { slug: "venue-off", driverId: "1", pin: "1234" } });
  assert.strictEqual(login.status, 403);
});
