"use strict";
// Online menu sold-out: the POS marks a product as sold out, the customer menu keeps it visible but not orderable.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { Server: SIO } = require("socket.io");
const { io: cli } = require("socket.io-client");
const { createLiveOrders, buildOrder, normalizeSoldOutList, soldOutOf, sha256 } = require("../live-orders");

const products = [
  { _id: "prod-1", name: { ar: "برجر كلاسيك" }, price: 100, sizes: [], category: "برجر", isAvailable: true, image: "https://cdn.example/a.jpg" },
  { _id: "prod-2", name: { ar: "بيتزا" }, price: 0, sizes: [{ name: "وسط", price: 80 }], category: "بيتزا", isAvailable: true },
  { _id: "prod-3", name: { ar: "ممنوع" }, price: 10, sizes: [], category: "x", isAvailable: false },
];
const baseRestaurant = { _id: "r1", slug: "demo", taxRate: 10, serviceRate: 12, useTableNumbers: true, offers: [], customUI: {} };

test("normalizeSoldOutList keeps only plain product ids, dedupes and caps", () => {
  assert.deepStrictEqual(normalizeSoldOutList(["prod-1", "prod-1", "", null, 5, "bad id!", "prod-2"]), ["prod-1", "prod-2"]);
  assert.deepStrictEqual(normalizeSoldOutList("nope"), []);
  assert.deepStrictEqual(normalizeSoldOutList(undefined), []);
  const many = Array.from({ length: 2600 }, (_, i) => "p" + i);
  assert.strictEqual(normalizeSoldOutList(many).length, 2000);
});

test("soldOutOf reads customUI.soldOut and survives junk", () => {
  assert.deepStrictEqual([...soldOutOf({ customUI: { soldOut: ["prod-1"] } })], ["prod-1"]);
  assert.strictEqual(soldOutOf({}).size, 0);
  assert.strictEqual(soldOutOf(null).size, 0);
  assert.strictEqual(soldOutOf({ customUI: { soldOut: { a: 1 } } }).size, 0);
});

test("buildOrder refuses a sold-out product with its own code", () => {
  const restaurant = { ...baseRestaurant, customUI: { soldOut: ["prod-1"] } };
  const r = buildOrder({ restaurant, products, body: { items: [{ productId: "prod-1", qty: 1 }], tableNumber: "1" } });
  assert.strictEqual(r.code, "SOLD_OUT");
  assert.strictEqual(r.productId, "prod-1");
  // An unavailable product still reports UNAVAILABLE first, so the menu can hide it for good.
  const u = buildOrder({ restaurant: { ...baseRestaurant, customUI: { soldOut: ["prod-3"] } }, products, body: { items: [{ productId: "prod-3", qty: 1 }], tableNumber: "1" } });
  assert.strictEqual(u.code, "UNAVAILABLE");
  // A normal product still goes through.
  const ok = buildOrder({ restaurant, products, body: { items: [{ productId: "prod-2", sizeName: "وسط", qty: 1 }], tableNumber: "1" } });
  assert.ok(!ok.error);
});

test("POS socket: list the online menu, toggle sold out, reject anything outside the restaurant", async () => {
  const app = express();
  app.use(express.json());
  const srv = require("http").createServer(app);
  const io = new SIO(srv);
  const state = { restaurant: { ...baseRestaurant, customUI: { liveOrders: { enabled: true } } } };
  const fakeDb = {
    ensure: async () => {}, getKey: async () => ({ key_hash: sha256("imk_test"), key_hint: "test" }), setKey: async () => {},
    insertOrder: async () => {}, oldest: async () => null, bumpAttempts: async () => {}, remove: async () => {},
  };
  const store = {
    getRestaurantBySlug: async (s) => (s === "demo" ? state.restaurant : null),
    getRestaurantById: async () => state.restaurant,
    getRestaurantByOwner: async () => state.restaurant,
    getProducts: async () => products,
    writeCustomUI: async (id, fn) => {
      const cur = state.restaurant.customUI || {};
      state.restaurant = { ...state.restaurant, customUI: fn(cur) };
      return { ok: true, customUI: state.restaurant.customUI };
    },
  };
  createLiveOrders({ app, io, db: fakeDb, store, protect: (q, s, n) => n(), restrictTo: () => (a, b, n) => n(), log: { log() {}, error() {} } });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + srv.address().port;
  const pos = cli(base + "/pos", { auth: { slug: "demo", key: "imk_test" }, reconnection: false, transports: ["websocket"] });
  const call = (event, msg) => new Promise((r) => pos.emit(event, msg, r));
  try {
    await new Promise((res, rej) => { pos.on("ready", res); pos.on("connect_error", rej); });

    const list = await call("menu:list", {});
    assert.strictEqual(list.ok, true);
    assert.deepStrictEqual(list.products.map((p) => p.id), ["prod-1", "prod-2", "prod-3"]);
    assert.strictEqual(list.products[0].soldOut, false);
    assert.strictEqual(list.products[0].image, "https://cdn.example/a.jpg");
    assert.strictEqual(list.products[2].isAvailable, false);
    assert.strictEqual(list.soldOutCount, 0);

    const v1 = await call("menu:version", {});
    assert.strictEqual(v1.ok, true);
    assert.strictEqual(v1.version, list.version);
    assert.strictEqual((await call("menu:version", {})).version, v1.version, "same menu -> same version");

    const off = await call("menu:soldout:set", { productId: "prod-1", soldOut: true });
    assert.strictEqual((await call("menu:version", {})).version === v1.version, false, "a change moves the version");
    assert.strictEqual(off.ok, true);
    assert.strictEqual(off.soldOut, true);
    assert.deepStrictEqual(state.restaurant.customUI.soldOut, ["prod-1"]);
    assert.strictEqual((await call("menu:list", {})).products[0].soldOut, true);
    assert.strictEqual((await call("menu:list", {})).soldOutCount, 1);

    const back = await call("menu:soldout:set", { productId: "prod-1", soldOut: false });
    assert.strictEqual(back.ok, true);
    assert.strictEqual(state.restaurant.customUI.soldOut, undefined, "empty list is removed, not stored as []");

    assert.strictEqual((await call("menu:soldout:set", { productId: "other-shop-product", soldOut: true })).code, "NOT_FOUND");
    assert.strictEqual((await call("menu:soldout:set", { productId: "prod-1", soldOut: "yes" })).code, "BAD_VALUE");
    assert.strictEqual((await call("menu:soldout:set", { productId: "../../x", soldOut: true })).code, "BAD_VALUE");
    assert.strictEqual(state.restaurant.customUI.soldOut, undefined);
  } finally { pos.close(); io.close(); srv.close(); }
});

test("public menu endpoint marks sold-out products so the card can show the ribbon", () => {
  const src = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
  const i = src.indexOf('app.get("/api/v1/restaurants/:slug"');
  const handler = src.slice(i, src.indexOf("\napp.get(", i + 10));
  assert.match(handler, /customUI\.soldOut/);
  assert.match(handler, /soldOut: soldOutSet\.has/);
});

test("customer menu renders the ribbon, blocks the size modal and the add button", () => {
  const src = fs.readFileSync(path.join(__dirname, "../public/menu.html"), "utf8");
  assert.match(src, /is-soldout/);
  assert.match(src, /soldout-ribbon/);
  assert.match(src, /const clickableAction = !isSoldOut/);
  // the product page belongs to the suggestions feature: switch off keeps the old tap behaviour
  assert.match(src, /const suggestOn = !!\(window\.__restaurant && window\.__restaurant\.customUI/);
  assert.match(src, /suggestOn[\s\S]{0,40}openProductSheet/);
  assert.match(src, /_sold\.soldOut === true/);
  assert.match(src, /menu_soldout_updated/);
  assert.match(src, /code === "SOLD_OUT"/);
});

test("sold-out sizes: order refuses the size, other sizes work, all sizes out means product out, POS socket toggles a size", async () => {
  const { normalizeSoldOutSizes } = require("../live-orders");
  assert.deepStrictEqual(normalizeSoldOutSizes(["prod-2::وسط", "prod-2::وسط", "bad", "::x", "p::"]), ["prod-2::وسط"]);
  const prods = [{ _id: "prod-2", name: { ar: "بيتزا" }, price: 0, sizes: [{ name: "وسط", price: 80 }, { name: "كبير", price: 120 }], category: "بيتزا", isAvailable: true }];
  const mk = (list) => ({ ...baseRestaurant, customUI: { soldOutSizes: list } });
  const body = (sz) => ({ items: [{ productId: "prod-2", sizeName: sz, qty: 1 }], tableNumber: "1" });
  const r1 = buildOrder({ restaurant: mk(["prod-2::وسط"]), products: prods, body: body("وسط") });
  assert.strictEqual(r1.code, "SOLD_OUT");
  assert.strictEqual(r1.sizeName, "وسط");
  assert.ok(!buildOrder({ restaurant: mk(["prod-2::وسط"]), products: prods, body: body("كبير") }).error);
  assert.strictEqual(buildOrder({ restaurant: mk(["prod-2::وسط", "prod-2::كبير"]), products: prods, body: body("كبير") }).code, "SOLD_OUT");

  const app = express(); app.use(express.json());
  const srv = require("http").createServer(app); const io = new SIO(srv);
  const state = { restaurant: { ...baseRestaurant, customUI: { liveOrders: { enabled: true } } } };
  const fakeDb = { ensure: async () => {}, getKey: async () => ({ key_hash: sha256("imk_test"), key_hint: "test" }), setKey: async () => {}, insertOrder: async () => {}, oldest: async () => null, bumpAttempts: async () => {}, remove: async () => {} };
  const store = {
    getRestaurantBySlug: async () => state.restaurant, getRestaurantById: async () => state.restaurant, getRestaurantByOwner: async () => state.restaurant,
    getProducts: async () => prods,
    writeCustomUI: async (id, fn) => { state.restaurant = { ...state.restaurant, customUI: fn(state.restaurant.customUI || {}) }; return { ok: true }; },
  };
  createLiveOrders({ app, io, db: fakeDb, store, protect: (q, s, n) => n(), restrictTo: () => (a, b, n) => n(), log: { log() {}, error() {} } });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const pos = cli("http://127.0.0.1:" + srv.address().port + "/pos", { auth: { slug: "demo", key: "imk_test" }, reconnection: false, transports: ["websocket"] });
  const call = (e, m) => new Promise((r) => pos.emit(e, m, r));
  try {
    await new Promise((res, rej) => { pos.on("ready", res); pos.on("connect_error", rej); });
    const on = await call("menu:soldout:set", { productId: "prod-2", size: "وسط", soldOut: true });
    assert.strictEqual(on.ok, true);
    assert.deepStrictEqual(state.restaurant.customUI.soldOutSizes, ["prod-2::وسط"]);
    const l = await call("menu:list", {});
    assert.strictEqual(l.products[0].sizes[0].soldOut, true);
    assert.strictEqual(l.products[0].sizes[1].soldOut, false);
    assert.strictEqual(l.products[0].soldOut, false, "product-level flag untouched");
    assert.strictEqual((await call("menu:soldout:set", { productId: "prod-2", size: "مش موجود", soldOut: true })).code, "NOT_FOUND");
    assert.strictEqual((await call("menu:soldout:set", { productId: "prod-2", size: "وسط", soldOut: false })).ok, true);
    assert.strictEqual(state.restaurant.customUI.soldOutSizes, undefined);
  } finally { pos.close(); io.close(); srv.close(); }
});
