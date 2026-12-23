import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { getProductForPage } from "@/lib/db/queries/products";
import { getOffersForProduct } from "@/lib/db/queries/offers";
import { ResultsView } from "@/components/ResultsView";
import { Availability } from "@/components/product/Availability";
import { DataSource } from "@/components/product/DataSource";
import { SiteHeader } from "@/components/SiteHeader";
import { AddToList } from "@/components/lists/AddToList";
import { ShareButton } from "@/components/lists/ShareButton";
import { ListCard } from "@/components/lists/ListCard";
import { PantryButton } from "@/components/engagement/PantryButton";
import { CommentThread } from "@/components/engagement/CommentThread";
import { getSessionUser } from "@/lib/auth";
import { getPublicListsFeaturingProduct } from "@/lib/db/queries/lists";
import { getThread } from "@/lib/db/queries/comments";
import { isProductSaved } from "@/lib/db/queries/pantry";
import { storedIngredients } from "@/lib/analysis/stored";
import { absoluteUrl, breadcrumbJsonLd, jsonLdHtml, productJsonLd } from "@/lib/seo";
import { localeAlternates } from "@/lib/i18n/metadata";
import type { Ingredient, Nutrition } from "@/lib/schema";

// The canonical product page (Order G3): a permanent, shareable, SSR'd page per product, read
// from Postgres and rendered through the SAME F2 ingredient list + B4 nutrition tab the live tool
// streams. This is what lists (G4) link to and discussions (G8) hang off.

type Params = { params: Promise<{ slug: string }> };

// cache(): generateMetadata and the page share ONE read per request instead of each running it.
const load = cache(async (slug: string) => {
  const dbi = db();
  return dbi ? getProductForPage(dbi, slug) : null;
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const data = await load(slug);
  if (!data) return { title: "Baloo" };
  const title = `${data.product.name} — Baloo`;
  const description = data.summary ?? `What's in ${data.product.name}: every ingredient explained.`;
  const ogImage = `/api/og/product/${slug}`;
  return {
    title,
    description,
    alternates: {
      ...(await localeAlternates(`/p/${slug}`)),
      // AEO: point crawlers at the plain-markdown version (app/p/[slug]/llms.txt).
      types: { "text/markdown": `/p/${slug}/llms.txt` },
    },
    openGraph: { title, description, images: [{ url: ogImage, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, description, images: [ogImage] },
  };
}

export default async function ProductPage({ params }: Params) {
  const { slug } = await params;
  const data = await load(slug);
  if (!data) notFound();

  // Discussion + engagement state (Order G8; PP1 adds Save-to-Pantry). A product's actions are now
  // "Save" (→ your private Pantry) and "Add to my list"; there's still no product Like (lists only).
  // SSR-hydrated.
  const dbi = db()!; // load() already proved it exists
  const viewer = await getSessionUser();
  const [thread, viewerSavedProduct, offers, featuredIn] = await Promise.all([
    getThread(dbi, { productId: data.product.id }, { sort: "top", viewerId: viewer?.id ?? null }),
    viewer ? isProductSaved(dbi, viewer.id, data.product.id) : Promise.resolve(false),
    getOffersForProduct(dbi, data.product.id), // P4 "also available at"
    getPublicListsFeaturingProduct(dbi, data.product.id), // the products↔lists discovery loop
  ]);

  // "From X · also at Y, Z" — the source retailer plus any other retailers carrying this product.
  const availability = <Availability base={data.product.retailer ?? null} offers={offers} />;

  // One shared mapping (Order P2) so this page and the extract short-circuit can't drift apart.
  const ingredients: Partial<Ingredient>[] = storedIngredients(data);

  const nutrition: Nutrition | undefined = data.nutrition
    ? {
        serving_size: data.nutrition.servingSize,
        per: data.nutrition.per,
        nutrients: data.nutrition.nutrients,
      }
    : undefined;

  // Primary product actions live ON the product (under the title), not tucked in the header — more
  // reachable. Both coexist: Save to pantry (bookmark) + Add to my list.
  const productActions = (
    <>
      <PantryButton productId={data.product.id} initialSaved={viewerSavedProduct} />
      <AddToList productId={data.product.id} />
      <ShareButton
        path={`/p/${slug}`}
        title={data.product.name}
        cardPath={`/api/og/product/${slug}`}
        igCardPath={`/api/share/product/${slug}`}
      />
    </>
  );

  // Structured data (SEO): the honest Product entity (no rating/offer — score-free by design) plus a
  // Home → product breadcrumb. Base URL follows the domain via siteUrl(); image falls back to the OG
  // card when the catalog has no product photo.
  const jsonLd = productJsonLd({
    name: data.product.name,
    slug,
    brand: data.product.brand,
    imageUrl: data.product.imageUrl ?? absoluteUrl(`/api/og/product/${slug}`),
    description: data.summary,
    category: data.product.category,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Baloo", path: "/" },
    { name: data.product.name, path: `/p/${slug}` },
  ]);

  return (
    <div className="relative flex min-h-screen flex-col">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(breadcrumb) }}
      />
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-tool flex-1 flex-col px-5 pt-8">
        {data.items.length > 0 ? (
          // loading={false} → ResultsView renders the finished (non-streaming) product view.
          <ResultsView
            productName={data.product.name}
            retailer={data.product.retailer ?? ""}
            sourceUrl=""
            count={data.items.length}
            ingredients={ingredients}
            nutrition={nutrition}
            cacheKey={data.product.id}
            productSummary={data.summary ?? undefined}
            loading={false}
            actions={productActions}
            availability={availability}
          />
        ) : (
          // Catalog product not yet explained (e.g. seeded from Open Food Facts before its AI
          // pass) — a calm placeholder, never a spinner.
          <section className="mt-12 animate-fade-in border-t border-line pt-6">
            <h1 className="font-display text-2xl leading-tight text-ink sm:text-3xl">
              {data.product.name}
            </h1>
            <div className="mt-1.5">{availability}</div>
            <div className="mt-4 flex flex-wrap items-center gap-2">{productActions}</div>
            <p className="mt-4 text-sm text-muted">
              We haven&apos;t broken this one down yet — its ingredient explanation is on the way.
            </p>
          </section>
        )}

        {/* Rows imported before `source` was recorded are still recognisable by their photo's host. */}
        {(data.product.source === "open_food_facts" ||
          data.product.imageUrl?.includes("openfoodfacts.org")) && (
          <DataSource barcode={data.product.barcode} />
        )}

        {/* On these lists — the public lists that include this product (products↔lists loop). Crawlable
            internal links from the product into community lists; only renders when there's ≥1. */}
        {featuredIn.length > 0 && (
          <section className="mt-14">
            <h2 className="font-display text-[23px] text-ink">On these lists</h2>
            <p className="mt-1 text-sm text-muted">
              Public lists from the community that include {data.product.name}.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {featuredIn.map((l) => (
                <ListCard key={l.id} list={l} handle={l.ownerHandle} />
              ))}
            </div>
          </section>
        )}

        {/* Product discussion (Order G8), SSR-hydrated. */}
        <CommentThread productId={data.product.id} initial={thread} />
      </main>
    </div>
  );
}
