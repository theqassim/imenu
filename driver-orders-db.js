"use strict";
// Driver app storage (cloud side). One table, four record kinds, so the same code works
// on a direct Postgres connection and on the Supabase REST API without extra DDL:
//
//   public.driver_cloud
//     id            text primary key      -- 'roster:<driverId>' | 'order:<cloudOrderId>' | 'ev:<id>' | 'set:<id>'
//     restaurant_id text not null         -- the venue this row belongs to (every read filters on it)
//     kind          text not null         -- roster | order | event | settlement
//     ref           text                  -- driver id / order id the row is about
//     state         text                  -- for orders: active | delivered | cancelled
//     payload       jsonb not null        -- what the driver app / cashier sees
//     consumed_at   timestamptz           -- events only: pulled by the cashier
//     created_at    timestamptz not null default now()
//     updated_at    timestamptz not null default now()
//
// Interface: ensure(), setRoster, getRoster, getDriver, upsertOrders, listOrders,
//            setOrderState, addEvent, listEvents, ackEvents, setSettlements, listSettlements,
//            purgeOlderThan.

const TABLE = "driver_cloud";
const pk = (rid, id) => Buffer.from(String(rid)).toString("base64url") + "." + String(id);

function memoryBackend() {
  const rows = new Map();
  const all = () => Array.from(rows.values());
  return {
    kind: "memory",
    async ensure() {},
    async setRoster(rid, drivers) {
      for (const r of all()) if (r.restaurant_id === String(rid) && r.kind === "roster") rows.delete(r.id);
      for (const d of drivers || []) {
        const id = pk(rid, "roster:" + String(d.id));
        rows.set(id, { id, restaurant_id: String(rid), kind: "roster", ref: String(d.id), state: d.active === false ? "inactive" : "active", payload: d, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), consumed_at: null });
      }
    },
    async getRoster(rid) {
      return all().filter((r) => r.restaurant_id === String(rid) && r.kind === "roster" && r.state === "active").map((r) => r.payload);
    },
    async getDriver(rid, driverId) {
      const row = rows.get(pk(rid, "roster:" + String(driverId)));
      return row && row.restaurant_id === String(rid) && row.state === "active" ? row.payload : null;
    },
    async upsertOrders(rid, orders) {
      for (const o of orders || []) {
        const id = pk(rid, "order:" + String(o.id));
        const prev = rows.get(id);
        rows.set(id, {
          id, restaurant_id: String(rid), kind: "order", ref: String(o.id),
          state: o.state || (prev && prev.state) || "active",
          payload: { ...(prev ? prev.payload : {}), ...o },
          created_at: (prev && prev.created_at) || new Date().toISOString(),
          updated_at: new Date().toISOString(), consumed_at: null,
        });
      }
    },
    async listOrders(rid, driverId, opts) {
      const want = opts && opts.includeDone ? ["active", "delivered"] : ["active"];
      return all()
        .filter((r) => r.restaurant_id === String(rid) && r.kind === "order" && (!driverId || String(r.payload.driverId) === String(driverId)) && want.indexOf(r.state) > -1)
        .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
        .map((r) => ({ ...r.payload, state: r.state }));
    },
    async setOrderState(rid, orderId, state, patch) {
      const id = pk(rid, "order:" + String(orderId));
      const row = rows.get(id);
      if (!row || row.restaurant_id !== String(rid)) return null;
      row.state = state;
      row.payload = { ...row.payload, ...(patch || {}) };
      row.updated_at = new Date().toISOString();
      return row.payload;
    },
    async addEvent(rid, ev) {
      const id = pk(rid, "ev:" + String(ev.id));
      rows.set(id, { id, restaurant_id: String(rid), kind: "event", ref: String(ev.orderId || ""), state: ev.type, payload: ev, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), consumed_at: null });
      return ev;
    },
    async recordEventOnce(rid, ev) {
      const prior = rows.get(pk(rid, "ev:" + ev.id));
      if (prior) return prior.payload;
      await this.addEvent(rid, ev);
      return ev;
    },
    async listEvents(rid, sinceIso, limit) {
      return all()
        .filter((r) => r.restaurant_id === String(rid) && r.kind === "event" && !r.consumed_at && (!sinceIso || r.created_at > sinceIso))
        .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
        .slice(0, limit || 100)
        .map((r) => ({ ...r.payload, createdAt: r.created_at }));
    },
    async ackEvents(rid, ids) {
      for (const id of ids || []) {
        const row = rows.get(pk(rid, "ev:" + String(id)));
        if (row && row.restaurant_id === String(rid)) row.consumed_at = new Date().toISOString();
      }
    },
    async setSettlements(rid, list) {
      for (const r of all()) if (r.restaurant_id === String(rid) && r.kind === "settlement") rows.delete(r.id);
      for (const s of list || []) {
        const id = pk(rid, "set:" + String(s.id));
        rows.set(id, { id, restaurant_id: String(rid), kind: "settlement", ref: String(s.driverId || ""), state: "done", payload: s, created_at: s.createdAt || new Date().toISOString(), updated_at: new Date().toISOString(), consumed_at: null });
      }
    },
    async listSettlements(rid, driverId) {
      return all()
        .filter((r) => r.restaurant_id === String(rid) && r.kind === "settlement" && String(r.ref) === String(driverId))
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, 30)
        .map((r) => r.payload);
    },
    async purgeOlderThan(rid, iso) {
      for (const r of all()) if (r.restaurant_id === String(rid) && (r.kind === "order" || r.kind === "link") && r.updated_at < iso) rows.delete(r.id);
    },
    async putRow(rid, row) {
      const prev = rows.get(pk(rid, row.id));
      rows.set(pk(rid, row.id), {
        id: pk(rid, row.id), restaurant_id: String(rid), kind: row.kind, ref: row.ref == null ? null : String(row.ref),
        state: row.state || "active", payload: row.payload,
        created_at: (prev && prev.created_at) || new Date().toISOString(),
        updated_at: new Date().toISOString(), consumed_at: null,
      });
    },
    async getRow(rid, id) {
      const row = rows.get(pk(rid, id));
      return row && row.restaurant_id === String(rid) ? { ...row.payload, state: row.state, createdAt: row.created_at } : null;
    },
    async patchRow(rid, id, state, patch) {
      const row = rows.get(pk(rid, id));
      if (!row || row.restaurant_id !== String(rid)) return null;
      if (state) row.state = state;
      row.payload = { ...row.payload, ...(patch || {}) };
      row.updated_at = new Date().toISOString();
      return { ...row.payload, state: row.state };
    },
  };
}

function pgBackend(pool) {
  return {
    kind: "pg",
    async ensure() {
      await pool.query(`CREATE TABLE IF NOT EXISTS public.${TABLE} (
        id text PRIMARY KEY,
        restaurant_id text NOT NULL,
        kind text NOT NULL,
        ref text,
        state text,
        payload jsonb NOT NULL,
        consumed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS ${TABLE}_rid_kind_idx ON public.${TABLE} (restaurant_id, kind, created_at)`);
      // Private: never reachable through the public PostgREST API.
      await pool.query(`ALTER TABLE public.${TABLE} ENABLE ROW LEVEL SECURITY`);
    },
    async setRoster(rid, drivers) {
      await pool.query(`DELETE FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'roster'`, [String(rid)]);
      for (const d of drivers || []) {
        await pool.query(
          `INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,'roster',$3,$4,$5)`,
          [pk(rid, "roster:" + String(d.id)), String(rid), String(d.id), d.active === false ? "inactive" : "active", JSON.stringify(d)],
        );
      }
    },
    async getRoster(rid) {
      const { rows } = await pool.query(`SELECT payload FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'roster' AND state = 'active'`, [String(rid)]);
      return rows.map((r) => r.payload);
    },
    async getDriver(rid, driverId) {
      const { rows } = await pool.query(`SELECT payload FROM public.${TABLE} WHERE id = $1 AND restaurant_id = $2 AND kind = 'roster' AND state = 'active'`, [pk(rid, "roster:" + String(driverId)), String(rid)]);
      return rows[0] ? rows[0].payload : null;
    },
    async upsertOrders(rid, orders) {
      for (const o of orders || []) {
        await pool.query(
          `INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,'order',$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state,
             payload = public.${TABLE}.payload || EXCLUDED.payload, updated_at = now()`,
          [pk(rid, "order:" + String(o.id)), String(rid), String(o.id), o.state || "active", JSON.stringify(o)],
        );
      }
    },
    async listOrders(rid, driverId, opts) {
      const want = opts && opts.includeDone ? ["active", "delivered"] : ["active"];
      const params = [String(rid), want];
      let sql = `SELECT payload, state FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'order' AND state = ANY($2)`;
      if (driverId) { params.push(String(driverId)); sql += ` AND payload->>'driverId' = $3`; }
      sql += " ORDER BY created_at ASC LIMIT 200";
      const { rows } = await pool.query(sql, params);
      return rows.map((r) => ({ ...r.payload, state: r.state }));
    },
    async setOrderState(rid, orderId, state, patch) {
      const { rows } = await pool.query(
        `UPDATE public.${TABLE} SET state = $3, payload = payload || $4::jsonb, updated_at = now()
         WHERE id = $1 AND restaurant_id = $2 RETURNING payload`,
        [pk(rid, "order:" + String(orderId)), String(rid), state, JSON.stringify(patch || {})],
      );
      return rows[0] ? rows[0].payload : null;
    },
    async addEvent(rid, ev) {
      await pool.query(`INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,'event',$3,$4,$5)`,
        [pk(rid, "ev:" + String(ev.id)), String(rid), String(ev.orderId || ""), ev.type, JSON.stringify(ev)]);
      return ev;
    },
    async recordEventOnce(rid, ev) {
      await pool.query(`INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,'event',$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [pk(rid, "ev:" + ev.id), String(rid), String(ev.orderId), ev.type, JSON.stringify(ev)]);
      return this.getRow(rid, "ev:" + ev.id);
    },
    async listEvents(rid, sinceIso, limit) {
      const params = [String(rid)];
      let sql = `SELECT payload, created_at FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'event' AND consumed_at IS NULL`;
      if (sinceIso) { params.push(sinceIso); sql += ` AND created_at > $${params.length}`; }
      params.push(Math.max(1, Math.min(Number(limit) || 100, 200)));
      sql += ` ORDER BY created_at ASC LIMIT $${params.length}`;
      const { rows } = await pool.query(sql, params);
      return rows.map((r) => ({ ...r.payload, createdAt: r.created_at }));
    },
    async ackEvents(rid, ids) {
      if (!ids || !ids.length) return;
      await pool.query(`UPDATE public.${TABLE} SET consumed_at = now() WHERE restaurant_id = $1 AND kind = 'event' AND id = ANY($2)`,
        [String(rid), ids.map((i) => pk(rid, "ev:" + String(i)))]);
    },
    async setSettlements(rid, list) {
      await pool.query(`DELETE FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'settlement'`, [String(rid)]);
      for (const s of list || []) {
        await pool.query(`INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,'settlement',$3,'done',$4)`,
          [pk(rid, "set:" + String(s.id)), String(rid), String(s.driverId || ""), JSON.stringify(s)]);
      }
    },
    async listSettlements(rid, driverId) {
      const { rows } = await pool.query(
        `SELECT payload FROM public.${TABLE} WHERE restaurant_id = $1 AND kind = 'settlement' AND ref = $2 ORDER BY created_at DESC LIMIT 30`,
        [String(rid), String(driverId)],
      );
      return rows.map((r) => r.payload);
    },
    async purgeOlderThan(rid, iso) {
      await pool.query(`DELETE FROM public.${TABLE} WHERE restaurant_id = $1 AND kind IN ('order','link') AND updated_at < $2`, [String(rid), iso]);
    },
    async putRow(rid, row) {
      await pool.query(
        `INSERT INTO public.${TABLE} (id, restaurant_id, kind, ref, state, payload) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, payload = EXCLUDED.payload, ref = EXCLUDED.ref, updated_at = now()`,
        [pk(rid, row.id), String(rid), String(row.kind), row.ref == null ? null : String(row.ref), row.state || "active", JSON.stringify(row.payload)],
      );
    },
    async getRow(rid, id) {
      const { rows } = await pool.query(`SELECT payload, state, created_at FROM public.${TABLE} WHERE id = $1 AND restaurant_id = $2`, [pk(rid, id), String(rid)]);
      return rows[0] ? { ...rows[0].payload, state: rows[0].state, createdAt: rows[0].created_at } : null;
    },
    async patchRow(rid, id, state, patch) {
      const { rows } = await pool.query(
        `UPDATE public.${TABLE} SET state = COALESCE($3, state), payload = payload || $4::jsonb, updated_at = now()
         WHERE id = $1 AND restaurant_id = $2 RETURNING payload, state`,
        [pk(rid, id), String(rid), state || null, JSON.stringify(patch || {})],
      );
      return rows[0] ? { ...rows[0].payload, state: rows[0].state } : null;
    },
  };
}

function restBackend(supabase) {
  const fail = (error) => {
    const e = new Error(error.message || "supabase request failed");
    e.code = error.code || (error.status ? "HTTP_" + error.status : "");
    throw e;
  };
  const run = async (q) => {
    const { data, error } = await q;
    if (error) fail(error);
    return data;
  };
  const now = () => new Date().toISOString();
  return {
    kind: "rest",
    async ensure() {
      // The table comes from sql/driver-orders.sql; this only checks it is reachable.
      await run(supabase.from(TABLE).select("id").limit(1));
    },
    async setRoster(rid, drivers) {
      await run(supabase.from(TABLE).delete().eq("restaurant_id", String(rid)).eq("kind", "roster"));
      const rows = (drivers || []).map((d) => ({
        id: pk(rid, "roster:" + String(d.id)), restaurant_id: String(rid), kind: "roster", ref: String(d.id),
        state: d.active === false ? "inactive" : "active", payload: d, updated_at: now(),
      }));
      if (rows.length) await run(supabase.from(TABLE).upsert(rows, { onConflict: "id" }));
    },
    async getRoster(rid) {
      const data = await run(supabase.from(TABLE).select("payload").eq("restaurant_id", String(rid)).eq("kind", "roster").eq("state", "active"));
      return (data || []).map((r) => r.payload);
    },
    async getDriver(rid, driverId) {
      const data = await run(supabase.from(TABLE).select("payload").eq("id", pk(rid, "roster:" + String(driverId))).eq("restaurant_id", String(rid)).eq("state", "active").limit(1));
      return data && data[0] ? data[0].payload : null;
    },
    async upsertOrders(rid, orders) {
      const rows = (orders || []).map((o) => ({
        id: pk(rid, "order:" + String(o.id)), restaurant_id: String(rid), kind: "order", ref: String(o.id),
        state: o.state || "active", payload: o, updated_at: now(),
      }));
      if (rows.length) await run(supabase.from(TABLE).upsert(rows, { onConflict: "id" }));
    },
    async listOrders(rid, driverId, opts) {
      const want = opts && opts.includeDone ? ["active", "delivered"] : ["active"];
      let q = supabase.from(TABLE).select("payload, state").eq("restaurant_id", String(rid)).eq("kind", "order").in("state", want);
      if (driverId) q = q.eq("payload->>driverId", String(driverId));
      const data = await run(q.order("created_at", { ascending: true }).limit(200));
      return (data || []).map((r) => ({ ...r.payload, state: r.state }));
    },
    async setOrderState(rid, orderId, state, patch) {
      const data = await run(
        supabase.from(TABLE).select("payload").eq("id", pk(rid, "order:" + String(orderId))).eq("restaurant_id", String(rid)).limit(1),
      );
      const current = data && data[0] ? data[0].payload : null;
      if (!current) return null;
      const merged = { ...current, ...(patch || {}) };
      await run(supabase.from(TABLE).update({ state, payload: merged, updated_at: now() }).eq("id", pk(rid, "order:" + String(orderId))).eq("restaurant_id", String(rid)));
      return merged;
    },
    async addEvent(rid, ev) {
      await run(supabase.from(TABLE).insert({
        id: pk(rid, "ev:" + String(ev.id)), restaurant_id: String(rid), kind: "event", ref: String(ev.orderId || ""),
        state: ev.type, payload: ev, updated_at: now(),
      }));
      return ev;
    },
    async recordEventOnce(rid, ev) {
      await run(supabase.from(TABLE).upsert({ id: pk(rid, "ev:" + ev.id), restaurant_id: String(rid), kind: "event", ref: String(ev.orderId), state: ev.type, payload: ev },
        { onConflict: "id", ignoreDuplicates: true }));
      return this.getRow(rid, "ev:" + ev.id);
    },
    async listEvents(rid, sinceIso, limit) {
      let q = supabase.from(TABLE).select("payload, created_at").eq("restaurant_id", String(rid)).eq("kind", "event").is("consumed_at", null);
      if (sinceIso) q = q.gt("created_at", sinceIso);
      const data = await run(q.order("created_at", { ascending: true }).limit(Math.max(1, Math.min(Number(limit) || 100, 200))));
      return (data || []).map((r) => ({ ...r.payload, createdAt: r.created_at }));
    },
    async ackEvents(rid, ids) {
      if (!ids || !ids.length) return;
      await run(supabase.from(TABLE).update({ consumed_at: now() }).eq("restaurant_id", String(rid)).eq("kind", "event").in("id", ids.map((i) => pk(rid, "ev:" + String(i)))));
    },
    async setSettlements(rid, list) {
      await run(supabase.from(TABLE).delete().eq("restaurant_id", String(rid)).eq("kind", "settlement"));
      const rows = (list || []).map((s) => ({
        id: pk(rid, "set:" + String(s.id)), restaurant_id: String(rid), kind: "settlement", ref: String(s.driverId || ""),
        state: "done", payload: s, updated_at: now(),
      }));
      if (rows.length) await run(supabase.from(TABLE).upsert(rows, { onConflict: "id" }));
    },
    async listSettlements(rid, driverId) {
      const data = await run(
        supabase.from(TABLE).select("payload").eq("restaurant_id", String(rid)).eq("kind", "settlement").eq("ref", String(driverId)).order("created_at", { ascending: false }).limit(30),
      );
      return (data || []).map((r) => r.payload);
    },
    async purgeOlderThan(rid, iso) {
      await run(supabase.from(TABLE).delete().eq("restaurant_id", String(rid)).in("kind", ["order", "link"]).lt("updated_at", iso));
    },
    async putRow(rid, row) {
      await run(supabase.from(TABLE).upsert({
        id: pk(rid, row.id), restaurant_id: String(rid), kind: String(row.kind),
        ref: row.ref == null ? null : String(row.ref), state: row.state || "active",
        payload: row.payload, updated_at: now(),
      }, { onConflict: "id" }));
    },
    async getRow(rid, id) {
      const data = await run(supabase.from(TABLE).select("payload, state, created_at").eq("id", pk(rid, id)).eq("restaurant_id", String(rid)).limit(1));
      const r = data && data[0];
      return r ? { ...r.payload, state: r.state, createdAt: r.created_at } : null;
    },
    async patchRow(rid, id, state, patch) {
      const current = await this.getRow(rid, id);
      if (!current) return null;
      const merged = { ...current, ...(patch || {}) };
      delete merged.state;
      delete merged.createdAt;
      const next = state || current.state;
      await run(supabase.from(TABLE).update({ state: next, payload: merged, updated_at: now() }).eq("id", pk(rid, id)).eq("restaurant_id", String(rid)));
      return { ...merged, state: next };
    },
  };
}

module.exports = { pgBackend, restBackend, memoryBackend, TABLE };
