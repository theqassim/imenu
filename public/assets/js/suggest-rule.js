/* Suggest rule — one implementation shared by the website (browser) and the server (Node).
 *
 * Every menu item carries two tags next to the item itself:
 *   type  — the food family  (chicken, meat, grills, seafood, veg, ...)
 *   role  — what the item is (main, side, drink, dessert)
 * The rule: when a customer adds an item, suggest items whose role is side or drink,
 * never an item of the same type, never something already in the cart.
 *
 * The same file is loaded by public/menu.html (<script src="/assets/js/suggest-rule.js">)
 * and required by suggestions.js on the server, so the two surfaces can never drift.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SuggestRule = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var TYPES = [
    { id: "chicken", ar: "فراخ", en: "Chicken" },
    { id: "meat", ar: "لحوم", en: "Meat" },
    { id: "grills", ar: "مشويات", en: "Grills" },
    { id: "seafood", ar: "بحري", en: "Seafood" },
    { id: "veg", ar: "خضار", en: "Vegetables" },
    { id: "dairy", ar: "ألبان", en: "Dairy" },
    { id: "bread", ar: "مخبوزات", en: "Bakery" },
    { id: "dessert", ar: "حلويات", en: "Desserts" },
    { id: "drinks", ar: "مشروبات", en: "Drinks" },
    { id: "other", ar: "أخرى", en: "Other" }
  ];

  var ROLES = [
    { id: "main", ar: "رئيسي", en: "Main" },
    { id: "side", ar: "جانبي", en: "Side" },
    { id: "drink", ar: "مشروب", en: "Drink" },
    { id: "dessert", ar: "حلو", en: "Dessert" }
  ];

  // What the rule is allowed to offer, in order of preference.
  var SUGGEST_ROLES = ["side", "drink"];
  var MAX_SUGGESTIONS = 3;

  var typeIds = TYPES.map(function (t) { return t.id; });
  var roleIds = ROLES.map(function (r) { return r.id; });

  function labelOf(list, id, lang) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return lang === "en" ? list[i].en : list[i].ar;
    return "";
  }
  function typeLabel(id, lang) { return labelOf(TYPES, id, lang); }
  function roleLabel(id, lang) { return labelOf(ROLES, id, lang); }

  // Normalise whatever sits on the item: a tags object, a JSON string, or junk.
  function normalizeTags(tags) {
    var raw = tags;
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); } catch (e) { raw = null; }
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { type: null, role: null };
    var type = typeof raw.type === "string" && typeIds.indexOf(raw.type) > -1 ? raw.type : null;
    var role = typeof raw.role === "string" && roleIds.indexOf(raw.role) > -1 ? raw.role : null;
    return { type: type, role: role };
  }

  function isTagged(product) {
    if (!product) return false;
    var t = normalizeTags(product.tags);
    return !!(t.type || t.role);
  }

  // Arabic keyword matching: strip diacritics/tatweel, unify alef/ya/ta-marbuta.
  function normAr(s) {
    return String(s == null ? "" : s)
      .replace(/[\u0640\u064B-\u0652]/g, "")
      .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627")
      .replace(/\u0649/g, "\u064A")
      .replace(/\u0629/g, "\u0647")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  // Heuristics used once, to pre-fill tags from the section an item already sits in.
  // They only propose; the owner confirms or changes every tag from the menu panel.
  var TYPE_HINTS = [
    { type: "seafood", words: ["بحري", "سمك", "جمبري", "سي فود", "seafood", "fish", "shrimp", "calamari", "سلمون", "تونة"] },
    { type: "chicken", words: ["فراخ", "دجاج", "شيش طاووق", "بروستد", "بروستيد", "chicken", "broasted", "تشيكن", "بانيه", "بانية", "كوردن بلو"] },
    { type: "grills", words: ["مشويات", "مشوي", "شواية", "كباب", "كفتة", "ريش", "grill", "kebab", "kofta"] },
    { type: "meat", words: ["لحوم", "لحم", "بفتيك", "استيك", "سجق", "برجر", "meat", "beef", "steak", "burger"] },
    { type: "drinks", words: ["مشروبات", "مشروب", "عصير", "عصائر", "عصاير", "قهوة", "قهوه", "كافيه", "شاي", "مياه", "كولا", "بيبسي", "سموزي", "كوكتيل", "فرابيه", "ميلك شيك", "لاتيه", "موهيتو", "صودا", "drink", "juice", "coffee", "tea", "soda", "smoothie", "shake"] },
    { type: "dessert", words: ["حلويات", "ديزرت", "كيك", "تشيز", "براونيز", "وافل", "بان كيك", "كريب", "ايس كريم", "بسبوسة", "ام علي", "dessert", "cake", "ice cream", "waffle"] },
    { type: "bread", words: ["مخبوزات", "عيش", "خبز", "توست", "مناقيش", "bread", "bakery", "toast"] },
    { type: "dairy", words: ["البان", "جبن", "جبنة", "لبن", "زبادي", "cheese", "dairy", "yogurt"] },
    { type: "veg", words: ["سلطة", "سلطات", "سلطه", "خضار", "مقبلات", "مقبل", "سالاد", "salad", "veg"] }
  ];

  var ROLE_HINTS = [
    { role: "drink", words: ["مشروبات", "مشروب", "عصير", "عصائر", "عصاير", "قهوة", "قهوه", "كافيه", "شاي", "مياه", "كولا", "بيبسي", "سموزي", "كوكتيل", "فرابيه", "ميلك شيك", "لاتيه", "موهيتو", "صودا", "درينك", "drink", "juice", "coffee", "tea", "soda", "smoothie", "shake", "milkshake"] },
    { role: "dessert", words: ["حلويات", "ديزرت", "كيك", "تشيز", "براونيز", "وافل", "بان كيك", "كريب", "ايس كريم", "بسبوسة", "ام علي", "dessert", "cake", "ice cream", "waffle"] },
    { role: "side", words: ["مقبلات", "مقبل", "سلطة", "سلطات", "سلطه", "جانبي", "اضافات", "إضافات", "صوص", "بطاطس", "تومية", "طحينة", "ارز", "أرز", "مخلل", "شوربه", "شوربة", "سوب", "side", "starter", "extra", "sauce", "fries", "rice", "soup"] },
    { role: "main", words: ["وجبات", "وجبة", "سندويتش", "ساندويتش", "سندوتش", "ساندوتش", "طبق رئيسي", "رئيسي", "رئيسيه", "برجر", "بيتزا", "شاورما", "فتة", "فتات", "باستا", "فطار", "مناقيش", "main", "meal", "sandwich", "pizza", "shawarma", "pasta", "breakfast"] }
  ];

  // Token matching, so a short word inside a longer one cannot invent a tag:
  // "فريش" must never match "ريش" (grills), while "سلطات" still matches "سلطة".
  function hasWord(text, word) {
    var w = normAr(word);
    if (!w) return false;
    if (w.indexOf(" ") > -1) return text.indexOf(w) > -1;
    var tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (w.length < 4) return tokens.indexOf(w) > -1;
    return tokens.some(function (t) { return t.indexOf(w) > -1; });
  }

  function matchHint(hints, text, key) {
    for (var i = 0; i < hints.length; i++) {
      for (var j = 0; j < hints[i].words.length; j++) {
        if (hasWord(text, hints[i].words[j])) return hints[i][key];
      }
    }
    return null;
  }

  // A first guess for an item: the section name first (it is the strongest signal),
  // then the item's own name.
  function guessTags(name, category) {
    var cat = normAr(category);
    var item = normAr(name);
    var type = matchHint(TYPE_HINTS, cat, "type") || matchHint(TYPE_HINTS, item, "type");
    var role = matchHint(ROLE_HINTS, cat, "role") || matchHint(ROLE_HINTS, item, "role");
    // A drink section is a drink whatever its food type; a salad section is a side.
    if (role === "drink") type = type || "drinks";
    if (role === "dessert") type = type || "dessert";
    // A plate of chicken/meat/grills/seafood is a main even when the section does not say so.
    if (!role && (type === "chicken" || type === "meat" || type === "grills" || type === "seafood")) role = "main";
    return { type: type, role: role };
  }

  function priceOf(product) {
    var p = Number(product && product.price);
    if (!isFinite(p) || p < 0) return 0;
    if (!p && product && Array.isArray(product.sizes) && product.sizes.length) {
      var cheapest = null;
      product.sizes.forEach(function (s) {
        var v = Number(s && s.price);
        if (isFinite(v) && v >= 0 && (cheapest === null || v < cheapest)) cheapest = v;
      });
      if (cheapest !== null) return cheapest;
    }
    return p;
  }

  // Two names that contain one another are the same dish with a twist ("تومية" / "تومية سبايسي").
  function similarName(a, b) {
    var x = normAr(a), y = normAr(b);
    if (!x || !y) return false;
    return x.indexOf(y) > -1 || y.indexOf(x) > -1;
  }

  function nameAr(product) {
    if (!product) return "";
    if (typeof product.name === "string") return product.name;
    return (product.name && product.name.ar) || "";
  }

  // Deterministic per-visitor variety: the same seed always gives the same order,
  // two different seeds usually do not.
  function hashSeed(seed) {
    var h = 2166136261;
    var s = String(seed == null ? "" : seed);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h >>> 0;
  }

  function seededRandom(seed) {
    var a = hashSeed(seed) || 1;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededShuffle(list, seed) {
    var rand = seededRandom(seed);
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  /* suggest({ products, itemId, cartIds, max, seed, popularity })
   * products   — the venue's menu as the surface has it
   * itemId     — the item the customer is looking at
   * cartIds    — ids already in the cart, so nothing is offered twice
   * seed       — one value per visitor session: same visitor, same answer; different visitors differ
   * popularity — { productId: soldQty } from real orders; missing/empty falls back to menu order
   * Returns at most `max` items (3 by default, never fewer than the rule can justify).
   */
  function suggest(opts) {
    var products = Array.isArray(opts && opts.products) ? opts.products : [];
    var itemId = opts && opts.itemId != null ? String(opts.itemId) : "";
    var cart = {};
    (Array.isArray(opts && opts.cartIds) ? opts.cartIds : []).forEach(function (id) { if (id != null) cart[String(id)] = true; });
    var max = Math.max(1, Math.min(MAX_SUGGESTIONS, Number(opts && opts.max) || MAX_SUGGESTIONS));
    var seed = String((opts && opts.seed) || "guest");
    var popularity = opts && opts.popularity && typeof opts.popularity === "object" ? opts.popularity : null;

    var added = null;
    for (var i = 0; i < products.length; i++) if (products[i] && String(products[i]._id) === itemId) { added = products[i]; break; }
    if (!added) return [];

    var addedTags = normalizeTags(added.tags);
    if (!addedTags.type && !addedTags.role) return [];

    // Adding a side already? Then only drinks complete it (and the other way round).
    var roles = SUGGEST_ROLES.filter(function (r) { return r !== addedTags.role; });

    function soldOf(p) {
      if (!popularity) return 0;
      var v = Number(popularity[String(p && p._id)]);
      return isFinite(v) && v > 0 ? v : 0;
    }

    var out = [];
    function take(role, limit) {
      var pool = [];
      for (var j = 0; j < products.length; j++) {
        var p = products[j];
        if (!p || String(p._id) === itemId) continue;
        if (cart[String(p._id)]) continue;
        if (p.isAvailable === false || p.soldOut === true) continue;
        var tags = normalizeTags(p.tags);
        if (tags.role !== role) continue;
        if (addedTags.type && tags.type === addedTags.type) continue;
        pool.push({ p: p, i: j });
      }
      // Most sold first; items with no orders keep their menu order behind the sold ones.
      pool.sort(function (a, b) {
        var pa = soldOf(a.p), pb = soldOf(b.p);
        if (pb !== pa) return pb - pa;
        return a.i - b.i;
      });
      // Variety without losing quality: items that sell the same rotate per visitor,
      // a clear best seller keeps its place at the top.
      var ordered = [];
      var i = 0;
      while (i < pool.length) {
        var sold = soldOf(pool[i].p);
        var j = i;
        while (j < pool.length && soldOf(pool[j].p) === sold) j++;
        var group = pool.slice(i, j);
        if (group.length > 1) group = seededShuffle(group, seed + ":" + role + ":" + sold);
        for (var g = 0; g < group.length; g++) ordered.push(group[g]);
        i = j;
      }
      pool = ordered;

      for (var k = 0; k < pool.length && limit > 0 && out.length < max; k++) {
        var cand = pool[k].p;
        // One row per product id, even if the payload ever repeats a product.
        if (out.some(function (q) { return String(q._id) === String(cand._id); })) continue;
        // "تومية" and "تومية سبايسي" are the same idea twice; offer one of them.
        if (out.some(function (q) { return similarName(nameAr(q), nameAr(cand)); })) continue;
        out.push(cand);
        limit--;
      }
    }

    // With both roles open, keep room for a drink next to the sides instead of three sides.
    take(roles[0], roles.length > 1 ? 2 : max);
    for (var r = 1; r < roles.length && out.length < max; r++) take(roles[r], max);
    return out;
  }

  // Small helper for the "why this item" line under a suggestion.
  function reasonFor(added, candidate, lang) {
    var a = normalizeTags(added && added.tags);
    var c = normalizeTags(candidate && candidate.tags);
    var role = roleLabel(c.role, lang);
    if (a.type && c.type && a.type !== c.type) {
      return lang === "en" ? (role + " · " + typeLabel(c.type, "en")) : (role + " · " + typeLabel(c.type, "ar"));
    }
    return role;
  }

  return {
    TYPES: TYPES,
    ROLES: ROLES,
    SUGGEST_ROLES: SUGGEST_ROLES.slice(),
    MAX_SUGGESTIONS: MAX_SUGGESTIONS,
    normalizeTags: normalizeTags,
    isTagged: isTagged,
    typeLabel: typeLabel,
    roleLabel: roleLabel,
    guessTags: guessTags,
    priceOf: priceOf,
    nameAr: nameAr,
    suggest: suggest,
    reasonFor: reasonFor
  };
});
