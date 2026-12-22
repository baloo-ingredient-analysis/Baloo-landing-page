// SEO builders (framework-agnostic): absolute URLs + schema.org JSON-LD. All URLs resolve through
// siteUrl() so the whole SEO layer moves together the day the domain is decided (see lib/config.ts).
//
// Score-free guardrail (PRODUCT.md): the Product node deliberately carries NO aggregateRating / review
// and NO Offer. Baloo has no ratings (by design) and no pricing in the beta, so faking those shopping
// signals would be both dishonest and off-brand. We emit the honest entity — what the product IS —
// and let the ingredient explanations on the page do the ranking work.

import { siteUrl } from "./config";

export function absoluteUrl(path: string): string {
  return `${siteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

// Serialise JSON-LD for an inline <script>. JSON.stringify alone is NOT safe there: names, titles and
// descriptions come from users, and a literal "</script>" in one of them would close the tag and run
// whatever follows. Escaping "<" keeps the JSON identical once parsed. Always use this helper with
// dangerouslySetInnerHTML.
export function jsonLdHtml(node: Record<string, unknown>): string {
  return JSON.stringify(node).replace(/</g, "\\u003c");
}

export function productJsonLd(input: {
  name: string;
  slug: string;
  brand?: string | null;
  imageUrl?: string | null;
  description?: string | null;
  category?: string | null;
}): Record<string, unknown> {
  const node: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.name,
    url: absoluteUrl(`/p/${input.slug}`),
  };
  if (input.brand) node.brand = { "@type": "Brand", name: input.brand };
  if (input.imageUrl) node.image = input.imageUrl;
  if (input.description) node.description = input.description;
  if (input.category) node.category = input.category;
  return node;
}

// schema.org ItemList for a list page — the ordered products, each linking to its /p/<slug>. Lets
// crawlers + answer engines see exactly what's inside a list (the products↔lists graph, structured).
export function itemListJsonLd(input: {
  name: string;
  slug: string;
  description?: string | null;
  keywords?: string[];
  items: { name: string; slug: string }[];
}): Record<string, unknown> {
  const node: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: input.name,
    url: absoluteUrl(`/list/${input.slug}`),
    numberOfItems: input.items.length,
    itemListElement: input.items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      url: absoluteUrl(`/p/${it.slug}`),
    })),
  };
  if (input.description) node.description = input.description;
  if (input.keywords && input.keywords.length > 0) node.keywords = input.keywords.join(", ");
  return node;
}

// A trail of { name, path } from the site root down to the current page. Earns the breadcrumb
// rich result and gives crawlers the hierarchy explicitly.
export function breadcrumbJsonLd(
  trail: { name: string; path: string }[],
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: t.name,
      item: absoluteUrl(t.path),
    })),
  };
}
