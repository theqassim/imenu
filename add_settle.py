import io

# ---- cloud: settlement request endpoint ----
p = 'driver-orders.js'
s = io.open(p, encoding='utf-8').read()
anchor = '  app.get("/api/v1/driver-app/orders", wrap(async (req, res) => {'
assert s.count(anchor) == 1
add = '''  // طلب تسوية: المندوب بيطلب من التطبيق، والكاشير هو اللي بيعتمد على جهازه.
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

'''
s = s.replace(anchor, add + anchor, 1)
io.open(p, 'w', encoding='utf-8').write(s)

# ---- cashier: apply settle_request as a pending local request ----
p2 = 'driver-cloud.js'
t = io.open(p2, encoding='utf-8').read()
a2 = '''    if (ev.type === "delivered") {'''
assert t.count(a2) == 1
add2 = '''    if (ev.type === "settle_request") {
      // المندوب طلب تسوية من التطبيق: بنسجلها طلب مستني في نفس شاشة كاش الدليفري.
      const amount = round2(ev.amount);
      if (!(amount > 0)) return true;
      const pending = await get("SELECT id FROM driver_settlement_requests WHERE restaurant = ? AND driverId = ? AND status = 'pending'", [rId, localId]);
      if (pending) return true;
      const driverId = Number(ev.driverId);
      const d = await get("SELECT id, name, phone FROM delivery_drivers WHERE id = ? AND restaurant = ?", [driverId, rId]);
      if (!d) return true;
      const key = String(d.phone || "").trim() ? "p:" + String(d.phone).trim() : "n:" + String(d.name).trim();
      await run(
        "INSERT INTO driver_settlement_requests (restaurant, driverId, driverName, driverKey, amount, note, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
        [rId, d.id, d.name, key, amount, "طلب من تطبيق المندوب"],
      );
      if (io) { try { io.to(String(rId)).emit("driver-settlement-request", { driverName: d.name, amount }); } catch (e) {} }
      return true;
    }
    if (ev.type === "delivered") {'''
t = t.replace(a2, add2, 1)
io.open(p2, 'w', encoding='utf-8').write(t)
print('settle request wired on both sides')
