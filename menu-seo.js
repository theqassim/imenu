// Server-side rendering for the venue pages (/menu/:slug).
// The menu itself is drawn by menu.html in the browser, so the HTML Google receives
// used to be an empty shell: no items, no prices, and no Arabic venue name.
// This module writes the real menu into the HTML. renderMenu() replaces it on load,
// so what a customer sees does not change.

const escHtml = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const itemName = (p) => {
  const n = p && p.name;
  if (n && typeof n === "object") return String(n.ar || n.en || "").trim();
  return String(n || "").trim();
};
const itemNameEn = (p) => {
  const n = p && p.name;
  if (n && typeof n === "object") return String(n.en || "").trim();
  return "";
};
const itemDesc = (p) => {
  const d = p && p.description;
  if (d && typeof d === "object") return String(d.ar || d.en || "").trim();
  return String(d || "").trim();
};
const slugToWords = (slug) => String(slug || "").replace(/[-_]+/g, " ").trim();

// The Arabic name the owner types in the venue settings (customUI.nameAr).
// Until he types one, the venue's own name is used as-is.
const arabicName = (r, fallback) => {
  const typed = r && r.customUI && r.customUI.nameAr;
  return String(typed || "").trim() || String(fallback || "").trim() || String((r && r.restaurantName) || (r && r.slug) || "").trim();
};

const groupByCategory = (products, categories) => {
  const grouped = new Map();
  (products || []).forEach((p) => {
    if (p.isAvailable === false) return;
    const cat = String(p.category || "").trim() || "أصناف";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(p);
  });
  const order = (categories || []).map((c) => String(c.name || "").trim()).filter(Boolean);
  const names = [...order.filter((n) => grouped.has(n)), ...[...grouped.keys()].filter((n) => !order.includes(n))];
  return names.map((name) => ({ name, items: grouped.get(name) }));
};

const priceLabel = (p) => {
  const sizes = Array.isArray(p.sizes) ? p.sizes.filter((s) => s && s.price != null) : [];
  if (sizes.length) {
    const min = Math.min(...sizes.map((s) => Number(s.price) || 0));
    return `من ${min} ج.م`;
  }
  const price = Number(p.price);
  return Number.isFinite(price) ? `${price} ج.م` : "";
};

// The static menu block. Inline styles on the page's own CSS variables, so it fits the
// venue's theme (colours, dark mode) and stays readable if the browser never runs the menu script.
const renderMenuHtml = (sections) => {
  if (!sections.length) return "";
  const row = (p) => {
    const name = itemName(p);
    if (!name) return "";
    const desc = itemDesc(p);
    const price = priceLabel(p);
    return (
      `<li style="display:flex;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--card-bg);border:1px solid var(--border);border-radius:12px;list-style:none">` +
      `<div style="min-width:0">` +
      `<div style="font-weight:700;font-size:14px;color:var(--prod-title-color);line-height:1.5">${escHtml(name)}</div>` +
      (desc ? `<div style="font-size:12px;color:var(--text-sub);margin-top:2px;line-height:1.5">${escHtml(desc)}</div>` : "") +
      `</div>` +
      `<div style="font-weight:800;font-size:13px;color:var(--prod-price-color);white-space:nowrap">${escHtml(price)}</div>` +
      `</li>`
    );
  };
  const html = sections
    .map((sec) => {
      const rows = sec.items.map(row).filter(Boolean).join("");
      if (!rows) return "";
      return (
        `<section style="margin:16px 0 4px" data-category="${escHtml(sec.name)}">` +
        `<h2 style="font-size:15px;font-weight:800;color:var(--sec-title-color);margin:0 0 8px">${escHtml(sec.name)}</h2>` +
        `<ul style="list-style:none;margin:0;padding:0;display:grid;gap:8px">${rows}</ul>` +
        `</section>`
      );
    })
    .filter(Boolean)
    .join("");
  return `<div id="ssr-menu" style="padding:4px 14px 24px">${html}</div>`;
};

// schema.org Restaurant + the full Menu, so Google can read the dishes and prices.
const renderJsonLd = ({ r, pageUrl, image, sections, nameAr }) => {
  const latin = String(r.restaurantName || "").trim();
  const words = slugToWords(r.slug);
  const alt = [...new Set([latin, words].filter((v) => v && v.toLowerCase() !== nameAr.toLowerCase()))];
  const menuSections = sections
    .map((sec) => ({
      "@type": "MenuSection",
      name: sec.name,
      hasMenuItem: sec.items
        .map((p) => {
          const nm = itemName(p);
          if (!nm) return null;
          const sizes = Array.isArray(p.sizes) ? p.sizes.filter((s) => s && s.price != null) : [];
          const price = sizes.length ? Math.min(...sizes.map((s) => Number(s.price) || 0)) : Number(p.price);
          const desc = itemDesc(p);
          return {
            "@type": "MenuItem",
            name: nm,
            ...(desc ? { description: desc } : {}),
            ...(Number.isFinite(price) ? { offers: { "@type": "Offer", price: String(price), priceCurrency: "EGP" } } : {}),
          };
        })
        .filter(Boolean),
    }))
    .filter((s) => s.hasMenuItem.length);
  const sameAs = [];
  const social = (r.socialLinks && typeof r.socialLinks === "object" ? r.socialLinks : {});
  ["facebook", "instagram", "tiktok"].forEach((k) => {
    const u = social[k] && social[k].url;
    if (u && /^https?:\/\//i.test(String(u))) sameAs.push(String(u));
  });
  return {
    "@context": "https://schema.org",
    "@type": "Restaurant",
    name: nameAr,
    ...(alt.length ? { alternateName: alt } : {}),
    url: pageUrl,
    ...(image ? { image, logo: image } : {}),
    ...(sameAs.length ? { sameAs } : {}),
    hasMenu: {
      "@type": "Menu",
      name: `منيو ${nameAr}`,
      ...(menuSections.length ? { hasMenuSection: menuSections } : {}),
      url: pageUrl,
    },
    isPartOf: { "@type": "WebSite", name: "iMenu", url: SITE_URL_FALLBACK },
  };
};

let SITE_URL_FALLBACK = "https://www.imenueg.com";

function buildMenuSeo({ restaurant, products, categories, siteUrl, fallbackNameAr }) {
  SITE_URL_FALLBACK = siteUrl || SITE_URL_FALLBACK;
  const r = restaurant || {};
  const nameAr = arabicName(r, fallbackNameAr);
  const latin = String(r.restaurantName || "").trim();
  const sections = groupByCategory(products, categories);
  const itemCount = sections.reduce((n, s) => n + s.items.length, 0);
  const pageUrl = `${SITE_URL_FALLBACK}/menu/${encodeURIComponent(r.slug || "")}`;
  const image = r.image || (r.storePage && r.storePage.logo) || "";
  const showLatin = latin && latin.toLowerCase() !== nameAr.toLowerCase();
  const title = `منيو ${nameAr}${showLatin ? ` (${latin})` : ""} – الأسعار والأصناف | iMenu`;
  const description = itemCount
    ? `منيو ${nameAr} كامل: ${itemCount} صنف بالأسعار، القائمة والأسعار محدثة من المكان نفسه على منيو iMenu الإلكتروني.`
    : `منيو ${nameAr} على iMenu — الأصناف والأسعار محدثة من المكان نفسه.`;
  const keywords = [nameAr, latin, slugToWords(r.slug), "منيو", "أسعار", "iMenu"].filter(Boolean).join(", ");
  return {
    nameAr,
    title,
    description,
    keywords,
    itemCount,
    bodyHtml: renderMenuHtml(sections),
    jsonLd: renderJsonLd({ r, pageUrl, image, sections, nameAr }),
  };
}

module.exports = { buildMenuSeo, renderMenuHtml, arabicName };
