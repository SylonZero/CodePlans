# Product Wiki

The Wiki shows how a product is built, asset by asset: a map of the whole
product, a page for each asset with its core features and its work, and a page
for each feature. Choose **Wiki ↗** in the main navigation to open it in a new
browser tab. The entry page follows your selected product, or offers a product
picker. After entry, the product lives in the Wiki's URL: changing it does not
change the product filter in your working CodePlans tab.

[![The map: a product's assets in layers, joined by the lines of what relies on what](../screenshots/wiki-overview.png)](../screenshots/wiki-overview.png)

*The map of a product. Screenshots come from the demo workspace (`pnpm db:seed-demo`).*

## The map

Every asset is a tile, in layers from what people open (**Apps**) down to what
it runs on (**Infrastructure**). An asset without a layer gets the default for
its type; layers with names of your own come last, in alphabetical order.
Archived assets are left out.

- **Point at a tile** (or tab to it) to see what it relies on, what uses it, and
  a short summary. Everything else fades.
- **Choose a colouring**: open work by kind, tech debt, or plans in flight.
- **Click a tile** to go inside.

A product whose layers fit side by side is drawn as a diagram, with its
connections always visible. A larger one uses compact tiles and draws
connections only for the asset you point at.

## An asset

[![An asset page: core features between what uses the asset and what it relies on, above the work register](../screenshots/wiki-asset.png)](../screenshots/wiki-asset.png)

The top of the page puts the asset's **core features** between the assets that
use it and the assets it relies on. Core features come from the
[asset record](asset-history.md). When work on the asset is not covered by one,
and at least three items share an area or tag, it appears as a **topic** with a
dashed border. A topic is only a grouping: it comes and goes with the work, and
recording a core feature with that area replaces it.

The **work register** below has six tabs:

| Tab | What it lists |
|---|---|
| Bugs and UX | Open bugs and UX issues, most severe first |
| Tech debt | Open tech debt, most severe first |
| Features to build | Open features and enhancements |
| Plans in flight | Active plans that target the asset, then drafts, with their release and tasks done |
| Specs | Specs linked to the asset, and whether each is delivered. A note points out delivered specs still in draft |
| Delivered | Resolved work, latest first |

Every row opens the real work item, plan or spec in CodePlans, in a new tab. An
item is counted for the one asset it belongs to. The page ends with the asset's
design decisions and recent changes.

## A core feature

A feature's page shows **what is next** (active plans, then open work) and
**how it got here**: each delivery by month, with the plan, release and spec
version behind it. When an agent has [checked it against the
code](asset-history.md#checking-the-record-against-the-code) and a person
agreed, the page shows the date and commit. Open work belongs to a feature when it is on the same asset
and has the same area, or is linked to one of the feature's specs. Give a core
feature an area to bring its work together.

## Find your way

- <kbd>⌘K</kbd> or <kbd>Ctrl K</kbd> finds assets, core features, specs, plans and work
  items from any page. The last entry searches inside every document.
- The sidebar lists every asset by layer with its open work, and the features of
  the asset you are in. On a phone it opens from the menu button.
- **About** has the product description, documents not tied to an asset, and
  recent changes. **All content** lists every document.

## Why a document appears on an asset

A spec can arrive through an asset association, a plan targeting the asset, or
a work item and its linked plans. Each document appears once per asset. Its
reader explains **Why this appears here**, retaining the association paths and
plan relationship types. Dependencies provide navigation to related assets;
they do not automatically import those assets' document collections.

## Read and follow documents

[![The spec reader, with version details, authors and section navigation](../screenshots/wiki-reader.png)](../screenshots/wiki-reader.png)

Specs, plan descriptions, work items, asset notes, design decisions,
and release descriptions have full wiki readers. Their URLs are
permanent references, for example `/wiki/my-product?doc=spec%3A<id>`; asset
pages use `/wiki/my-product?asset=<id>`, and core features
`/wiki/my-product?doc=capability%3A<id>`.

Readers support GFM tables, paragraphs, soft line breaks, task lists, fenced
code, and heading navigation. Section anchors use GitHub-style slugs, including
unique anchors for duplicate headings; headings inside code fences do not
appear in the contents. Wide tables and code scroll within the page. Small
screens have an expandable contents menu.

Relative links in imported specs resolve against their original source URL.
When the target URL matches another imported spec, the link opens that native
wiki page, preserving its section fragment. Other links retain the source
location. Raw HTML is not executed. Internal content links remain in the wiki;
**Open / edit in CodePlans** takes you to the existing operational interface.

## Search and review

Product search covers titles, body text, Markdown headings, areas, tags,
associated asset names, and repository paths. Technical identifiers such as
`MAX_FILE_SIZE_BYTES` retain their underscores. Title matches rank ahead of
heading and body matches; results include highlighted excerpts and are paginated
20 at a time. Filters cover asset, content type, status, area, and modified date.
Archived, superseded, removed, cancelled, abandoned, deprecated, and wont-do
records are hidden by default unless explicitly selected or included.

**Awaiting review** lists specs and plans with an open review (see [Reviews and comments](reviews-and-comments.md)), and specs in review that nobody has checked yet, such as fresh git imports. Use the archive
filter to include older approaches. Review edits use the native spec editor,
which preserves optimistic version checks. Empty/placeholder bodies appear as
source references with an explicit explanation, not completed documents.
Product-level records without asset associations remain searchable.

All content and search use the same product visibility rules as CodePlans.
The wiki is authenticated; opening it in a separate tab does not make it public.

## Dates, people, and versions

Creator and last-editor metadata is recorded for new native edits to assets,
specs, plans, work items, releases, design notes, and capabilities. MCP changes
identify the responsible user and agent channel. Owners remain a separate
concept. Existing creator/reporter/design-note-author fields are used where
available; missing historical attribution stays **not recorded**. Updates with
no known actor clear last-editor attribution instead of reusing the prior editor.
Import timestamps describe arrival in CodePlans, not original authorship.

Times display in the reader's local timezone; hover to inspect the UTC time.
Asset notes share the asset record's timestamps and attribution. Metadata tracks
creation and the last record edit; it is not a full per-edit audit log or body
revision archive.

Only a **shipped release's explicit asset stamp** supplies the current shipped
asset version. Version numbers in document titles do not. Completed plans,
resolved work items, core features, and shipped releases remain distinct.
An empty Core features section means none have been recorded yet.
Spec receipts preserve the version confirmed for a core feature, including
removed ones; they do not assert that every spec requirement
shipped. Historical spec bodies remain outside Native Spec v1.

Spec association/revision events are grouped by asset, day, and event kind in
expandable history summaries. The original events remain intact. Completion and
resolution entries use the existing record update timestamp and are labelled
accordingly; they are not fabricated transition timestamps.

## Upgrade and implementation

Apply the normal migrations before deploying the wiki application:

```sh
pnpm db:migrate
```

`0018_wiki_attribution` is additive and journaled for SQLite and PostgreSQL.
Both schemas add nullable creator/editor user references and actor kinds; user
deletion sets the references to null. Existing attribution is not guessed or
backfilled. The normal [legacy spec importer](using-specs.md#migrating-existing-urls)
is independent of this migration.

Wiki reads are batched per product, with permission checking before content
queries and no query per asset. Bodies stay on the server; only reader content
and list excerpts are rendered. Search currently ranks the authorized product
corpus in process, using the same behavior on SQLite and PostgreSQL. A provider-
specific full-text index can be introduced when corpus size warrants it.

The opt-in PostgreSQL verifier also exercises wiki access, association assembly,
and attribution against an **empty disposable database**:

```sh
SPEC_TEST_DATABASE_URL=postgres://localhost/codeplans_wiki_test \
  pnpm exec tsx scripts/verify-specs-postgres.ts
```
