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
const generateKey = () => "imk_" + crypto.randomBytes(24).toString("base64url");
const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pinHash = (pin, salt) => crypto.createHash("sha256").update(String(salt) + ":" + String(pin)).digest("hex");

function createDriverOrders({ app, db, posDb, store = null, resolveRestaurant, log = console, jwtSecret = process.env.JWT_SECRET, protect = null }) {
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

  // Driver links have their own pairing switch: not tied to customer online ordering.
  const driverLinksOn = (restaurant) => !!(restaurant && restaurant.customUI && restaurant.customUI.driverLinks && restaurant.customUI.driverLinks.enabled === true);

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
    if (!driverLinksOn(restaurant)) return { error: [403, "لينكات المندوبين مش مفعّلة للمكان ده"] };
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
    if (!driverLinksOn(restaurant)) return { error: [403, "لينكات المندوبين مش مفعّلة للمكان ده"] };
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

  // ===== driver-link settings (owner/admin on the site; independent of menu ordering) =====
  async function ownerRestaurant(req) {
    if (!store) return null;
    if (req.user && req.user.role === "owner") return store.getRestaurantByOwner(req.user.id);
    if (req.user && req.user.restaurant) return store.getRestaurantById(req.user.restaurant);
    return null;
  }
  // The owner dashboard calls these with his own login; without a parsed user the answer is a plain 401.
  const ownerOnly = (roles) => [
    ...(protect ? [protect] : []),
    (req, res, next) => {
      if (!req.user) return res.status(401).json({ message: "لازم تسجل دخول الأول" });
      if (!roles.includes(req.user.role)) return res.status(403).json({ message: "ليس لديك صلاحية" });
      next();
    },
  ];
  app.get("/api/v1/driver-links/settings", ...ownerOnly(["owner", "admin"]), wrap(async (req, res) => {
    const restaurant = await ownerRestaurant(req);
    if (!restaurant) return res.status(404).json({ message: "لا يوجد مكان مرتبط بحسابك" });
    const rid = String(restaurant._id);
    const keyRow = await posDb.getKey(rid);
    res.json({ status: "success", data: {
      enabled: driverLinksOn(restaurant), slug: restaurant.slug || "", hasKey: !!keyRow, keyHint: keyRow ? keyRow.key_hint : null,
      onlineMenuEnabled: !!(restaurant.customUI && restaurant.customUI.liveOrders && restaurant.customUI.liveOrders.enabled === true),
    } });
  }));
  app.patch("/api/v1/driver-links/settings", ...ownerOnly(["owner", "admin"]), wrap(async (req, res) => {
    const restaurant = await ownerRestaurant(req);
    if (!restaurant) return res.status(404).json({ message: "لا يوجد مكان مرتبط بحسابك" });
    if (!["owner", "admin"].includes(req.user && req.user.role)) return res.status(403).json({ message: "ليس لديك صلاحية" });
    const enabled = req.body && req.body.enabled === true;
    const customUI = { ...(restaurant.customUI && typeof restaurant.customUI === "object" ? restaurant.customUI : {}), driverLinks: { enabled } };
    if (!store || !store.updateRestaurantCustomUI) return res.status(503).json({ message: "مش متاح دلوقتي" });
    await store.updateRestaurantCustomUI(restaurant._id, customUI);
    res.json({ status: "success", data: { enabled } });
  }));
  app.post("/api/v1/driver-links/key", ...ownerOnly(["owner", "admin"]), wrap(async (req, res) => {
    const restaurant = await ownerRestaurant(req);
    if (!restaurant) return res.status(404).json({ message: "لا يوجد مكان مرتبط بحسابك" });
    if (!["owner", "admin"].includes(req.user && req.user.role)) return res.status(403).json({ message: "ليس لديك صلاحية" });
    const rid = String(restaurant._id);
    const key = generateKey();
    await posDb.setKey(rid, sha256(key), key.slice(-4));
    res.json({ status: "success", data: { slug: restaurant.slug || "", key, keyHint: key.slice(-4) } });
  }));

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
    const closedLinks = Array.isArray(body.closedLinks) ? body.closedLinks.slice(0, 1000).map((id) => clean(id, 80)).filter(Boolean) : [];
    for (const id of closedLinks) {
      const current = await db.getRow(auth.rid, linkId(id));
      if (current?.state === "active") await db.patchRow(auth.rid, linkId(id), "closed", { order: null });
    }
    for (const account of Array.isArray(body.accounts) ? body.accounts.slice(0, 100) : []) {
      const key = clean(account && account.key, 120);
      if (!/^o:(p|n):/.test(key)) continue;
      const row = await db.getRow(auth.rid, acctId(key));
      if (!row || row.state !== "active") continue;
      const snapshot = {
        venue: clean(body.venueName || row.venueName, 120),
        held: round2(account.held), pending: round2(account.pending),
        earned: round2(account.owedToDriver), net: round2(account.net), direction: clean(account.direction, 10), amountDue: round2(account.amountDue),
        orders: (Array.isArray(account.orders) ? account.orders.slice(0, 20) : []).map((o) => ({
          orderNum: clean(o.orderNum, 40), createdAt: clean(o.createdAt, 40), totalPrice: round2(o.totalPrice),
          state: clean(o.state, 40), status: clean(o.status, 40), method: clean(o.method, 20),
        })),
        handovers: (Array.isArray(account.handovers) ? account.handovers.slice(0, 20) : []).map((h) => ({
          amount: round2(h.amount), note: clean(h.note, 120), by: clean(h.by, 80), createdAt: clean(h.createdAt, 40),
        })),
        updatedAt: new Date().toISOString(),
      };
      await db.patchRow(auth.rid, acctId(key), null, { snapshot });
    }
    for (const o of Array.isArray(body.linkUpdates) ? body.linkUpdates.slice(0, 200) : []) {
      const id = clean(o && o.id, 80);
      if (!id) continue;
      const current = await db.getRow(auth.rid, linkId(id));
      if (current?.state !== "active") continue;
      if (Date.parse(current.expiresAt) <= Date.now() || await action(auth.rid, current, "delivered")) {
        await db.patchRow(auth.rid, linkId(id), "closed", { order: null });
        continue;
      }
      const latest = linkSnapshot(o, current.order.driverName);
      if (JSON.stringify(current.order) !== JSON.stringify(latest)) await db.patchRow(auth.rid, linkId(id), null, { order: latest });
    }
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
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 200).map((i) => clean(i, 100)) : [];
    await db.ackEvents(auth.rid, ids);
    res.json({ status: "success", data: { acked: ids.length } });
  }));

  // ================= outside driver: a single-order web link =================
  // مندوب شركة برّه مالوش حساب ولا كود. الكاشير بيديله لينك على واتساب، واللينك بيفتح صفحة
  // فيها الأوردر ده بس، وبيقفل لوحده لما الأوردر يتسلّم أو بعد المدة.

  const LINK_HOURS = 8;
  const privacyHeaders = (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" });
    next();
  };
  app.use("/api/v1/driver-link", privacyHeaders);
  app.get("/d/:token", privacyHeaders, (req, res) => {
    res.sendFile(require("path").join(__dirname, "public", "driver-link.html"), { cacheControl: false });
  });

  const linkId = (orderId) => "link:" + orderId;
  const actionId = (link, action) => "link:" + sha256(link.orderId) + ":" + action;
  const action = (rid, link, type) => db.getRow(rid, "ev:" + actionId(link, type));
  async function findLink(token) {
    const [rid, encoded, secret, extra] = String(token || "").split("~");
    if (extra !== undefined || !rid || !/^[A-Za-z0-9_.-]{1,80}$/.test(rid) || !/^[A-Za-z0-9_-]{1,110}$/.test(encoded || "") || !/^[A-Za-z0-9_-]{32}$/.test(secret || "")) return null;
    const orderId = Buffer.from(encoded, "base64url").toString("utf8");
    const link = await db.getRow(rid, linkId(orderId));
    if (!link || !safeEqualHex(link.secretHash, sha256(secret))) return null;
    return { rid, link };
  }
  async function openLink(req, res) {
    const found = await findLink(req.params.token);
    if (!found) { res.status(404).json({ message: "اللينك مش موجود" }); return null; }
    if (found.link.state !== "active" || Date.parse(found.link.expiresAt) <= Date.now() || await action(found.rid, found.link, "delivered")) {
      res.status(410).json({ message: "اللينك انتهى أو الأوردر اتقفل، كلّم المطعم" }); return null;
    }
    return found;
  }

  const linkSnapshot = (o, driverName) => ({
      orderNum: clean(o.orderNum, 40), customerName: clean(o.customerName, 120), customerPhone: clean(o.customerPhone, 40),
      customerAddress: clean(o.customerAddress, 400), landmark: clean(o.landmark, 200), totalPrice: round2(o.totalPrice), due: Number.isFinite(Number(o.due)) && o.due != null ? Math.min(round2(o.totalPrice), Math.max(0, round2(o.due))) : round2(o.totalPrice),
      items: Array.isArray(o.items) ? o.items.slice(0, 100).map((it) => ({ name: clean(it.name, 160), qty: Number(it.qty) || 1, price: round2(it.price) })) : [],
      orderNote: clean(o.orderNote, 300), driverName: clean(driverName, 120),
  });

  app.post("/api/v1/pos/driver/link", wrap(async (req, res) => {
    const auth = await posVenue(req);
    if (auth.error) return res.status(auth.error[0]).json({ message: auth.error[1] });
    const body = req.body || {};
    const orderId = clean(body.orderId, 80);
    const o = body.order;
    if (!orderId || !o || typeof o !== "object" || clean(o.id, 80) !== orderId) return res.status(400).json({ message: "بيانات الأوردر مطلوبة" });
    const previous = await db.getRow(auth.rid, linkId(orderId));
    if (previous && (previous.state !== "active" || await action(auth.rid, previous, "delivered"))) return res.status(409).json({ message: "الأوردر اتقفل خلاص" });
    const secret = crypto.randomBytes(24).toString("base64url");
    const token = auth.rid + "~" + Buffer.from(orderId).toString("base64url") + "~" + secret;
    const expiresAt = new Date(Date.now() + LINK_HOURS * 3600 * 1000).toISOString();
    const order = linkSnapshot(o, body.driverName);
    await db.putRow(auth.rid, { id: linkId(orderId), kind: "link", ref: orderId, state: "active", payload: {
      orderId, order, venueName: clean(auth.restaurant.name, 120), secretHash: sha256(secret), expiresAt,
    } });
    res.set("Cache-Control", "no-store");
    res.json({ status: "success", data: { token, path: "/d/" + token, expiresAt } });
  }));

  app.get("/api/v1/driver-link/:token", wrap(async (req, res) => {
    const got = await openLink(req, res);
    if (!got) return;
    const { rid, link } = got;
    const event = await action(rid, link, "accepted");
    res.json({ status: "success", data: { order: { ...link.order, acceptedAt: event?.at || null }, venue: { name: link.venueName }, expiresAt: link.expiresAt } });
  }));

  const record = (rid, link, type, extra) => db.recordEventOnce(rid, {
    id: actionId(link, type), type, orderId: link.orderId, driverId: "", driverName: link.order.driverName,
    outside: true, at: new Date().toISOString(), ...extra,
  });
  app.post("/api/v1/driver-link/:token/accept", wrap(async (req, res) => {
    const got = await openLink(req, res);
    if (!got) return;
    const event = await record(got.rid, got.link, "accepted");
    res.json({ status: "success", data: { acceptedAt: event.at } });
  }));
  app.post("/api/v1/driver-link/:token/delivered", wrap(async (req, res) => {
    const got = await openLink(req, res);
    if (!got) return;
    const method = clean(req.body && req.body.method, 20);
    if (!METHODS.includes(method)) return res.status(400).json({ message: "اختار طريقة الدفع" });
    if (!await action(got.rid, got.link, "accepted")) return res.status(409).json({ message: "اضغط استلمت الأول" });
    const feeRaw = req.body && req.body.feeInCash;
    const feeInCash = feeRaw === true || feeRaw === 1 ? 1 : (feeRaw === false || feeRaw === 0 ? 0 : null);
    if (feeInCash === null && (method === "instapay" || method === "wallet") && round2(got.link.order && got.link.order.deliveryFee) > 0) {
      return res.status(400).json({ message: "حدد رسوم التوصيل كانت جوه التحويل ولا كاش" });
    }
    const event = await record(got.rid, got.link, "delivered", { method, feeInCash });
    res.json({ status: "success", data: { deliveredAt: event.at, method: event.method } });
  }));

  // ===== outside driver account: a long-lived page per driver =====
  // The per-order link is single-use and gets forwarded; the account link is his own and
  // only ever shows that one driver at that one venue.

  const ACCOUNT_DAYS = 180;
  const accountHits = new Map();
  function accountThrottled(key) {
    const now = Date.now();
    const row = accountHits.get(key);
    if (!row || now - row.start > 60000) { accountHits.set(key, { start: now, count: 1 }); return false; }
    row.count += 1;
    return row.count > 30;
  }
  const acctId = (driverKey) => "acct:" + String(driverKey);
  app.use("/api/v1/driver-account", privacyHeaders);
  app.get("/d/me/:token", privacyHeaders, (req, res) => {
    res.sendFile(require("path").join(__dirname, "public", "driver-account.html"), { cacheControl: false });
  });

  async function findAccount(token) {
    const [rid, encoded, secret, extra] = String(token || "").split("~");
    if (extra !== undefined || !rid || !/^[A-Za-z0-9_.-]{1,80}$/.test(rid) || !/^[A-Za-z0-9_-]{1,160}$/.test(encoded || "") || !/^[A-Za-z0-9_-]{32}$/.test(secret || "")) return null;
    const driverKey = Buffer.from(encoded, "base64url").toString("utf8");
    const row = await db.getRow(rid, acctId(driverKey));
    if (!row || !safeEqualHex(row.secretHash, sha256(secret))) return null;
    if (row.state !== "active" || (row.expiresAt && Date.parse(row.expiresAt) <= Date.now())) return null;
    return { rid, row, driverKey };
  }

  app.post("/api/v1/pos/driver/account-link", wrap(async (req, res) => {
    const auth = await posVenue(req);
    if (auth.error) return res.status(auth.error[0]).json({ message: auth.error[1] });
    const body = req.body || {};
    const driverKey = clean(body.driverKey, 120);
    if (!/^o:(p|n):/.test(driverKey)) return res.status(400).json({ message: "لينك الحساب لمندوبين الشركات بس" });
    const secret = crypto.randomBytes(24).toString("base64url");
    const token = auth.rid + "~" + Buffer.from(driverKey).toString("base64url") + "~" + secret;
    const previous = await db.getRow(auth.rid, acctId(driverKey));
    const expiresAt = new Date(Date.now() + ACCOUNT_DAYS * 86400000).toISOString();
    await db.putRow(auth.rid, {
      id: acctId(driverKey), kind: "driveracct", ref: driverKey, state: "active",
      payload: {
        driverKey, driverName: clean(body.driverName, 120), driverPhone: clean(body.driverPhone, 40),
        secretHash: sha256(secret), expiresAt, venueName: clean(auth.restaurant && auth.restaurant.name, 120),
        snapshot: (previous && previous.snapshot) || null, createdAt: (previous && previous.createdAt) || new Date().toISOString(),
      },
    });
    res.set("Cache-Control", "no-store");
    res.json({ status: "success", data: { token, path: "/d/me/" + token, expiresAt } });
  }));

  app.get("/api/v1/driver-account/:token", wrap(async (req, res) => {
    const got = await findAccount(req.params.token);
    if (!got) return res.status(404).json({ message: "اللينك مش صالح، كلّم المطعم" });
    const snap = got.row.snapshot || null;
    res.json({ status: "success", data: { driver: { name: got.row.driverName, phone: got.row.driverPhone }, venue: { name: got.row.venueName || (snap && snap.venue) || "" }, account: snap, expiresAt: got.row.expiresAt } });
  }));

  app.post("/api/v1/driver-account/:token/settle", wrap(async (req, res) => {
    const got = await findAccount(req.params.token);
    if (!got) return res.status(404).json({ message: "اللينك مش صالح، كلّم المطعم" });
    if (accountThrottled(got.driverKey)) return res.status(429).json({ message: "استنى شوية وجرب تاني" });
    const amount = round2(req.body && req.body.amount);
    const held = round2(got.row.snapshot && got.row.snapshot.held);
    if (!(amount > 0)) return res.status(400).json({ message: "اكتب المبلغ اللي هتسلّمه" });
    if (amount > held + 0.01) return res.status(400).json({ message: "المبلغ أكبر من الكاش اللي معاك (" + held.toFixed(2) + ")" });
    const ev = { id: crypto.randomBytes(9).toString("hex"), type: "settle_request", orderId: "", driverId: "", driverName: got.row.driverName, driverKey: got.driverKey, outside: true, amount, at: new Date().toISOString() };
    await db.addEvent(got.rid, ev);
    res.json({ status: "success", data: { requested: amount, note: "الكاشير هيراجع الطلب ويأكده." } });
  }));

  // ================= driver app =================

  app.post("/api/v1/driver-app/login", wrap(async (req, res) => {
    const slug = clean(req.body && req.body.slug, 80).toLowerCase();
    const driverId = clean(req.body && req.body.driverId, 40);
    const pin = String((req.body && req.body.pin) || "").trim();
    if (!slug || !driverId || !pin) return res.status(400).json({ message: "اكتب كود المكان واختار اسمك واكتب الكود" });
    const restaurant = await resolveRestaurant(slug);
    if (!restaurant) return res.status(401).json({ message: "كود المكان غلط" });
    if (!driverLinksOn(restaurant)) return res.status(403).json({ message: "لينكات المندوبين لسه متقفلتش للمكان ده" });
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
    // A driver cannot pair into a venue whose driver links are still off; he would just see an empty app.
    if (!driverLinksOn(restaurant)) return res.status(403).json({ message: "لينكات المندوبين لسه متقفلتش للمكان ده" });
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
    const feeRaw = req.body && req.body.feeInCash;
    const feeInCash = feeRaw === true || feeRaw === 1 ? 1 : (feeRaw === false || feeRaw === 0 ? 0 : null);
    const orders = await db.listOrders(s.rid, s.driverId, { includeDone: false });
    const order = orders.find((o) => String(o.id) === id);
    if (!order) return res.status(404).json({ message: "الأوردر مش موجود أو مش عليك" });
    if (feeInCash === null && (method === "instapay" || method === "wallet") && round2(order.deliveryFee) > 0) {
      return res.status(400).json({ message: "حدد رسوم التوصيل كانت جوه التحويل ولا كاش" });
    }
    const at = new Date().toISOString();
    // The cloud records the action; the cashier books the money on the PC.
    await db.setOrderState(s.rid, id, "delivered", { deliveredAt: at, collectedMethod: method, collectedByName: s.driver.name });
    await db.addEvent(s.rid, { id: crypto.randomBytes(9).toString("hex"), type: "delivered", orderId: id, driverId: s.driverId, driverName: s.driver.name, method, feeInCash, at });
    res.json({ status: "success", data: { deliveredAt: at, method } });
  }));

  return { ensureSchema };
}

module.exports = { createDriverOrders, pinHash, METHODS };
