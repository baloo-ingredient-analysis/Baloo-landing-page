import { cache } from "react";
import type { Metadata } from "next";
import { LocalizedLink } from "@/components/i18n/LocalizedLink";
import { notFound } from "next/navigation";
import { profilePath } from "@/lib/profilePath";
import { db } from "@/lib/db";
import { getListBySlug } from "@/lib/db/queries/lists";
import { getProfileById } from "@/lib/db/queries/profiles";
import { getThread } from "@/lib/db/queries/comments";
import { getSessionUser } from "@/lib/auth";
import { CommentThread } from "@/components/engagement/CommentThread";
import { SiteHeader } from "@/components/SiteHeader";
import { ListCover } from "@/components/lists/ListCover";
import { ListItems } from "@/components/lists/ListItems";
import { ShareButton } from "@/components/lists/ShareButton";
import { SavePill } from "@/components/engagement/SavePill";
import { LikePill } from "@/components/engagement/LikePill";
import { ReportControl } from "@/components/ReportControl";
import { isSaved } from "@/lib/db/queries/saves";
import { getVoteCount, hasVoted } from "@/lib/db/queries/votes";
import { breadcrumbJsonLd, itemListJsonLd, jsonLdHtml } from "@/lib/seo";
import { localeAlternates } from "@/lib/i18n/metadata";

// Public list page (Order G4) — the shareable growth surface. SSR from Postgres. A private list
// is visible only to its owner; everyone else gets a 404 (no existence leak).

type Params = { params: Promise<{ slug: string }> };

// cache(): generateMetadata and the page share ONE read per request instead of each running it.
const load = cache(async (slug: string) => {
  const dbi = db();
  if (!dbi) return null;
  const list = await getListBySlug(dbi, slug);
  if (!list) return null;
  // ownerId is nullable since S7a: a curator who deleted their account leaves the list ownerless,
  // and the render below already falls back to "by a Baloo user".
  const owner = list.ownerId ? await getProfileById(dbi, list.ownerId) : null;
  return { list, owner };
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const data = await load(slug);
  if (!data || !data.list.isPublic) return { title: "Baloo" };
  const title = `${data.list.title} — Baloo`;
  const description =
    data.list.description ??
    data.list.discovery ?? // the auto discovery sentence is a good meta description when there's no user one
    `A list of ${data.list.items.length} products on Baloo${data.owner ? `, by @${data.owner.handle}` : ""}.`;
  return {
    title,
    description,
    alternates: {
      ...(await localeAlternates(`/list/${slug}`)),
      // AEO: point crawlers at the plain-markdown version (app/list/[slug]/llms.txt).
      types: { "text/markdown": `/list/${slug}/llms.txt` },
    },
    openGraph: { title, description, images: [{ url: `/api/og/list/${slug}`, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, description, images: [`/api/og/list/${slug}`] },
  };
}

export default async function ListPage({ params }: Params) {
  const { slug } = await params;
  const data = await load(slug);
  if (!data) notFound();
  const { list, owner } = data;

  const viewer = await getSessionUser();
  const isOwner = !!viewer && viewer.id === list.ownerId;
  if (!list.isPublic && !isOwner) notFound(); // private → owner only

  // Engagement state (Order G7; L8 adds the public Like alongside the private Save), SSR-hydrated.
  const dbi = db()!;
  const [viewerSaved, viewerLiked, likeCount, thread] = await Promise.all([
    viewer ? isSaved(dbi, viewer.id, list.id) : Promise.resolve(false),
    viewer ? hasVoted(dbi, viewer.id, "list", list.id) : Promise.resolve(false),
    getVoteCount(dbi, "list", list.id),
    // List discussion (L-community): comments on the list itself, SSR-hydrated like the product page.
    getThread(dbi, { listId: list.id }, { sort: "top", viewerId: viewer?.id ?? null }),
  ]);

  // Structured data (AEO/SEO): the list's products as an ItemList so bots + answer engines see what's
  // inside, plus a Baloo → Discover → list breadcrumb. Public lists only — never emit for a private one.
  const jsonLd = list.isPublic
    ? itemListJsonLd({
        name: list.title,
        slug: list.slug,
        description: list.discovery ?? list.description,
        keywords: list.tags ?? [],
        items: list.items.map((i) => ({ name: i.product.name, slug: i.product.slug })),
      })
    : null;
  const breadcrumb = list.isPublic
    ? breadcrumbJsonLd([
        { name: "Baloo", path: "/" },
        { name: "Discover", path: "/discover" },
        { name: list.title, path: `/list/${list.slug}` },
      ])
    : null;

  return (
    <div className="relative flex min-h-screen flex-col">
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }} />
      )}
      {breadcrumb && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(breadcrumb) }} />
      )}
      {/* The owner's Edit control lives with the list header (next to Share), not in the top bar. */}
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-tool flex-1 flex-col px-5 pt-8">

        <section className="mt-8 animate-fade-in">
          <ListCover
            title={list.title}
            seed={list.slug}
            className="h-40 rounded-2xl sm:h-48"
            monogramClassName="text-7xl"
          />

          <div className="mt-5 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-display text-3xl leading-tight text-ink">{list.title}</h1>
              {list.description ? (
                <p className="mt-2 max-w-lg text-[15px] leading-relaxed text-ink/80">
                  {list.description}
                </p>
              ) : list.discovery ? (
                // No user description → show the auto discovery sentence (curated, human).
                <p className="mt-2 max-w-lg text-[15px] leading-relaxed text-muted">{list.discovery}</p>
              ) : null}
              {list.tags && list.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {list.tags.map((t) => (
                    <span key={t} className="rounded-full bg-canvas px-2.5 py-0.5 text-[12px] font-medium text-muted">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              {/* Own-list cleanup (V3, Jitain): no "by @you" on your own list — keep it to the meta
                  that tells the reader something new. Non-owners still see who curated it. */}
              <p className="mt-3 text-sm text-muted">
                {isOwner ? (
                  <span className="text-muted/90">Your list</span>
                ) : owner ? (
                  <>
                    by{" "}
                    <LocalizedLink href={profilePath(owner.handle)} className="text-ink/70 underline decoration-line underline-offset-2 hover:text-ink">
                      @{owner.handle}
                    </LocalizedLink>
                  </>
                ) : (
                  "by a Baloo user"
                )}
                {!list.isPublic && <span className="ml-2 text-muted">· private</span>}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* Two signals since L8: Like (public, feeds ranking) + Save (private library). You
                  don't like or save your own list, so both are hidden for the owner (V3 own-list
                  cleanup); Share stays (growth loop). The owner gets Edit right here by the title. */}
              {isOwner && (
                <LocalizedLink
                  href={`/list/${list.slug}/edit`}
                  className="rounded-full border border-line bg-paper px-3.5 py-1.5 text-[13px] font-medium text-ink transition hover:border-ink/20"
                >
                  Edit
                </LocalizedLink>
              )}
              {!isOwner && (
                <LikePill listId={list.id} initialLiked={viewerLiked} initialCount={likeCount} />
              )}
              {!isOwner && <SavePill listId={list.id} initialSaved={viewerSaved} />}
              <ShareButton
                path={`/list/${list.slug}`}
                title={list.title}
                cardPath={`/api/og/list/${list.slug}`}
                igCardPath={`/api/share/list/${list.slug}`}
              />
              {!isOwner && <ReportControl targetType="list" targetId={list.id} />}
            </div>
          </div>
        </section>

        {list.items.length === 0 ? (
          <div className="mt-10 rounded-2xl border border-line bg-paper p-8 text-center shadow-card">
            <p className="font-display text-lg text-ink">Nothing here yet</p>
            {isOwner ? (
              <>
                <p className="mx-auto mt-1.5 max-w-xs text-sm text-muted">
                  Add a product to start building this list.
                </p>
                <LocalizedLink
                  href={`/list/${list.slug}/edit`}
                  className="mt-4 inline-flex rounded-full bg-ink px-4 py-2 text-sm font-medium text-paper transition hover:bg-ink/85"
                >
                  Add a product
                </LocalizedLink>
              </>
            ) : (
              <p className="mx-auto mt-1.5 max-w-xs text-sm text-muted">
                This list doesn&rsquo;t have any products yet.
              </p>
            )}
          </div>
        ) : (
          <ListItems
            items={list.items.map((item) => ({
              slug: item.product.slug,
              name: item.product.name,
              brand: item.product.brand,
              note: item.note,
            }))}
          />
        )}

        <p className="mt-8 text-center text-xs text-muted">
          Every product explained — tap any item.
        </p>

        <CommentThread listId={list.id} initial={thread} />

        <div className="mt-auto" />
      </main>
    </div>
  );
}
