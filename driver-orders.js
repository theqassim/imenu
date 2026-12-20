"use strict";
// Driver app over the internet: the offline cashier pushes its delivery orders here,
// the driver's phone pulls them on mobile data and pushes back accept / delivered,
// and the cashier pulls those actions and applies them to its own order (money is
// booked on the PC only — the cloud never computes a total).
//
// Every row is written and read under the venue's restaurant_id, taken from the POS
// key (cashier side) or from the driver's token (phone side) — never from the body.
//
// Endpoints
//   POS (headers x-imenu-slug + x-imenu-key, the same key the live-orders channel uses)
//     POST /api/v1/pos/driver/sync            { roster, orders, settlements }
//     GET  /api/v1/pos/driver/events?since=   -> driver actions to apply
//     POST /api/v1/pos/driver/events/ack      { ids }
//   Driver app (Authorization: Bearer <driver token>)
//     POST /api/v1/driver-app/login           { slug, driverId, pin, device }
//     GET  /api/v1/driver-app/me
//     GET  /api/v1/driver-app/orders
//     POST /api/v1/driver-app/orders/:id/accept
//     POST /api/v1/driver-app/orders/:id/delivered  { method }

const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const METHODS = ["cash", "visa", "instapay", "wallet"];
const PIN_WINDOW_MS = 10 * 60 * 1000;
const PIN_MAX_TRIES = 10;
const TOKEN_DAYS = 90;

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const safeEqualHex = (a, b) => {
  try {
    const x = Buffer.from(String(a), "hex");
    const y = Buffer.from(String(b), "hex");
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
  } catch (_) {
    return false;
  }
};
const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pinHash = (pin, salt) => crypto.createHash("sha256").update(String(salt) + ":" + String(pin)).digest("hex");

function createDriverOrders({ app, db, posDb, resolveRestaurant, log = console, jwtSecret = process.env.JWT_SECRET }) {
  let schemaReady = null;
  const ensureSchema = async () => {
    if (!schemaReady) {
      schemaReady = (async () => {
        await db.ensure();
        return true;
      })().catch((e) => {
        schemaReady = null;
        throw e;
      });
    }
    return schemaReady;
  };

  const attempts = new Map();
  function tooManyTries(key) {
    const now = Date.now();
    const row = attempts.get(key);
    if (!row || now - row.start > PIN_WINDOW_MS) {
      attempts.set(key, { start: now, count: 1 });
      return false;
    }
    row.count += 1;
    return row.count > PIN_MAX_TRIES;
  }
  function clearTries(key) { attempts.delete(key); }

  // ---- POS auth: the venue's own live-orders key ----
  async function posVenue(req) {
    const slug = clean(req.headers["x-imenu-slug"], 80).toLowerCase();
    const key = String(req.headers["x-imenu-key"] || "");
    if (!slug || !key) return { error: [401, "مفتاح المكان مطلوب"] };
    const restaurant = await resolveRestaurant(slug);
    if (!restaurant) return { error: [401, "المكان غير معروف"] };
    const rid = String(restaurant._id);
    const keyRow = await posDb.getKey(rid);
    if (!keyRow || !safeEqualHex(keyRow.key_hash, sha256(key))) return { error: [401, "المفتاح غلط"] };
    return { rid, restaurant };
  }

  // ---- driver auth: token carries the venue and the driver ----
  async function driverSession(req) {
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return { error: [401, "سجّل الدخول الأول"] };
    let decoded;
    try {
      decoded = jwt.verify(token, jwtSecret);
    } catch (e) {
      return { error: [401, "انتهت الجلسة، سجّل دخول تاني"] };
    }
    if (decoded.role !== "driver" || !decoded.driverId || !decoded.slug) return { error: [401, "الجلسة مش صالحة"] };
    const restaurant = await resolveRestaurant(decoded.slug);
    if (!restaurant) return { error: [401, "المكان غير معروف" ] };
    const rid = String(restaurant._id);
    const driver = await db.getDriver(rid, decoded.driverId);
    if (!driver) return { error: [401, "حساب المندوب مش متاح" ] };
    return { rid, restaurant, driver, driverId: String(decoded.driverId) };
  }

  const wrap = (fn) => async (req, res) => {
    try {
      await ensureSchema();
      await fn(req, res);
    } catch (e) {
      log.error("driver-app:", e.message);
      res.status(503).json({ message: "الخدمة مش متاحة دلوقتي" });
    }
  };

  // ================= cashier side =================

  app.post("/api/v1/pos/driver/sync", wrap(async (req, res) => {
    const auth = await posVenue(req);
    if (auth.error) return res.status(auth.error[0]).json({ message: auth.error[1] });
    const body = req.body || {};
    const roster = Array.isArray(body.roster) ? body.roster.slice(0, 500).map((d) => ({
      id: clean(d.id, 40),
      name: clean(d.name, 120),
      phone: clean(d.phone, 40),
      pinHash: clean(d.pinHash, 80),
      pinSalt: clean(d.pinSalt, 80),
      active: d.active !== false,
    })).filter((d) => d.id && d.name) : [];
    const orders = Array.isArray(body.orders) ? body.orders.slice(0, 500).map((o) => ({
      id: clean(o.id, 80),
      driverId: clean(o.driverId, 40),
      driverName: clean(o.driverName, 120),
      orderNum: clean(o.orderNum, 40),
      createdAt: clean(o.createdAt, 40),
      customerName: clean(o.customerName, 120),
      customerPhone: clean(o.customerPhone, 40),
      customerAddress: clean(o.customerAddress, 400),
      landmark: clean(o.landmark, 200),
      zoneName: clean(o.zoneName, 120),
      deliveryFee: round2(o.deliveryFee),
      totalPrice: round2(o.totalPrice),
      subTotal: round2(o.subTotal),
      discountAmount: round2(o.discountAmount),
      items: Array.isArray(o.items) ? o.items.slice(0, 100).map((it) => ({ name: clean(it.name, 160), qty: Number(it.qty) || 1, price: round2(it.price) })) : [],
      orderNote: clean(o.orderNote, 300),
      state: ["active", "delivered", "cancelled"].indexOf(o.state) > -1 ? o.state : "active",
    })).filter((o) => o.id && o.driverId) : [];
    const settlements = Array.isArray(body.settlements) ? body.settlements.slice(0, 200).map((s) => ({
      id: clean(s.id, 40),
      driverId: clean(s.driverId, 40),
      amount: round2(s.amount),
      createdBy: clean(s.createdBy, 80),
      createdAt: clean(s.createdAt, 40),
    })).filter((s) => s.id && s.driverId) : [];
    await db.setRoster(auth.rid, roster);
    await db.upsertOrders(auth.rid, orders);
    await db.setSettlements(auth.rid, settlements);
    res.json({ status: "success", data: { roster: roster.length, orders: orders.length, settlements: settlements.length } });
  }));

  app.get("/api/v1/pos/driver/events", wrap(async (req, res) => {
    const auth = await posVenue(req);
    if (auth.error) return res.status(auth.error[0]).json({ message: auth.error[1] });
    const since = clean(req.query.since, 40);
    const events = await db.listEvents(auth.rid, since || null, Number(req.query.limit) || 100);
    res.json({ status: "success", data: { events } });
  }));

  app.post("/api/v1/pos/driver/events/ack", wrap(async (req, res) => {
    const auth = await posVenue(req);
    if (auth.error) return res.status(auth.error[0]).json({ message: auth.error[1] });
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 200).map((i) => clean(i, 80)) : [];
    await db.ackEvents(auth.rid, ids);
    res.json({ status: "success", data: { acked: ids.length } });
  }));

  // ================= driver app =================

  app.post("/api/v1/driver-app/login", wrap(async (req, res) => {
    const slug = clean(req.body && req.body.slug, 80).toLowerCase();
    const driverId = clean(req.body && req.body.driverId, 40);
    const pin = String((req.body && req.body.pin) || "").trim();
    if (!slug || !driverId || !pin) return res.status(400).json({ message: "اكتب كود المكان واختار اسمك واكتب الكود" });
    const restaurant = await resolveRestaurant(slug);
    if (!restaurant) return res.status(401).json({ message: "كود المكان غلط" });
    const rid = String(restaurant._id);
    if (tooManyTries(rid + ":" + driverId)) return res.status(429).json({ message: "محاولات كتير، استنى شوية وجرب تاني" });
    const driver = await db.getDriver(rid, driverId);
    if (!driver) return res.status(401).json({ message: "المندوب مش موجود في المكان ده" });
    if (!driver.pinHash || !driver.pinSalt) return res.status(400).json({ message: "لسه مفيش كود ليك. المالك أو المدير بيحدده من الكاشير." });
    if (!safeEqualHex(driver.pinHash, pinHash(pin, driver.pinSalt))) return res.status(401).json({ message: "الكود غلط" });
    clearTries(rid + ":" + driverId);
    const token = jwt.sign({ role: "driver", slug, driverId, rid }, jwtSecret, { expiresIn: TOKEN_DAYS + "d" });
    res.json({
      status: "success",
      data: {
        token,
        driver: { id: driver.id, name: driver.name, phone: driver.phone || "" },
        restaurant: { id: restaurant._id, name: restaurant.name || "", slug },
      },
    });
  }));

  // قايمة أسماء المناديب للمكان (بدون تليفونات ولا أكواد) عشان المندوب يختار اسمه قبل الدخول.
  const rosterHits = new Map();
  app.get("/api/v1/driver-app/roster", wrap(async (req, res) => {
    const ip = String((req.headers["x-forwarded-for"] || "").split(",")[0] || req.ip || "").trim();
    const now = Date.now();
    const hit = rosterHits.get(ip);
    if (!hit || now - hit.start > 60000) rosterHits.set(ip, { start: now, count: 1 });
    else { hit.count += 1; if (hit.count > 60) return res.status(429).json({ message: "محاولات كتير، استنى شوية" }); }
    const slug = clean(req.query.slug, 80).toLowerCase();
    if (!slug) return res.status(400).json({ message: "كود المكان مطلوب" });
    const restaurant = await resolveRestaurant(slug);
    if (!restaurant) return res.status(401).json({ message: "كود المكان غلط" });
    const riders = await db.getRoster(String(restaurant._id));
    res.json({ status: "success", data: { restaurant: { id: restaurant._id, name: restaurant.name || "", slug }, drivers: riders.map((d) => ({ id: d.id, name: d.name })) } });
  }));

  app.get("/api/v1/driver-app/me", wrap(async (req, res) => {
    const s = await driverSession(req);
    if (s.error) return res.status(s.error[0]).json({ message: s.error[1] });
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: true });
    const today = new Date().toISOString().slice(0, 10);
    let total = 0, delivered = 0;
    const by = { cash: 0, visa: 0, instapay: 0, wallet: 0 };
    for (const o of orders) {
      if (o.state !== "delivered") continue;
      if (String(o.deliveredAt || "").slice(0, 10) !== today) continue;
      delivered += 1;
      const t = round2(o.totalPrice);
      total += t;
      const m = METHODS.indexOf(o.collectedMethod) > -1 ? o.collectedMethod : "cash";
      by[m] += t;
    }
    const settlements = await db.listSettlements(s.rid, s.driverId);
    const settled = settlements.reduce((a, x) => a + round2(x.amount), 0);
    res.json({
      status: "success",
      data: {
        driver: { id: s.driver.id, name: s.driver.name, phone: s.driver.phone || "" },
        restaurant: { id: s.restaurant._id, name: s.restaurant.name || "", slug: s.restaurant.slug },
        today: { delivered, total: round2(total), byMethod: by },
        cash: { collected: round2(total), settled: round2(settled), held: round2(Math.max(0, total - settled)) },
        settlements,
      },
    });
  }));

  // طلب تسوية: المندوب بيطلب من التطبيق، والكاشير هو اللي بيعتمد على جهازه.
  // السيرفر بيسجل الطلب كحدث للكاشير، ومش بيحسب فلوس ولا بيسجل تسوية بنفسه.
  app.post("/api/v1/driver-app/settlements/request", wrap(async (req, res) => {
    const s = await driverSession(req);
    if (s.error) return res.status(s.error[0]).json({ message: s.error[1] });
    const amount = round2(req.body && req.body.amount);
    if (!(amount > 0)) return res.status(400).json({ message: "المبلغ لازم يكون أكبر من صفر" });
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: true });
    const settled = (await db.listSettlements(s.rid, s.driverId)).reduce((a, x) => a + round2(x.amount), 0);
    const collected = orders.filter((o) => o.state === "delivered").reduce((a, o) => a + round2(o.totalPrice), 0);
    const held = round2(Math.max(0, collected - settled));
    if (!(held > 0)) return res.status(400).json({ message: "مفيش كاش معاك تسلّمه" });
    if (amount > held + 0.01) return res.status(400).json({ message: "المبلغ أكبر من الكاش اللي معاك (" + held.toFixed(2) + ")" });
    const at = new Date().toISOString();
    await db.addEvent(s.rid, { id: crypto.randomBytes(9).toString("hex"), type: "settle_request", orderId: "", driverId: s.driverId, driverName: s.driver.name, amount, at });
    res.json({ status: "success", data: { amount, at } });
  }));

  app.get("/api/v1/driver-app/orders", wrap(async (req, res) => {
    const s = await driverSession(req);
    if (s.error) return res.status(s.error[0]).json({ message: s.error[1] });
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: req.query.include === "done" });
    res.json({ status: "success", data: { orders } });
  }));

  app.post("/api/v1/driver-app/orders/:id/accept", wrap(async (req, res) => {
    const s = await driverSession(req);
    if (s.error) return res.status(s.error[0]).json({ message: s.error[1] });
    const id = clean(req.params.id, 80);
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: false });
    const order = orders.find((o) => String(o.id) === id);
    if (!order) return res.status(404).json({ message: "الأوردر مش موجود أو مش عليك" });
    const at = new Date().toISOString();
    await db.setOrderState(s.rid, id, "active", { acceptedAt: at, acceptedBy: s.driver.name });
    await db.addEvent(s.rid, { id: crypto.randomBytes(9).toString("hex"), type: "accepted", orderId: id, driverId: s.driverId, driverName: s.driver.name, at });
    res.json({ status: "success", data: { acceptedAt: at } });
  }));

  app.post("/api/v1/driver-app/orders/:id/delivered", wrap(async (req, res) => {
    const s = await driverSession(req);
    if (s.error) return res.status(s.error[0]).json({ message: s.error[1] });
    const id = clean(req.params.id, 80);
    const method = clean(req.body && req.body.method, 20);
    if (METHODS.indexOf(method) < 0) return res.status(400).json({ message: "اختار طريقة الدفع" });
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: false });
    const order = orders.find((o) => String(o.id) === id);
    if (!order) return res.status(404).json({ message: "الأوردر مش موجود أو مش عليك" });
    const at = new Date().toISOString();
    // The cloud records the action; the cashier books the money on the PC.
    await db.setOrderState(s.rid, id, "delivered", { deliveredAt: at, collectedMethod: method, collectedByName: s.driver.name });
    await db.addEvent(s.rid, { id: crypto.randomBytes(9).toString("hex"), type: "delivered", orderId: id, driverId: s.driverId, driverName: s.driver.name, method, at });
    res.json({ status: "success", data: { deliveredAt: at, method } });
  }));

  return { ensureSchema };
}

module.exports = { createDriverOrders, pinHash, METHODS };
