# Database reference

Every table in the current schema, grouped by what it is for. The same schema
exists twice: [`schema.sqlite.ts`](../../lib/db/schema.sqlite.ts) and
[`schema.pg.ts`](../../lib/db/schema.pg.ts), with matching migrations under
`lib/db/migrations/`. Those files are the source of truth for columns, types
and indexes. A test fails when a table is missing from this page.

Three conventions run through all of it:

- **Ids are UUIDs**, stored as text on SQLite and as `uuid` on Postgres.
- **Attribution.** Most tables that people edit have `created_by_id`,
  `created_by_kind`, `updated_by_id` and `updated_by_kind`. The kind says
  whether a person or an agent made the change.
- **Provenance.** `work_items`, `code_plans`, `tasks` and `releases` carry
  `source`, `connection_id`, `external_id`, `external_key`, `external_url`,
  `external_data`, `external_deleted` and `synced_at`. They say which rows
  mirror an outside tracker, and which connection owns them.

## Products and assets

```mermaid
erDiagram
  organizations ||--o{ organization_members : has
  users ||--o{ organization_members : joins
  organizations ||--o{ products : owns
  products ||--o{ assets : contains
  products ||--o{ product_members : "eng managers, architects"
  products ||--o{ product_access_grants : "restricted to"
  assets ||--o{ asset_owners : "code owners"
  assets ||--o{ asset_dependencies : "relies on"
```

| Table | What it holds |
|---|---|
| `users` | Accounts: email, name, password hash, and a session version that signs out other devices when the password changes |
| `organizations` | The workspace |
| `organization_members` | Who belongs to a workspace, with the role that decides what they may do: owner, admin, editor or viewer |
| `products` | A planning boundary with a name, slug, description and tags. Archived rather than deleted. `access_restricted` limits it to selected members |
| `product_access_grants` | The selected members of a restricted product |
| `product_members` | Responsibilities on a product: engineering manager, architect (optionally for one area) and contributor. They route reviews and notifications and never grant permission |
| `assets` | Apps, services, libraries, datastores and platforms: layer, health, debt score, repository and path. Archived rather than deleted |
| `asset_owners` | Code owners of an asset |
| `asset_dependencies` | One asset depends on, integrates with or aggregates another |

## Work and delivery

```mermaid
erDiagram
  products ||--o{ work_items : wants
  assets |o--o{ work_items : about
  work_items ||--o{ tasks : "broken into"
  code_plans ||--o{ tasks : "own steps"
  work_items ||--o{ work_item_code_plans : "delivered by"
  code_plans ||--o{ work_item_code_plans : delivers
  code_plans ||--o{ code_plan_assets : changes
  assets ||--o{ code_plan_assets : "changed by"
  releases |o--o{ code_plans : ships
  releases ||--o{ release_assets : versions
  assets ||--o{ release_assets : "stamped in"
```

| Table | What it holds |
|---|---|
| `work_items` | Features, enhancements, bugs, UX issues and tech debt: status, severity, area, owner. Outside reports also carry a triage state and decision |
| `tasks` | The steps to build something, in order. Each belongs to one work item or to one code plan, never both |
| `code_plans` | A coordinated change with a type, status, dates, owner and `revision`. `release_id` puts it in at most one release |
| `work_item_code_plans` | Which plans deliver which work items |
| `code_plan_assets` | The assets a plan changes, with branch, pull request and its status for each |
| `releases` | What ships together. A person marks it shipped |
| `release_assets` | The version a release takes each asset to |

## Specs

```mermaid
erDiagram
  products ||--o{ specs : owns
  specs ||--o{ spec_revisions : "every version"
  specs ||--o{ spec_links : "applies to"
  specs ||--o{ spec_events : "history on assets"
  specs |o--o| specs : supersedes
```

| Table | What it holds |
|---|---|
| `specs` | The current text of a design document, with type, area, status and version |
| `spec_revisions` | The full text of every version, written when the version is created |
| `spec_links` | The assets, work items and code plans a spec applies to. For a plan, whether it creates, revises or references the spec |
| `spec_events` | What an asset's history shows about its specs. Kept when a spec is unlinked |

## Asset record

What an asset does today, what built it, and proposed changes to that.

```mermaid
erDiagram
  assets ||--o{ asset_capabilities : does
  asset_capabilities ||--o{ asset_capability_deliveries : "built by"
  work_items |o--o{ asset_capability_deliveries : delivered
  code_plans |o--o{ asset_capability_deliveries : through
  specs |o--o{ asset_capability_deliveries : "at a version"
  assets ||--o{ record_proposals : "waiting or decided"
  record_proposals ||--o{ record_proposal_items : about
  assets ||--o{ asset_design_log : "design notes"
```

| Table | What it holds |
|---|---|
| `asset_capabilities` | Core features: title, description, area, when they were last checked against the code and at which commit. Removed ones are kept and marked |
| `asset_capability_deliveries` | What introduced or improved a core feature, one row per delivered work item, with the plan and the spec version. The release is read through the plan |
| `record_proposals` | A change to the record that waits for a person or has been decided, with its evidence, who proposed it and who decided |
| `record_proposal_items` | The delivered work items behind a proposal |
| `asset_design_log` | Design notes: what a change meant for the asset, by a person or an agent |

## Reviews and discussion

```mermaid
erDiagram
  reviews ||--o{ review_participants : asks
  reviews ||--o{ review_decisions : records
  reviews ||--o{ review_deferrals : "put off by"
  reviews |o--o{ comments : collects
  comments ||--o{ comment_mentions : mentions
  comments |o--o{ comments : replies
```

| Table | What it holds |
|---|---|
| `reviews` | A request to approve one version of a spec or plan, and where it stands |
| `review_participants` | Each reviewer, why they were asked, and their current decision |
| `review_decisions` | Every decision as it was recorded, including replaced ones, and whether it came through an agent |
| `review_deferrals` | A person's "not now" for a review, until a time or until the content changes |
| `comments` | Threads on specs, plans, work items, releases and assets. They can point at a passage and note the version it was in |
| `comment_mentions` | Who a comment mentions |

Reviews and comments name their subject by type and id, so those links are not
foreign keys. The code checks them.

## Notifications

| Table | What it holds |
|---|---|
| `notifications` | One row per person per event: read, done or snoozed |
| `notification_channels` | A workspace's email and Slack connections. Secrets are encrypted |
| `notification_rules` | Which events an admin turned on, and where they go. No row means the default |
| `notification_preferences` | A person's email opt-outs |
| `notification_mutes` | Products and assets a person has muted |
| `notification_deliveries` | Outgoing email and Slack messages, with retries |

## Settings, access and activity

| Table | What it holds |
|---|---|
| `org_settings` | Workspace defaults for the review workflow and for decisions made through agents |
| `product_settings` | A product's own choice for the same settings. Empty means the workspace default |
| `integrations` | Connections to outside trackers: provider, encrypted token or environment variable name, and last sync |
| `api_keys` | Keys for the MCP server and the CLI. Only a hash is stored, with the scope: read, review, author or write |
| `sync_log` | Every change people, agents and syncs make. It feeds the activity feed |
| `email_verification_tokens` | Pending email changes and invitations |
| `password_reset_tokens` | Password reset links. Only a hash is stored |
| `ended_sessions` | Sessions signed out before they expired |
