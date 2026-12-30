// The home page's contact block is built in the browser from /api/v1/site/public, so the
// HTML holds an empty grid: a crawler or an AI answer reads the page and finds no phone
// number at all. These helpers write the same cards into the HTML (the page script replaces
// them on load) and add Organization data with the numbers in it.

const esc = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const waLink = (n) => {
  let d = String(n).replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = "20" + d.slice(1);
  return "https://wa.me/" + d;
};
const telLink = (n) => "tel:" + String(n).replace(/[^\d+]/g, "");

// Same cards as renderContacts() in public/index.html, with the Arabic labels as default.
function renderContactsHtml(contacts) {
  const c = contacts || {};
  const items = [];
  if (c.facebook) {
    items.push(
      `<a class="ccard" style="--c:#1877f2" href="${esc(c.facebook)}" target="_blank" rel="noopener"><div class="ci"><i class="fab fa-facebook-f"></i></div><div><small></small><b style="direction:rtl">Facebook</b></div><i class="fas fa-arrow-left arrow"></i></a>`
    );
  }
  (c.whatsapps || []).forEach((x) => {
    if (!x || !x.number) return;
    items.push(
      `<a class="ccard" style="--c:#25d366" href="${esc(waLink(x.number))}" target="_blank" rel="noopener"><div class="ci"><i class="fab fa-whatsapp"></i></div><div><small>${esc(x.label || "")}</small><b>${esc(x.number)}</b></div><i class="fas fa-arrow-left arrow"></i></a>`
    );
  });
  (c.phones || []).forEach((x) => {
    if (!x || !x.number) return;
    items.push(
      `<a class="ccard" href="${esc(telLink(x.number))}"><div class="ci"><i class="fas fa-phone"></i></div><div><small>${esc(x.label || "")}</small><b>${esc(x.number)}</b></div><i class="fas fa-arrow-left arrow"></i></a>`
    );
  });
  return items.join("");
}

// Organization + every number, so an answer engine can quote them.
function renderOrganizationJsonLd({ contacts, siteUrl, logo }) {
  const c = contacts || {};
  const phones = (c.phones || []).map((x) => String((x && x.number) || "").trim()).filter(Boolean);
  const whatsapps = (c.whatsapps || []).map((x) => String((x && x.number) || "").trim()).filter(Boolean);
  const sameAs = [c.facebook].filter((u) => u && /^https?:\/\//i.test(String(u))).map(String);
  const contactPoints = [
    ...phones.map((n) => ({
      "@type": "ContactPoint",
      contactType: "customer service",
      telephone: n,
      areaServed: "EG",
      availableLanguage: ["ar", "en"],
    })),
    ...whatsapps.map((n) => ({
      "@type": "ContactPoint",
      contactType: "sales",
      telephone: n,
      contactOption: "WhatsApp",
      areaServed: "EG",
      availableLanguage: ["ar", "en"],
    })),
  ];
  const ld = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "iMenu",
    alternateName: "آي مينيو",
    url: siteUrl,
    ...(logo ? { logo, image: logo } : {}),
    description: "iMenu نظام كاشير وإدارة متكامل للمطاعم والكافيهات في مصر: طاولات، مطبخ، طباعة حرارية، مخزون، شيفتات وتقارير.",
    ...(phones.length ? { telephone: phones[0] } : {}),
    ...(contactPoints.length ? { contactPoint: contactPoints } : {}),
    ...(sameAs.length ? { sameAs } : {}),
    address: { "@type": "PostalAddress", addressCountry: "EG" },
    areaServed: { "@type": "Country", name: "EG" },
  };
  return ld;
}

module.exports = { renderContactsHtml, renderOrganizationJsonLd, waLink, telLink };
