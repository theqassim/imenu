"use strict";
// Suggest automation: the shared rule, the tag guesses, and the owner/admin routes.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSuggestions, flagsOf } = require("../suggestions");
const RULE = require("../public/assets/js/suggest-rule");

// ---------- the rule ----------
const menu = [
  { _id: "p1", name: { ar: "فرخة مشوية" }, category: "فراخ الشواية", price: 250, tags: { type: "chicken", role: "main" }, isAvailable: true },
  { _id: "p2", name: { ar: "فرخة بروستد" }, category: "فراخ البروستيد", price: 220, tags: { type: "chicken", role: "main" }, isAvailable: true },
  { _id: "p3", name: { ar: "سلطة خضراء" }, category: "المقبلات و السلطات", price: 50, tags: { type: "veg", role: "side" }, isAvailable: true },
  { _id: "p4", name: { ar: "تبولة" }, category: "المقبلات و السلطات", price: 75, tags: { type: "veg", role: "side" }, isAvailable: true },
  { _id: "p5", name: { ar: "بيبسي" }, category: "المشروبات", price: 20, tags: { type: "drinks", role: "drink" }, isAvailable: true },
  { _id: "p6", name: { ar: "بطاطس" }, category: "المقبلات و السلطات", price: 30, tags: { type: "veg", role: "side" }, isAvailable: false },
  { _id: "p7", name: { ar: "كولا" }, category: "المشروبات", price: 20, tags: { type: "drinks", role: "drink" }, isAvailable: true, soldOut: true },
  { _id: "p8", name: { ar: "صنف من غير وسم" }, category: "أخرى", price: 10, isAvailable: true },
];

test("normalizeTags keeps only known ids and survives junk", () => {
  assert.deepEqual(RULE.normalizeTags({ type: "chicken", role: "main" }), { type: "chicken", role: "main" });
  assert.deepEqual(RULE.normalizeTags('{"type":"veg","role":"side"}'), { type: "veg", role: "side" });
  assert.deepEqual(RULE.normalizeTags({ type: "chicken", role: "sauce" }), { type: "chicken", role: null });
  assert.deepEqual(RULE.normalizeTags({ type: 5, role: null }), { type: null, role: null });
  assert.deepEqual(RULE.normalizeTags(null), { type: null, role: null });
  assert.deepEqual(RULE.normalizeTags(["chicken"]), { type: null, role: null });
});

test("a main dish offers sides and drinks, never its own type, never sold-out or unavailable", () => {
  const out = RULE.suggest({ products: menu, itemId: "p1", cartIds: [] });
  const ids = out.map((p) => p._id);
  assert.ok(!ids.includes("p2"), "same type (chicken) is never suggested");
  assert.ok(!ids.includes("p6"), "unavailable item is skipped");
  assert.ok(!ids.includes("p7"), "sold-out item is skipped");
  assert.deepEqual(ids.slice().sort(), ["p3", "p4", "p5"]);
  assert.ok(ids.length <= RULE.MAX_SUGGESTIONS);
});

test("items already in the cart are not offered again", () => {
  const out = RULE.suggest({ products: menu, itemId: "p1", cartIds: ["p3", "p5"] });
  assert.deepEqual(out.map((p) => p._id), ["p4"]);
});

test("adding a side leads to drinks only, adding a drink leads to sides only", () => {
  assert.deepEqual(RULE.suggest({ products: menu, itemId: "p3", cartIds: [] }).map((p) => p._id), ["p5"]);
  const fromDrink = RULE.suggest({ products: menu, itemId: "p5", cartIds: [] }).map((p) => p._id).sort();
  assert.deepEqual(fromDrink, ["p3", "p4"]);
});

test("two names that contain one another are offered once", () => {
  const dupes = [
    { _id: "m1", name: { ar: "فرخة مشوية" }, price: 100, tags: { type: "chicken", role: "main" } },
    { _id: "s1", name: { ar: "تومية" }, price: 15, tags: { type: "veg", role: "side" } },
    { _id: "s2", name: { ar: "تومية سبايسي" }, price: 15, tags: { type: "veg", role: "side" } },
    { _id: "s3", name: { ar: "تبولة" }, price: 75, tags: { type: "veg", role: "side" } },
  ];
  assert.deepEqual(RULE.suggest({ products: dupes, itemId: "m1", cartIds: [] }).map((p) => p._id).sort(), ["s1", "s3"]);
});

test("a product repeated in the payload is offered once", () => {
  const repeated = [menu[0], menu[0], menu[2], menu[2], menu[4]];
  assert.deepEqual(RULE.suggest({ products: repeated, itemId: "p1", cartIds: [] }).map((p) => p._id).sort(), ["p3", "p5"]);
});

test("one visitor gets a stable answer, two visitors can differ", () => {
  const again = (seed) => RULE.suggest({ products: menu, itemId: "p1", cartIds: [], seed }).map((p) => p._id).join(",");
  assert.equal(again("visitor-a"), again("visitor-a"));
  const seen = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map(again));
  assert.ok(seen.size > 1, "different visitors should not all get the same list");
});

test("what the venue sells leads, and equal sellers rotate between visitors", () => {
  const wide = [
    { _id: "m", name: { ar: "فرخة" }, price: 100, tags: { type: "chicken", role: "main" } },
    { _id: "s1", name: { ar: "سلطة" }, price: 20, tags: { type: "veg", role: "side" } },
    { _id: "s2", name: { ar: "تبولة" }, price: 25, tags: { type: "veg", role: "side" } },
    { _id: "s3", name: { ar: "فتوش" }, price: 30, tags: { type: "veg", role: "side" } },
    { _id: "s4", name: { ar: "بطاطس" }, price: 15, tags: { type: "veg", role: "side" } },
    { _id: "d1", name: { ar: "بيبسي" }, price: 10, tags: { type: "drinks", role: "drink" } },
  ];
  const popularity = { s3: 40, s2: 3, s1: 3, s4: 3 };
  for (const seed of ["a", "b", "c", "d", "e", "f"]) {
    const ids = RULE.suggest({ products: wide, itemId: "m", cartIds: [], seed, popularity }).map((p) => p._id);
    assert.equal(ids[0], "s3", "the best seller leads for every visitor");
    assert.ok(ids.includes("d1"), "a drink still makes the list");
    assert.ok(ids.length <= 3);
  }
  const seconds = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((seed) =>
    RULE.suggest({ products: wide, itemId: "m", cartIds: [], seed, popularity }).map((p) => p._id)[1]));
  assert.ok(seconds.size > 1, "items that sell the same rotate between visitors");
});

test("no order history still gives two or three sensible picks", () => {
  const ids = RULE.suggest({ products: menu, itemId: "p1", cartIds: [], seed: "x", popularity: null }).map((p) => p._id);
  assert.ok(ids.length >= 2 && ids.length <= 3);
});

test("untagged item, unknown item and empty menu produce nothing", () => {
  assert.deepEqual(RULE.suggest({ products: menu, itemId: "p8", cartIds: [] }), []);
  assert.deepEqual(RULE.suggest({ products: menu, itemId: "nope", cartIds: [] }), []);
  assert.deepEqual(RULE.suggest({ products: [], itemId: "p1", cartIds: [] }), []);
  assert.deepEqual(RULE.suggest({ products: null }), []);
});

test("guessTags reads the section first, then the item name", () => {
  assert.deepEqual(RULE.guessTags("فرخة شواية", "فراخ الشواية"), { type: "chicken", role: "main" });
  assert.deepEqual(RULE.guessTags("سلطة خضراء", "المقبلات و السلطات"), { type: "veg", role: "side" });
  assert.deepEqual(RULE.guessTags("تبولة", "المقبلات و السلطات"), { type: "veg", role: "side" });
  assert.deepEqual(RULE.guessTags("شاي", "المشروبات"), { type: "drinks", role: "drink" });
  assert.deepEqual(RULE.guessTags("بسبوسة", "الحلويات"), { type: "dessert", role: "dessert" });
  assert.deepEqual(RULE.guessTags("سندويتش شاورما", "سندويتشات الشاورما"), { type: null, role: "main" });
  assert.deepEqual(RULE.guessTags("حاجة غريبة", "قسم جديد"), { type: null, role: null });
});

test("priceOf falls back to the cheapest size", () => {
  assert.equal(RULE.priceOf({ price: 0, sizes: [{ price: 30 }, { price: 15 }] }), 15);
  assert.equal(RULE.priceOf({ price: 40, sizes: [{ price: 30 }] }), 40);
  assert.equal(RULE.priceOf({}), 0);
});

// ---------- routes ----------
function fakeSupabase(state) {
  function table(name) {
    const filters = {};
    let mode = "select", payload = null, ids = null;
    const chain = {
      select() { return chain; },
      eq(k, v) { filters[k] = v; return chain; },
      in(k, v) { ids = v; return chain; },
      update(v) { mode = "update"; payload = v; return chain; },
      single() { return finish(true); },
      maybeSingle() { return finish(true); },
      then(resolve, reject) { return finish(false).then(resolve, reject); },
    };
    function rows() {
      const list = state[name] || [];
      return list.filter((r) => Object.entries(filters).every(([k, v]) => String(r[k]) === String(v)) && (!ids || ids.includes(r._id)));
    }
    function finish(single) {
      if (mode === "update") {
        const hit = rows();
        hit.forEach((r) => Object.assign(r, payload));
        state.writes.push({ table: name, payload, count: hit.length, filters: { ...filters } });
        return Promise.resolve({ data: hit.map((r) => ({ _id: r._id })), error: null });
      }
      const hit = rows();
      if (single) return Promise.resolve(hit.length ? { data: hit[0], error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } });
      return Promise.resolve({ data: hit, error: null });
    }
    return chain;
  }
  return { from: table };
}

function appWith(state, user) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  const protect = (req, res, next) => (req.user ? next() : res.status(401).json({ message: "login required" }));
  const restrictTo = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ message: "not allowed" }));
  const supabase = fakeSupabase(state);
  const writeCustomUI = async (id, build) => {
    const row = state.restaurants.find((r) => r._id === id);
    row.customUI = build(row.customUI || {});
    return { ok: true, customUI: row.customUI };
  };
  createSuggestions({ app, supabase, protect, restrictTo, writeCustomUI });
  return app.listen(0);
}

async function call(server, method, path, body) {
  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function baseState() {
  return {
    restaurants: [
      { _id: "r1", slug: "dahab", restaurantName: "دهب", owner: "u1", customUI: {} },
      { _id: "r2", slug: "other", restaurantName: "غيره", owner: "u2", customUI: { suggestions: { online: true, cashier: false } } },
    ],
    products: [
      { _id: "a1", restaurant: "r1", name: { ar: "فرخة مشوية" }, category: "فراخ الشواية", price: 250, tags: { type: "chicken", role: "main" }, isAvailable: true },
      { _id: "a2", restaurant: "r1", name: { ar: "سلطة خضراء" }, category: "المقبلات و السلطات", price: 50, isAvailable: true },
      { _id: "b1", restaurant: "r2", name: { ar: "بيتزا" }, category: "بيتزا", price: 100, isAvailable: true },
    ],
    writes: [],
  };
}

const owner = { _id: "u1", role: "owner" };
const admin = { _id: "root", role: "admin" };

test("flagsOf defaults to off and reads only explicit true", () => {
  assert.deepEqual(flagsOf({}), { online: false, cashier: false });
  assert.deepEqual(flagsOf({ suggestions: { online: "yes", cashier: true } }), { online: false, cashier: true });
  assert.deepEqual(flagsOf(null), { online: false, cashier: false });
});

test("only the platform can flip the switches, and each surface keeps its own value", async () => {
  const state = baseState();
  let server = appWith(state, admin);
  let r = await call(server, "PATCH", "/api/v1/suggestions/flags/r1", { online: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.flags, { online: true, cashier: false });
  r = await call(server, "PATCH", "/api/v1/suggestions/flags/r1", { cashier: true });
  assert.deepEqual(r.body.data.flags, { online: true, cashier: true });
  r = await call(server, "PATCH", "/api/v1/suggestions/flags/r1", {});
  assert.equal(r.status, 400);
  r = await call(server, "PATCH", "/api/v1/suggestions/flags/missing", { online: true });
  assert.equal(r.status, 404);
  server.close();

  server = appWith(baseState(), owner);
  r = await call(server, "PATCH", "/api/v1/suggestions/flags/r1", { online: true });
  assert.equal(r.status, 403);
  server.close();
});

test("public suggestions stay silent until the online switch is on", async () => {
  const state = baseState();
  const server = appWith(state, admin);
  let r = await call(server, "GET", "/api/v1/suggestions/item/dahab?item=a1");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { enabled: false, items: [] });

  state.restaurants[0].customUI = { suggestions: { online: true, cashier: false } };
  state.products.find((p) => p._id === "a2").tags = { type: "veg", role: "side" };
  r = await call(server, "GET", "/api/v1/suggestions/item/dahab?item=a1");
  assert.equal(r.body.data.enabled, true);
  assert.deepEqual(r.body.data.items.map((i) => i._id), ["a2"]);

  r = await call(server, "GET", "/api/v1/suggestions/item/nope?item=a1");
  assert.equal(r.status, 404);
  server.close();
});

test("owner saves tags for their own items only", async () => {
  const state = baseState();
  let server = appWith(state, owner);
  let r = await call(server, "PATCH", "/api/v1/suggestions/tags", { restaurantId: "r1", updates: [{ productId: "a2", tags: { type: "veg", role: "side" } }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.saved, 1);
  assert.deepEqual(state.products.find((p) => p._id === "a2").tags, { type: "veg", role: "side" });

  // a product of another venue is refused, and nothing is written
  state.writes.length = 0;
  r = await call(server, "PATCH", "/api/v1/suggestions/tags", { restaurantId: "r1", updates: [{ productId: "b1", tags: { type: "veg", role: "side" } }] });
  assert.equal(r.status, 403);
  assert.equal(state.writes.length, 0);

  // clearing a tag writes null
  r = await call(server, "PATCH", "/api/v1/suggestions/tags", { restaurantId: "r1", updates: [{ productId: "a2", tags: { type: null, role: null } }] });
  assert.equal(r.status, 200);
  assert.equal(state.products.find((p) => p._id === "a2").tags, null);
  server.close();

  // another venue's owner cannot touch r1
  server = appWith(baseState(), { _id: "u2", role: "owner" });
  r = await call(server, "PATCH", "/api/v1/suggestions/tags", { restaurantId: "r1", updates: [{ productId: "a1", tags: { type: "meat", role: "main" } }] });
  assert.equal(r.status, 403);
  server.close();
});

test("auto-tag fills only what is empty, and skips what it cannot guess", async () => {
  const state = baseState();
  const server = appWith(state, owner);
  const r = await call(server, "POST", "/api/v1/suggestions/auto-tag", { restaurantId: "r1" });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.saved, 1); // only a2 was empty; a1 already had tags
  assert.deepEqual(state.products.find((p) => p._id === "a2").tags, { type: "veg", role: "side" });
  assert.deepEqual(state.products.find((p) => p._id === "a1").tags, { type: "chicken", role: "main" });

  // overwrite re-guesses the tagged ones too, but never rewrites an identical tag
  state.products.find((p) => p._id === "a1").tags = { type: "meat", role: "main" };
  state.writes.length = 0;
  const r2 = await call(server, "POST", "/api/v1/suggestions/auto-tag", { restaurantId: "r1", overwrite: true });
  assert.equal(r2.body.data.saved, 1);
  assert.deepEqual(state.products.find((p) => p._id === "a1").tags, { type: "chicken", role: "main" });
  server.close();
});

test("overview returns products, flags and counts for the owner", async () => {
  const state = baseState();
  const server = appWith(state, owner);
  const r = await call(server, "GET", "/api/v1/suggestions/overview?restaurantId=r1");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.counts, { total: 2, tagged: 1, untagged: 1 });
  assert.deepEqual(r.body.data.flags, { online: false, cashier: false });
  assert.equal(r.body.data.maxSuggestions, 3);
  assert.ok(r.body.data.types.some((t) => t.id === "chicken"));
  const denied = await call(server, "GET", "/api/v1/suggestions/overview?restaurantId=r2");
  assert.equal(denied.status, 403);
  server.close();
});
