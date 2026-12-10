"use strict";
// Online menu "عرض البيتزا" (2+1): the free unit is priced on the server, never by the customer.
const test = require("node:test");
const assert = require("node:assert");
const { buildOrder } = require("../live-orders");

const products = [
  { _id: "p1", name: { ar: "مارجريتا" }, price: 120, sizes: [], category: "بيتزا", isAvailable: true },
  { _id: "p2", name: { ar: "بيبروني" }, price: 140, sizes: [], category: "بيتزا", isAvailable: true },
  { _id: "p3", name: { ar: "كولا" }, price: 20, sizes: [], category: "مشروبات", isAvailable: true },
];
const pizzaOffer = (extra) => Object.assign({ enabled: true, buyQty: 2, freeQty: 1, scope: "all" }, extra || {});
const restaurant = (offer, extra) => Object.assign({
  _id: "r1", slug: "demo", taxRate: 0, serviceRate: 0, useTableNumbers: false, offers: [],
  customUI: offer === null ? {} : { pizzaOffer: offer },
}, extra || {});
const order = (items, offer, extra) => buildOrder({
  restaurant: restaurant(offer, extra), products, body: { items, orderType: "takeaway" }, posOnline: true,
});

test("three pizzas: the cheapest one is free", () => {
  const r = order([{ productId: "p1", qty: 1 }, { productId: "p2", qty: 2 }], pizzaOffer());
  assert.ok(r.order, JSON.stringify(r));
  assert.strictEqual(r.order.subTotal, 120 + 140 * 2 - 120);
  const gift = r.order.items.find((i) => i.price === 0);
  assert.ok(gift, "gift line missing");
  assert.strictEqual(gift.qty, 1);
  assert.strictEqual(r.order.totalPrice, 400 - 120);
});

test("two pizzas: no gift", () => {
  const r = order([{ productId: "p1", qty: 1 }, { productId: "p2", qty: 1 }], pizzaOffer());
  assert.strictEqual(r.order.subTotal, 260);
  assert.ok(!r.order.items.some((i) => i.price === 0));
});

test("six pizzas: two free", () => {
  const r = order([{ productId: "p1", qty: 6 }], pizzaOffer());
  assert.strictEqual(r.order.items.find((i) => i.price === 0).qty, 2);
  assert.strictEqual(r.order.subTotal, 120 * 6 - 240);
});

test("scope categories: drinks do not count", () => {
  const r = order([{ productId: "p1", qty: 2 }, { productId: "p3", qty: 5 }], pizzaOffer({ scope: "categories", categories: ["بيتزا"] }));
  assert.ok(!r.order.items.some((i) => i.price === 0));
  assert.strictEqual(r.order.subTotal, 240 + 100);
});

test("the switch off gives nothing", () => {
  const off = order([{ productId: "p1", qty: 3 }], pizzaOffer({ enabled: false }));
  assert.ok(!off.order.items.some((i) => i.price === 0));
  assert.strictEqual(off.order.subTotal, 360);
  const none = order([{ productId: "p1", qty: 3 }], null);
  assert.ok(!none.order.items.some((i) => i.price === 0));
});

test("a percent offer is untouched by the gift logic", () => {
  const pct = { id: "ofr_2", discountPercent: 10, applyPrices: true, enabled: true, scope: "all" };
  const r = buildOrder({ restaurant: { ...restaurant(null), offers: [pct] }, products, body: { items: [{ productId: "p1", qty: 3 }], orderType: "takeaway" }, posOnline: true });
  assert.ok(!r.order.items.some((i) => i.price === 0));
  assert.strictEqual(r.order.subTotal, 120 * 3 * 0.9);
});

test("tax and service are charged on the price after the gift", () => {
  const r = order([{ productId: "p1", qty: 3 }], pizzaOffer(), { taxRate: 10, serviceRate: 0 });
  assert.strictEqual(r.order.subTotal, 240);
  assert.strictEqual(r.order.taxAmount, 24);
  assert.strictEqual(r.order.totalPrice, 264);
});

test("the gift never exceeds the qualifying units", () => {
  const r = order([{ productId: "p1", qty: 3 }], pizzaOffer({ buyQty: 1, freeQty: 2 }));
  assert.strictEqual(r.order.items.find((i) => i.price === 0).qty, 2);
  const none = order([{ productId: "p1", qty: 3 }], pizzaOffer({ buyQty: 1, freeQty: 5 }));
  assert.ok(!none.order.items.some((i) => i.price === 0));
});
