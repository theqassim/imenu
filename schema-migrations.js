"use strict";
// Small additive migrations applied at startup over the direct Postgres connection, when there is one.
// Every statement is idempotent (IF NOT EXISTS) and only adds. Failures are logged, never thrown.
const STEPS = [
  {
    name: "imenu_customer_addresses.zone_name",
    sql: "ALTER TABLE public.imenu_customer_addresses ADD COLUMN IF NOT EXISTS zone_name text",
  },
  {
    name: "admin_security",
    sql: "CREATE TABLE IF NOT EXISTS public.admin_security (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()); ALTER TABLE public.admin_security ENABLE ROW LEVEL SECURITY",
  },
  {
    name: "driver_cloud",
    sql: "CREATE TABLE IF NOT EXISTS public.driver_cloud (id text PRIMARY KEY, restaurant_id text NOT NULL, kind text NOT NULL, ref text, state text, payload jsonb NOT NULL, consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()); CREATE INDEX IF NOT EXISTS driver_cloud_rid_kind_idx ON public.driver_cloud (restaurant_id, kind, created_at); ALTER TABLE public.driver_cloud ENABLE ROW LEVEL SECURITY",
  },
  {
    name: "products.tags",
    sql: "ALTER TABLE public.products ADD COLUMN IF NOT EXISTS tags jsonb",
  },
  {
    name: "admin_login_audit",
    sql: "CREATE TABLE IF NOT EXISTS public.admin_login_audit (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), ip text, user_agent text, ok boolean NOT NULL, method text NOT NULL DEFAULT 'password'); ALTER TABLE public.admin_login_audit ENABLE ROW LEVEL SECURITY",
  },
];

async function runMigrations(pool, log = console) {
  const result = { applied: [], failed: [] };
  if (!pool || typeof pool.query !== "function") return result;
  for (const step of STEPS) {
    try {
      await pool.query(step.sql);
      result.applied.push(step.name);
    } catch (e) {
      result.failed.push(step.name);
      log.error(`schema migration skipped (${step.name}): ${e.message}`);
    }
  }
  if (result.applied.length) {
    try { await pool.query("NOTIFY pgrst, 'reload schema'"); } catch (e) { /* PostgREST reload is best effort */ }
    log.log(`schema migrations ok: ${result.applied.join(", ")}`);
  }
  return result;
}

module.exports = { runMigrations, STEPS };
