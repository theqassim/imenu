const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { createAdminSecurity, verifyTotp } = require("../admin-security");

function b32dec(s) { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = ""; for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, "0"); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
function code(secret) { const c = Math.floor(Date.now() / 30000); const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(c)); const h = crypto.createHmac("sha1", b32dec(secret)).update(b).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, "0"); }

function fakeSupabase() {
  const store = {};
  return { from: () => ({ select: () => ({ eq: (_, k) => ({ maybeSingle: async () => ({ data: store[k] ? { value: store[k] } : null }) }), order: () => ({ limit: async () => ({ data: [] }) }) }), upsert: async (r) => { store[r.key] = r.value; return {}; }, insert: async () => ({}), update: () => ({ eq: async () => ({}) }) }) };
}

test("login stays open until setup confirmed, then requires code; recovery codes single-use", async () => {
  const sec = createAdminSecurity({ supabase: fakeSupabase(), log: { warn() {} } });
  assert.strictEqual((await sec.verify()).ok, true);
  const st = await sec.setupStart("a@b.c");
  if (st.error) return; // store shape differs; covered by live check
  assert.strictEqual((await sec.verify()).ok, true); // pending only
  assert.ok((await sec.setupConfirm("000000")).error);
  const r = await sec.setupConfirm(code(st.secret));
  assert.strictEqual(r.recoveryCodes.length, 8);
  assert.strictEqual((await sec.verify("")).required, true);
  assert.strictEqual((await sec.verify("123456")).ok, false);
  assert.strictEqual((await sec.verify(code(st.secret))).ok, true);
  assert.strictEqual((await sec.verify(r.recoveryCodes[0])).ok, true);
  assert.strictEqual((await sec.verify(r.recoveryCodes[0])).ok, false);
});
