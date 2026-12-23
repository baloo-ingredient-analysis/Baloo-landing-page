# Project review, 22 December 2026

A full pass over the code, the database, the dependencies and the product, on branch
`chore/project-review`. This file records what was wrong, what changed, what was left alone and why, and
which improvements are worth doing next. The change list also lives in [`CHANGELOG.md`](CHANGELOG.md).

## 1. Security

| Problem | Severity | Status |
|---|---|---|
| Any signed-in user could make themselves an admin through Supabase's REST API, using the public key and their own session | Critical | Fixed: migration `0020`, applied to the live database on 23 Dec 2026 |
| The same API let a client skip our routes: verified-account rule, rate limits, length caps, moderation | High | Same migration |
| A list title could contain `</script>` and run code for every visitor, because JSON-LD was printed unescaped | High | Fixed: `jsonLdHtml()` in `lib/seo.ts` |
| `/api/analyze` accepted any ingredient list from anyone and wrote it to the catalog | High | Fixed: the extract step signs its result (`lib/extractionToken.ts`) and analyse refuses anything unsigned or changed |
| `/api/nutrition-context` cached under a key chosen by the client, so one user could change the sentence another user saw | Medium | Fixed: the key is a hash of the facts themselves |
| The `next` parameter after sign-in could send people to another site | Medium | Fixed: `lib/safeRedirect.ts` |
| Comments on a private list were readable by anyone who had its id | Medium | Fixed: every route checks the target is visible to the viewer |
| A list taken down by a moderator could be published again by its owner | Medium | Fixed: 403 `taken_down` until a moderator releases it |
| Email addresses were written to the logs when Loops is not configured | Medium | Fixed |
| `/compare`, search and subscribe endpoints had no rate limit | Medium | Fixed |

How the admin problem works: Supabase gives its `anon` and `authenticated` roles full privileges on every
table by default. Row-level security limits which rows they can touch, but not which columns, so the
"update your own profile" policy also covered `is_admin`. Our app never uses that API for data. The
migration removes the privileges, and `lib/db/access.test.ts` keeps them removed. The exploit was
reproduced on a local copy of the schema at migration `0019` and fails at `0020`.

After applying it, the public API answers `permission denied` for our tables and the live site works as before. The
only admin is `baloo-dev`. Past requests were not searched for signs of abuse.

Migrations `0018` and `0019` had been applied by hand without being recorded, so `db:migrate` would have failed. All 21
are now recorded. `drizzle.config.ts` also connects over SSL now, which Supabase requires: without it the command
exited with an error and no message.

## 2. Bugs

- **Deleting an account hid other people's replies.** The thread query dropped comments without an author,
  and with them every reply underneath. They now show as removed comments, as Order S7a intended.
- **The list editor always said "Saved"**, including when the request failed. It now shows the error and
  undoes a change the server refused.
- **A malformed id returned a 500** in several routes. Now 400 or 404.
- **A failed re-analysis marked a working product as failed.** It now keeps its previous status.
- **A later scan with less data erased the brand, barcode or photo** already stored. Stored values win.
- **A search for `85%` matched `850`**, because `%` and `_` acted as wildcards.
- **Open Food Facts was not credited** on product pages, which its licence requires. Added, with a link.
- **New OFF imports are now tagged** `source = open_food_facts`. Older rows are recognised by photo host.

## 3. Speed

- **The analysis now really streams.** Claude's API holds each top-level field of a structured answer until that field
  is complete, and all our ingredients are one field. The page showed a spinner for the whole analysis and then every
  card at once. One request header fixes it. Measured on one Ocado product with ten ingredients: first content after
  0.8 s instead of 42.5 s. Total time is the same, about 44 s
  ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)).

- Every page read `/api/me` up to six times on load. There is now one shared store (`useAuth`).
- The Supabase and Sentry browser SDKs load only when needed. Sizes are in the table below.
- Search runs its database queries in parallel and no longer waits for the embedding before calling OFF.
- Product and list queries no longer fetch the 1,536-number embedding of each row, which nothing used.
- Saving a new list order takes one query instead of one per product.
- Ten missing indexes were added (migration `0020`).
- `vercel.json` moves the functions from Washington to London, next to the database. Every query used to
  cross the Atlantic. This only shows after deploying, so measure it then. Production before the change:
  home 0.45 s warm, `/discover` 1.81 s.

JavaScript loaded on first visit, production build:

| | Before | After |
|---|---|---|
| Shared by every page | 184 kB | 103 kB |
| Home | 304 kB | 168 kB |
| Other pages | about 262 kB | 118 to 148 kB |

The Supabase SDK still loads after the page does, when auth is configured.

## 4. Dependencies

Updated inside their current major versions: Next 15.5.31, Sentry 10.78.2, drizzle-orm 0.45.4, sharp
0.35.6, Supabase, Upstash and Vercel clients. `npm audit --omit=dev` still lists 18 findings (1 critical,
10 high, 7 moderate). What is left:

- **AI SDK v4** (`ai`, `@ai-sdk/*`, `jsondiffpatch`) and **zod 3**: only fixed in new major versions.
- **`cross-spawn`, `browserslist`, `postcss` inside Next**: build-time tools. The critical one is
  `cross-spawn` on Windows, and it concerns running commands with untrusted names, which we do not do.

Node is now fixed at 22 for CI and Vercel (`engines`): the Supabase client requires it, and Node 20 is no longer
maintained.

Do not use `npm audit fix`: it breaks the test toolchain on this project.

## 5. Left alone on purpose

- **Next 16, AI SDK v7, zod 4.** Each is a migration with its own testing. Suggested order: AI SDK and zod
  together (they clear most of the audit), then Next.
- **Changing the Claude model.** `claude-sonnet-4-6` is supported until at least 17 February 2027
  ([deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)).
- **Domain, email, OFF bulk seeding.** Waiting on decisions that are not technical.

## 6. Improvements worth considering

Ordered by value against effort. Nothing here is built.

1. **Scan a barcode in the browser.** This is the photo-to-barcode capture Jitain set as the priority, and it
   avoids retailer scraping. The browser's own barcode reader does not work on iOS Safari
   ([caniuse](https://caniuse.com/wf-barcode), [WebKit bug](https://bugs.webkit.org/show_bug.cgi?id=281848)),
   so it needs the `barcode-detector` library plus camera and CSP permissions. The lookup behind it exists.
2. **Photo of the ingredient list when the barcode is unknown.** Other scanners do this
   ([You Scan](https://apps.apple.com/us/app/food-scan-label-scanner/id6747400249)). It fits us well: Claude reads
   the label, the full-list rule still applies, and it fills the own-brand gap where OFF is thin. Agree with
   Igor first whether it goes in his engine.
3. **Run bulk analysis through Claude's Batch API.** Half price
   ([docs](https://platform.claude.com/docs/en/build-with-claude/batch-processing)). Worth building before a
   seeding run of thousands of products, not for normal use.
4. **Test Sonnet 5.6 before February.** List price is $2/$10 per million tokens against $3/$15
   ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)), but its tokenizer produces about 30%
   more tokens, so expect a saving near 13%. Compare results on 20 products, and check that AI SDK v4's
   structured output works with it, before switching.
5. **"Something wrong with this product?"** A report button for label data. Lists and comments have one;
   products do not. Corrections could later go back to OFF.
6. **Say when the label was read.** "Read from the label on 3 Dec 2026" next to the source. Recipes change, and
   provenance is where competitors are weakest.
7. **Agree how to count two-tag ingredients.** Olive oil can be Natural and Processed at once, but the line above the
   list counts it only as processed, so a product can read "0 natural, 10 processed" next to a Natural chip. Small
   change, but the wording is a product decision.
8. **Contact the brand about an ingredient.** Yuka added this
   ([TechCrunch](https://techcrunch.com/2024/11/18/yuka-the-app-that-rates-food-and-makeup-lets-users-complain-to-brands-with-its-new-feature)).
   For us it would have to be a neutral question, never a complaint built on a verdict. A decision for Jitain.

## 7. Open question for the team

OFF's database licence (ODbL) asks for attribution and, for a public database adapted from theirs, sharing it
under the same terms ([OFF wiki](https://wiki.openfoodfacts.org/ODBL_License)). Attribution is done. Whether our
catalog counts as an adapted database is a legal question and should be answered before the OFF bulk import.
