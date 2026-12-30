"use strict";
// Suggest automation for the online menu (and the same tags for the POS).
//
// Every product carries its own tags (products.tags = { type, role }), so the website and the
// offline cashier read one copy of the data instead of keeping two lists that drift apart.
// The rule itself lives in public/assets/js/suggest-rule.js and is shared by the browser and
// this server module.
//
// Switches live in restaurants.customUI.suggestions = { online: bool, cashier: bool },
// both off by default, and only the platform (super admin) turns them on.
const SUGGEST = require("./public/assets/js/suggest-rule");
const { checkRestaurantWriteAccess } = require("./restaurant-access");

const MAX_TAG_WRITES = 500;

function flagsOf(customUI) {
  const s = customUI && typeof customUI === "object" ? customUI.suggestions : null;
  return {
    online: !!(s && typeof s === "object" && s.online === true),
    cashier: !!(s && typeof s === "object" && s.cashier === true),
  };
}

function cleanName(p) {
  if (!p) return "";
  if (typeof p.name === "string") return p.name;
  return (p.name && p.name.ar) || "";
}

// What the venue actually sells, from its own recent orders. Cached per venue so a busy
// menu does not query orders on every page view; any failure just means "no data yet".
const POP_CACHE = new Map();
const POP_TTL_MS = 10 * 60 * 1000;
const POP_ORDERS = 500;

async function popularityFor(supabase, restaurantId) {
  const now = Date.now();
  const hit = POP_CACHE.get(String(restaurantId));
  if (hit && now - hit.at < POP_TTL_MS) return hit.map;
  let map = {};
  try {
    const { data, error } = await supabase
      .from("orders")
      .select("items")
      .eq("restaurant", restaurantId)
      .order("createdAt", { ascending: false })
      .limit(POP_ORDERS);
    if (error) throw error;
    (data || []).forEach((order) => {
      const items = order && Array.isArray(order.items) ? order.items : [];
      items.forEach((it) => {
        const id = it && (it.productId || it._id || it.id);
        if (typeof id !== "string" || !id) return;
        const qty = Math.max(1, Math.floor(Number(it && it.qty) || 1));
        map[id] = (map[id] || 0) + qty;
      });
    });
  } catch (e) {
    map = {};
  }
  POP_CACHE.set(String(restaurantId), { at: now, map });
  return map;
}

function createSuggestions({ app, supabase, protect, restrictTo, writeCustomUI }) {
  const one = async (q) => { const { data, error } = await q; if (error && error.code !== "PGRST116") throw error; return data || null; };

  const getRestaurant = (restaurantId) => one(supabase.from("restaurants").select("_id, slug, restaurantName, customUI").eq("_id", restaurantId).maybeSingle());
  const getRestaurantBySlug = (slug) => one(supabase.from("restaurants").select("_id, slug, restaurantName, customUI").eq("slug", slug).maybeSingle());
  const getProducts = async (restaurantId) => {
    const { data, error } = await supabase.from("products").select("*").eq("restaurant", restaurantId);
    if (error) throw error;
    return data || [];
  };

  const publicItem = (p) => ({
    _id: p._id,
    name: p.name,
    price: SUGGEST.priceOf(p),
    image: p.image || "",
    sizes: Array.isArray(p.sizes) ? p.sizes : [],
    tags: SUGGEST.normalizeTags(p.tags),
  });

  // Public: what the customer menu (or the POS) may offer next to one item.
  // GET /api/v1/suggestions/item/:slug?item=<productId>&in=<id,id>
  app.get("/api/v1/suggestions/item/:slug", async (req, res) => {
    try {
      const restaurant = await getRestaurantBySlug(String(req.params.slug || "").toLowerCase());
      if (!restaurant) return res.status(404).json({ message: "المكان غير موجود" });
      const flags = flagsOf(restaurant.customUI);
      if (!flags.online) return res.status(200).json({ status: "success", data: { enabled: false, items: [] } });

      const products = await getProducts(restaurant._id);
      const cartIds = String(req.query.in || "").split(",").map((s) => s.trim()).filter(Boolean);
      const popularity = await popularityFor(supabase, restaurant._id);
      const items = SUGGEST.suggest({ products, itemId: String(req.query.item || ""), cartIds, popularity, seed: String(req.query.v || "") }).map(publicItem);
      res.status(200).json({ status: "success", data: { enabled: true, items } });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  // Owner panel: everything the tags screen needs in one read.
  // GET /api/v1/suggestions/overview?restaurantId=...
  app.get("/api/v1/suggestions/overview", protect, restrictTo("owner", "admin"), async (req, res) => {
    try {
      const restaurantId = String(req.query.restaurantId || "").trim();
      if (!restaurantId) return res.status(400).json({ message: "المكان مطلوب" });
      const access = await checkRestaurantWriteAccess(supabase, req.user, restaurantId);
      if (!access.ok) return res.status(access.status).json({ message: access.message });

      const restaurant = await getRestaurant(restaurantId);
      if (!restaurant) return res.status(404).json({ message: "المكان غير موجود" });
      const products = await getProducts(restaurantId);

      const rows = products.map((p) => ({
        _id: p._id,
        name: p.name,
        category: p.category || "",
        price: SUGGEST.priceOf(p),
        image: p.image || "",
        isAvailable: p.isAvailable !== false,
        tags: SUGGEST.normalizeTags(p.tags),
      }));
      const tagged = rows.filter((r) => r.tags.type || r.tags.role).length;

      res.status(200).json({
        status: "success",
        data: {
          flags: flagsOf(restaurant.customUI),
          types: SUGGEST.TYPES,
          roles: SUGGEST.ROLES,
          suggestRoles: SUGGEST.SUGGEST_ROLES,
          maxSuggestions: SUGGEST.MAX_SUGGESTIONS,
          products: rows,
          counts: { total: rows.length, tagged, untagged: rows.length - tagged },
        },
      });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  // Super admin only: the per-surface switches (online menu / cashier). Default off.
  // PATCH /api/v1/suggestions/flags/:restaurantId  { online?, cashier? }
  app.patch("/api/v1/suggestions/flags/:restaurantId", protect, restrictTo("admin"), async (req, res) => {
    try {
      const restaurantId = String(req.params.restaurantId || "").trim();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const wanted = {};
      if (typeof body.online === "boolean") wanted.online = body.online;
      if (typeof body.cashier === "boolean") wanted.cashier = body.cashier;
      if (!Object.keys(wanted).length) return res.status(400).json({ message: "مفيش تغيير مطلوب" });

      const restaurant = await getRestaurant(restaurantId);
      if (!restaurant) return res.status(404).json({ message: "المكان غير موجود" });

      const result = await writeCustomUI(restaurantId, (current) => {
        const ui = Object.assign({}, current || {});
        const prev = flagsOf(ui);
        ui.suggestions = {
          online: Object.prototype.hasOwnProperty.call(wanted, "online") ? wanted.online : prev.online,
          cashier: Object.prototype.hasOwnProperty.call(wanted, "cashier") ? wanted.cashier : prev.cashier,
          updatedAt: new Date().toISOString(),
        };
        return ui;
      });
      const flags = flagsOf(result.customUI);
      if (req.io) req.io.to(restaurantId).emit("menu_updated");
      res.status(200).json({ status: "success", data: { flags } });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  // Owner panel: fill tags from the sections the menu already has (only items without tags
  // unless overwrite is asked for). Never invents a tag it cannot guess.
  // POST /api/v1/suggestions/auto-tag  { restaurantId, overwrite? }
  app.post("/api/v1/suggestions/auto-tag", protect, restrictTo("owner", "admin"), async (req, res) => {
    try {
      const restaurantId = String((req.body && req.body.restaurantId) || "").trim();
      const overwrite = !!(req.body && req.body.overwrite === true);
      if (!restaurantId) return res.status(400).json({ message: "المكان مطلوب" });
      const access = await checkRestaurantWriteAccess(supabase, req.user, restaurantId);
      if (!access.ok) return res.status(access.status).json({ message: access.message });

      const products = await getProducts(restaurantId);
      const updates = [];
      for (const p of products) {
        if (updates.length >= MAX_TAG_WRITES) break;
        const current = SUGGEST.normalizeTags(p.tags);
        if (!overwrite && (current.type || current.role)) continue;
        const guess = SUGGEST.guessTags(cleanName(p), p.category || "");
        if (!guess.type && !guess.role) continue;
        if (guess.type === current.type && guess.role === current.role) continue;
        updates.push({ productId: p._id, tags: guess });
      }

      let saved = 0;
      for (const u of updates) {
        const { error } = await supabase.from("products").update({ tags: u.tags }).eq("_id", u.productId).eq("restaurant", restaurantId);
        if (!error) saved++;
      }

      if (req.io) req.io.to(restaurantId).emit("menu_updated");
      res.status(200).json({
        status: "success",
        data: { saved, considered: products.length, skipped: products.length - updates.length },
      });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });

  // Owner panel: save the tags the owner set by hand.
  // PATCH /api/v1/suggestions/tags  { restaurantId, updates: [{ productId, tags: { type, role } }] }
  app.patch("/api/v1/suggestions/tags", protect, restrictTo("owner", "admin"), async (req, res) => {
    try {
      const restaurantId = String((req.body && req.body.restaurantId) || "").trim();
      const updates = req.body && Array.isArray(req.body.updates) ? req.body.updates : null;
      if (!restaurantId) return res.status(400).json({ message: "المكان مطلوب" });
      if (!updates || !updates.length) return res.status(400).json({ message: "مفيش وسوم مطلوب حفظها" });
      if (updates.length > MAX_TAG_WRITES) return res.status(400).json({ message: "عدد كبير أوي في مرة واحدة" });
      const access = await checkRestaurantWriteAccess(supabase, req.user, restaurantId);
      if (!access.ok) return res.status(access.status).json({ message: access.message });

      const ids = updates.map((u) => String((u && u.productId) || "")).filter(Boolean);
      if (!ids.length || new Set(ids).size !== ids.length) return res.status(400).json({ message: "بيانات غير صحيحة" });

      const { data: owned, error: ownedError } = await supabase.from("products").select("_id, restaurant").in("_id", ids);
      if (ownedError) throw ownedError;
      if (!owned || owned.length !== ids.length || owned.some((p) => String(p.restaurant) !== restaurantId))
        return res.status(403).json({ message: "غير مصرح بهذه الأصناف" });

      let saved = 0;
      for (const u of updates) {
        const tags = SUGGEST.normalizeTags(u.tags);
        const value = tags.type || tags.role ? { type: tags.type, role: tags.role } : null;
        const { error } = await supabase.from("products").update({ tags: value }).eq("_id", String(u.productId)).eq("restaurant", restaurantId);
        if (!error) saved++;
      }
      if (req.io) req.io.to(restaurantId).emit("menu_updated");
      res.status(200).json({ status: "success", data: { saved } });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  });
}

module.exports = { createSuggestions, flagsOf, popularityFor };
