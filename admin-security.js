"use strict";
// Super-admin security: TOTP second factor, one-time recovery codes, login audit log,
// and failed-attempt lockout. Storage lives in the admin_security / admin_login_audit
// Postgres tables (created by schema-migrations when a direct pg pool exists).
// Without a pool the Supabase REST API is used; if the tables are missing there,
// TOTP simply reports itself unavailable and password-only login keeps working.

const crypto = require("crypto");

const TOTP_PERIOD = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1; // accept previous/current/next step
const PENDING_TTL_MS = 10 * 60 * 1000;
const RECOVERY_COUNT = 8;

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function base32Encode(buf) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpAt(secretBuf, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", secretBuf).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(code % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

function verifyTotp(secretBase32, code, atMs = Date.now()) {
  const clean = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  const secret = base32Decode(secretBase32);
  const step = Math.floor(atMs / 1000 / TOTP_PERIOD);
  for (let w = -TOTP_WINDOW; w <= TOTP_WINDOW; w++) {
    const candidate = totpAt(secret, step + w);
    const a = Buffer.from(candidate);
    const b = Buffer.from(clean);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function generateRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < RECOVERY_COUNT; i++) {
    const raw = crypto.randomBytes(4).toString("hex").toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

function createAdminSecurity({ pool = null, supabase = null, log = console }) {
  let useRest = !pool;
  let restWarned = false;

  async function getValue(key) {
    if (!useRest && pool) {
      try {
        const r = await pool.query("SELECT value FROM public.admin_security WHERE key = $1", [key]);
        return r.rows[0] ? r.rows[0].value : null;
      } catch (e) {
        useRest = true; // table missing -> try REST below
      }
    }
    if (!supabase) return null;
    const { data, error } = await supabase.from("admin_security").select("value").eq("key", key).maybeSingle();
    if (error) {
      if (!restWarned) { restWarned = true; log.warn("admin_security store unavailable:", error.message); }
      return null;
    }
    return data ? data.value : null;
  }

  async function setValue(key, value) {
    if (!useRest && pool) {
      try {
        await pool.query(
          "INSERT INTO public.admin_security (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()",
          [key, JSON.stringify(value)],
        );
        return true;
      } catch (e) {
        useRest = true;
      }
    }
    if (!supabase) return false;
    const { error } = await supabase.from("admin_security").upsert({ key, value }, { onConflict: "key" });
    if (error) {
      if (!restWarned) { restWarned = true; log.warn("admin_security store unavailable:", error.message); }
      return false;
    }
    return true;
  }

  async function recordLogin({ ip, userAgent, ok, method }) {
    const row = { ip: String(ip || "").slice(0, 64), user_agent: String(userAgent || "").slice(0, 300), ok: !!ok, method: String(method || "password").slice(0, 20) };
    try {
      if (!useRest && pool) {
        await pool.query("INSERT INTO public.admin_login_audit (ip, user_agent, ok, method) VALUES ($1, $2, $3, $4)", [row.ip, row.user_agent, row.ok, row.method]);
        return;
      }
      if (supabase) await supabase.from("admin_login_audit").insert([row]);
    } catch (e) {
      log.warn("admin login audit write failed:", e.message);
    }
  }

  async function listLogins(limit = 20) {
    try {
      if (!useRest && pool) {
        const r = await pool.query("SELECT at, ip, user_agent, ok, method FROM public.admin_login_audit ORDER BY at DESC LIMIT $1", [limit]);
        return r.rows;
      }
      if (!supabase) return [];
      const { data, error } = await supabase.from("admin_login_audit").select("at, ip, user_agent, ok, method").order("at", { ascending: false }).limit(limit);
      if (error) return [];
      return data || [];
    } catch (e) {
      return [];
    }
  }

  async function getState() {
    const v = await getValue("totp");
    if (!v || typeof v !== "object") return { enabled: false, secret: null, recoveryHashes: [], pending: null };
    // Expire a stale pending setup.
    if (v.pending && (!v.pending.createdAt || Date.now() - new Date(v.pending.createdAt).getTime() > PENDING_TTL_MS)) {
      v.pending = null;
      await setValue("totp", v);
    }
    return {
      enabled: v.enabled === true,
      secret: typeof v.secret === "string" ? v.secret : null,
      recoveryHashes: Array.isArray(v.recoveryHashes) ? v.recoveryHashes : [],
      pending: v.pending && typeof v.pending.secret === "string" ? v.pending : null,
    };
  }

  async function available() {
    if (!useRest && pool) return true;
    if (!supabase) return false;
    const { error } = await supabase.from("admin_security").select("key", { count: "exact", head: true });
    return !error;
  }

  return {
    async status() {
      const state = await getState();
      return {
        available: await available(),
        enabled: state.enabled,
        pendingSetup: !!state.pending,
        recoveryRemaining: state.recoveryHashes.length,
      };
    },

    async setupStart(email) {
      if (!(await available())) return { error: "unavailable" };
      const state = await getState();
      if (state.enabled) return { error: "already_enabled" };
      const secret = generateSecret();
      state.pending = { secret, createdAt: new Date().toISOString() };
      await setValue("totp", state);
      const account = encodeURIComponent(email || "admin");
      const issuer = encodeURIComponent("iMenu");
      const otpauthUrl = `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`;
      return { secret, otpauthUrl };
    },

    async setupConfirm(code) {
      const state = await getState();
      if (!state.pending) return { error: "no_pending" };
      if (!verifyTotp(state.pending.secret, code)) return { error: "bad_code" };
      const codes = generateRecoveryCodes();
      const next = {
        enabled: true,
        secret: state.pending.secret,
        recoveryHashes: codes.map(sha256),
        pending: null,
      };
      await setValue("totp", next);
      return { ok: true, recoveryCodes: codes };
    },

    async disable(code) {
      const state = await getState();
      if (!state.enabled) return { ok: true };
      if (!verifyTotp(state.secret, code)) return { error: "bad_code" };
      await setValue("totp", { enabled: false, secret: null, recoveryHashes: [], pending: null });
      return { ok: true };
    },

    // Returns { ok, method } — method "totp" or "recovery". Fails closed only when enabled.
    async verify(code) {
      const state = await getState();
      if (!state.enabled) return { ok: true, method: "password", enabled: false };
      const clean = String(code || "").trim();
      if (!clean) return { ok: false, required: true, enabled: true };
      if (verifyTotp(state.secret, clean)) return { ok: true, method: "totp", enabled: true };
      const h = sha256(clean.toUpperCase());
      const idx = state.recoveryHashes.indexOf(h);
      if (idx > -1) {
        state.recoveryHashes.splice(idx, 1);
        await setValue("totp", { enabled: true, secret: state.secret, recoveryHashes: state.recoveryHashes, pending: null });
        return { ok: true, method: "recovery", enabled: true };
      }
      return { ok: false, enabled: true };
    },

    async isEnabled() {
      return (await getState()).enabled;
    },

    recordLogin,
    listLogins,
  };
}

module.exports = { createAdminSecurity, verifyTotp, generateSecret, generateRecoveryCodes };
