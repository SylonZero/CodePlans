## CodePlans App Spec

> **Status:** how the app works as of **v0.7.31** (2026-12). For how to use
> each part, see the [guides](guides/). For every table, see the
> [database reference](db-diagrams/database-schemas-current.md). The reasoning
> behind the design is in [design-spec-v3](specs/design-spec-v3.md) and the
> other files in `docs/specs/`.

### Overview

CodePlans is a **code change coordination tool** for engineering teams. It organizes work around the hierarchy **Products → Assets → Code Plans → Tasks**, with **Work Items** (features, bugs, UX issues, tech debt) as the demand side linked many-to-many to code plans, per-asset **branch/PR tracking** on plans, **releases** grouping the plans that ship together (with per-asset version stamps and derived release notes), a per-asset **history timeline and design log**, a per-asset **record** (what the asset does today, as core features with the deliveries that built them), a top-level **Asset Atlas** (live system map with health/debt/activity lenses, plus grid/table views), **asset dependencies** with impact analysis, **integrations** that mirror external tracker items into work items, native versioned **specs** linked to assets, work items, and plans, **reviews and comments** pinned to a version, **My Work** and notifications, a **Product Wiki**, and an **MCP server** and **command-line tool** for coding agents and scripts. Users track technical debt, coordinate architectural changes, and measure team velocity. Stack: Next.js 16 (App Router), Drizzle ORM on SQLite or Postgres, Auth.js.

---

### Data Model

#### `users`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| email | text | |
| name | text | |
| avatarUrl | text? | |
| billingTier | `free\|pro\|team\|enterprise` | unused (kept from earlier versions) |
| role | `owner\|admin\|editor\|viewer` | default `viewer` |
| organizationId | text? | FK → organizations (nullable) |
| featureFlags | JSON | unused (kept from earlier versions) |
| passwordHash | text? | bcrypt hash; null until the person sets a password |
| createdAt | timestamp | |

#### `organizations`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| name | text | |
| slug | text | unique |
| ownerId | text | FK → users.id |
| billingTier, productLimit | | unused (kept from earlier versions) |
| createdAt | timestamp | |

#### `organization_members`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| organizationId | text | FK → organizations (cascade delete) |
| userId | text | FK → users (cascade delete) |
| role | `owner\|admin\|editor\|viewer` | default `viewer` |
| invitedBy | text? | FK → users |
| joinedAt | timestamp? | null = pending invitation |
| createdAt | timestamp | |

**Rule:** A member with `joinedAt = null` is a **pending invite** (not yet counted as active member).

#### `products`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| name | text | |
| slug | text | unique |
| description | text | default `''` |
| tags | JSON `string[]` | |
| organizationId | text? | FK → organizations (set null on delete) |
| creatorId | text | FK → users |
| createdAt | timestamp | |

#### `assets`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| productId | text | FK → products (cascade delete) |
| name | text | |
| type | `app\|service\|library\|datastore\|platform` | |
| description | text | |
| tags | JSON `string[]` | |
| health | `healthy\|warning\|critical` | default `healthy` |
| status | `active\|deprecated\|planned` | default `active` |
| techDebtScore | integer? | 0–100 scale |
| repositoryUrl | text? | |
| layer | text? | v0.4.6 — where the asset sits inside its product; free text, taxonomy edge/frontend/backend/domain/data/infra/shared; display default derived from type |
| documentationUrl | text? | |
| metadata | JSON object | extensible |
| createdAt / updatedAt | timestamp | |

#### `asset_dependencies`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| sourceAssetId | text | FK → assets (cascade delete) |
| targetAssetId | text | FK → assets (cascade delete) |
| dependencyType | `depends_on\|integrates_with\|aggregates` | |
| description | text? | |
| createdAt | timestamp | |

**Used by:** the product Dependencies tab (edge CRUD + adjacency view) and plan Impact Analysis (`getImpactedAssets`).

#### Native specs (`specs`, `spec_links`, `spec_events`)

Specs belong to one product. SQLite stores UUIDs as text and timestamps as
integers; PostgreSQL uses UUID, timestamptz, and boolean columns. Both providers
ship additive, journaled `0017_native_specs` Drizzle migrations.

| Table | Fields and constraints |
|---|---|
| `specs` | `id`, `productId` (cascade FK), `title`, GFM `body`, open-string `specType`, optional `area`, `status` (draft/in_review/active/archived/superseded; git imports start in_review), `version` (starts at 1), self-FKs `supersedes` / `supersededBy`, `sourceType` (native/git_import), `sourceUrl`, `authorType`, timestamps |
| `spec_links` | `id`, `specId` (cascade FK), `targetType` (asset/work_item/code_plan), `targetId`, optional `relationshipType` (creates/revises/references for plans), `createdAt`; unique `(specId, targetType, targetId)` |
| `spec_events` | `id`, `specId`, `assetId`, `kind` (spec_linked/spec_updated), title/type snapshots, `fromVersion` / `toVersion`, optional `planId`, `workItemId`, `noteId`, `createdAt` |

The service enforces polymorphic target existence and product ownership.
Native deletion paths clean up target links; unlinking never erases timeline
events. Imported root specs have a partial unique index on product/source URL.
A superseding document retains provenance without preventing import reruns.
`asset_capability_deliveries.specId` (nullable FK) and `specVersion`
(nullable integer) pin the spec version each delivery confirmed.
`specDeliveries` (`lib/db/review-state.ts`) is the only definition of a spec's
delivery: state from plans linked `creates`/`revises`, version from these rows.

`lib/db/specs.ts` implements product-scoped create/get/list/update/supersede/
link/unlink operations. Updates increment the version, with an optional
`expectedVersion` check to reject stale edits. Supersession creates a new v1
draft with the old associations, marks the old document read-only, and keeps
its delivery receipts intact. Only a change to the title or body makes a new
version; status, type and area change in place. `spec_revisions` keeps the full
text of every version, for reading and comparing.

Legacy `code_plans.specUrl` and `work_items.specUrl` remain readable citations;
native forms and MCP no longer write them. `scripts/migrate-specs.ts` imports
them with product-scoped deduplication, and imported specs start in review. It defaults to dry-run
and never overwrites later native content on reruns. See the
[migration commands and PostgreSQL verifier](guides/using-specs.md#migrating-existing-urls).

#### `code_plans`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| title | text | |
| description | text | |
| productId | text | FK → products (cascade delete) |
| type | `refactor\|feature\|improvement\|bugfix` | |
| status | `draft\|active\|completed\|cancelled` | default `draft` |
| tags | JSON `string[]` | |
| targetAssetIds | JSON `string[]` | asset IDs this plan affects |
| startDate / endDate / deadline | text? | ISO date strings |
| creatorId | text | FK → users |
| assigneeIds | JSON `string[]` | user IDs |
| createdAt / updatedAt | timestamp | |

#### `tasks`
| Field | Type | Notes |
|---|---|---|
| id | text (UUID) | PK |
| codePlanId | text? | FK → code_plans (cascade delete). Owner of plan-level tasks |
| workItemId | text? | FK → work_items (cascade delete). Owner of the steps that build a work item |
| position | real? | Fractional order within the owner; null sorts after positioned tasks, by title (`lib/task-order.ts`) |
| assetId | text? | FK → assets (set null on delete) |
| title | text | |
| description | text | |
| status | `not_started\|in_progress\|done` | default `not_started` |
| priority | `low\|medium\|high\|critical` | default `medium` |
| tags | JSON `string[]` | |
| assigneeId | text? | FK → users (set null on delete) |
| percentComplete | integer? | 0–100, meaningful while in_progress (slider in the task panel) |
| startDate / endDate | date? | scheduling window (for future PM-tool syncs) |
| estimatedEffort | integer? | hours |
| actualEffort | integer? | hours |
| createdAt / updatedAt | timestamp | |

**Ownership:** exactly one of `codePlanId` and `workItemId` is set (check constraint `tasks_one_owner`). A plan shows its own tasks and those of its linked work items, so queries ask `lib/db/plan-tasks.ts` which tasks a plan shows instead of filtering on `codePlanId`. A work item's tasks have one status wherever the item is linked; unlinking or deleting a plan leaves them on the item. A plan's progress leaves out unfinished tasks of a linked item that is resolved or won't do. Tasks mirrored from a tracker always belong to a plan.

#### v3 foundation tables (see design-spec-v3 §5 for full field tables)

| Table | Purpose |
|---|---|
| `work_items` | Demand side: `type` feature/bug/enhancement/ux/tech_debt, `status` open/planned/in_progress/resolved/wont_do, `severity`, optional `assetId` + free-text `area`, one-level `parentId`, plus provenance columns |
| `work_item_code_plans` | Many-to-many work item ↔ plan links (unique pair) |
| `code_plan_assets` | Source of truth for plan targets; per-asset `branch`, `prUrl`, `prStatus` (none/draft/open/merged/closed), `notes` (unique plan+asset) |
| `integrations` | Org-scoped connections: `provider`, credential = `token_encrypted` (AES-256-GCM, key from AUTH_SECRET — preferred) or `authRef` env-var name, `config` (repo, target productId, status/type maps), `status`, `lastSyncAt`, `syncResumeFrom` (set while a sync that stopped at its limit has more to read), `lastError` |
| `sync_log` | Item-level events (native mutations + sync runs); drives the activity feed |
| `api_keys` | MCP access: per-user hashed `cpk_` tokens (`keyHash` sha256, `keyPrefix` for display, `scope` read/review/author/write, soft revoke) |

Provenance columns (`source` default `native`, `connectionId`, `externalId/Key/Url`, `externalData`, `externalDeleted`, `syncedAt`) exist on `work_items`, `code_plans`, `tasks`, and `releases`, with a unique index on `(connection_id, external_id)`.

External intake (phase 1 of the *External Intake & Triage* spec): `work_items`
carries `origin` (`internal` | `external`), `triage_state` (`untriaged` |
`accepted` | `needs_info` | `declined`; null for internal items),
`decline_reason`, `triage_note`, and `triaged_by_id/kind/at`. External items
without a connection stay `source = native` (the team owns their fields). Their
`external_key` is unique per product among connection-less items, which makes
`import_work_items` / `import_github_issues` idempotent: re-imports refresh
only `external_data` (state, labels, author, created date) and the URL.
Declining requires a reason and a note and sets `wont_do` on native items;
mirrored items keep their tracker-owned status. Logic lives in
`lib/db/intake.ts`.

The intake migration (sqlite `0032`, pg `0033`) turned already-imported items
into reports:
- tracker-synced items, and items with an external key, became external;
- items linked to a plan or spec while active, or already planned, in
  progress or resolved, became `accepted`;
- `wont_do` items became `declined`;
- the rest became `untriaged`.

Each migration decision has a note and `triaged_by_kind = system`. New syncs
create untriaged reports.

How sync keeps provenance straight:

- **Scope on every row.** GitHub and GitLab ids are issue numbers, unique only
  within one repo. Every mirrored work item and task records
  `externalData.scope` (`owner/repo`, prefixed with the host for self-hosted
  GitLab). A connection's repo/project can't be changed once it mirrors
  anything: `updateIntegration` throws `IntegrationScopeChangeError`, so the
  user adds a new connection instead. Edits merge into `config`, keeping
  `statusMap`/`typeLabelMap`.
- **Reconnects adopt orphans.** Deleting a connection sets `connection_id` to
  null on its items. When a later sync finds no row for
  `(connection, external id)`, it adopts an orphan with the same `source` and
  `external_url` in the target product (tasks: in the same plan), logging
  `relinked`, instead of inserting a duplicate.
- **Large repositories.** A GitHub or GitLab sync stops after 10 requests of
  100 results, least recently updated first (`lib/integrations/paging.ts`), or
  later if a whole page shares one update time. When it stops, the last result's update time is saved in
  `integrations.sync_resume_from` and the next sync reads from it instead of
  `last_sync_at`.
- **Deleted upstream.** Incremental syncs can't see deletions, so once a day
  per connection (`integrations.last_reconciled_at`) sync calls the
  connector's `listAllIds`. Missing items get `external_deleted = true`
  (`external_deleted` in `sync_log`); items that reappear are cleared
  (`external_restored`). The check is skipped when the listing can't be
  complete (GitHub/GitLab over 5,000 issues), fails, or is empty while items
  exist. Linear's listing includes archived issues, because Linear archives
  completed ones automatically. `assets` gained `repo_path` for monorepo folders and a freeform `notes` markdown doc. The `code_plans.target_asset_ids` / `assignee_ids` arrays were **dropped in v0.3.0** (join tables are authoritative). `code_plan_assignees` was **dropped in v0.3.22** — plan assignees are derived from `tasks.assigneeId`. Asset owners (routing/visibility, not an ACL) live in `asset_owners` (v0.3.24).

#### v0.4.x tables (see releases-and-asset-history-spec §5 for full field tables)

| Table | Purpose |
|---|---|
| `releases` | Delivery grouping above plans: `status` planned/in_progress/shipped/abandoned (explicit — shipping is a human act), `shippedAt`, tags, provenance columns. `code_plans.releaseId` (nullable, set-null) attaches a plan to at most one release |
| `release_assets` | Per-asset version stamp: `version`, `notes` (unique release+asset). Shipped releases' stamps become version tick marks in asset history |
| `asset_design_log` | Curated design notes per asset: markdown `body`, optional `releaseId`/`codePlanId` anchors, `authorKind` user/agent + `authorId` |
| `asset_capabilities` | (v0.4.4, asset-record-spec §5.1) Capability claims with receipts: `status` active/removed (tombstones, never deletes), `source` graduated/reconciled, `verifiedAt`, `removedAt`. The origin and source-spec columns are the old single receipt: still written so a rollback is safe, no longer read |
| `asset_capability_deliveries` | What built a capability, one row per delivered work item: `kind` introduced/improved, one-line `summary`, `workItemId` (partial-unique: an item backs at most one capability), `codePlanId`, `specId` + `specVersion` (all FKs set-null) and `originSummary` text that survives FK nulling. Cascades with the capability. The release and version are read through the plan |
| `record_proposals` | (v0.7.26) A change to an asset's record waiting for, or decided by, a person: `kind` add/improve/update/remove/verify/no_change, `status` pending/accepted/rejected, the proposed text, `evidence` (note, files, commit), the capability and its `revision` when filed, plan and spec, who proposed and decided it and through what (`channel`). Accepting writes the capability, its deliveries and the decision in one transaction |
| `record_proposal_items` | The delivered work items behind a proposal, in order (the first one introduced a new capability). An accepted `no_change` is how an item is marked as looked at |

---

### Access Control Rules

**Product visibility** (single source of truth: `productAccessWhere` in `lib/db/queries.ts`, backed by `lib/db/product-access.ts`):
- Products the user created **OR** products belonging to any org where the user has a joined `organization_members` row. `users.organizationId` is only a "current org" pointer and is not consulted for access.
- Org products may set **Limit visibility to selected members** (`products.accessRestricted`). When enabled, only members with a row in `product_access_grants`, plus org owners/admins and the product creator, can see the product (UI and MCP). Turning restriction on seeds grants for every current workspace member so behavior stays unchanged until someone is removed from the list.
- People are chosen by the same rule, through `productViewerIds`: who can be mentioned, assigned, made an owner or asked to review (`getProductAudience`), and who is notified. `publish()` drops any recipient who can't see the product, whatever their tie to it. Notifications stored before someone lost access are hidden, not deleted, and return if access does.
- Archived products are left out of the product switcher, and a saved product scope that points at a hidden or archived product falls back to all products (`lib/product-scope.ts`).
- Removing a member from the workspace revokes all of their MCP API keys and clears their product access grants for that org.
- A boot hook (`instrumentation.ts` → `lib/db/bootstrap.ts`) creates the workspace org from the first user and adopts org-less products; signup auto-joins new users as editors.
- Mirrored work items (`source ≠ native`): mirrored fields (title/description/status/tags) are rejected by the mutation layer — only native annotations (asset, area, severity) are locally editable.

**Writing** (`lib/db/authz.ts`). Server actions and MCP tools check before they
call the mutation layer:

| To do this | You need |
|---|---|
| Change work inside a product: assets, work items, plans, tasks, specs, releases, record | Owner, admin or editor in the workspace, and access to the product (`assertCanWrite`). Archived products are read-only |
| Create a product | Editor or above |
| Edit a product's name, description or tags | Owner or admin, or its creator (`canEditProduct`) |
| Archive or restore a product, or delete a plan or release | Owner or admin, or its creator |
| Delete a work item | Owner or admin, or its creator, reporter or owner |
| Delete a task | Owner or admin, or its creator or assignee |
| Archive or restore an asset | Owner or admin, or its creator or code owner |
| Change an asset's code owners | Owner or admin, or the product's engineering manager |
| Manage members, integrations and workspace settings | Owner or admin (`isOrgAdmin`) |

Viewers can read, but not change anything. Something you can't open is
reported as not found.

**Responsibilities** (engineering manager, architect, code owner) decide who
reviews and who is told. They don't grant permission, apart from code owners
above.

**API keys** act as the person who made them, within a scope: `read`, `review`
(decide reviews and comment), `author` (create and edit, never delete, activate,
ship or approve) or `write`. `lib/mcp/tool-scopes.ts` says which tools each
scope may call.

**Team members:** Only members with `joinedAt IS NOT NULL` are treated as active. Pending invites are invisible in the team list and memberCount.

---

### Query API

| Function | Returns | Key behavior |
|---|---|---|
| `getDashboardStats(userId, productId?)` | `DashboardStats` | Org-aware product scope, optionally narrowed to one product; velocity = tasksThisWeek (rolling 7 days, done status) |
| `getProducts(userId, productId?)` | `Product[]` | Org-aware, optionally narrowed; includes `assetCount` + `activePlanCount` via correlated subqueries |
| `getProduct(slug, userId)` | `Product & { assets }` \| `null` | Org-aware; assets ordered by createdAt desc; `dependencies` always `[]` |
| `getCodePlans(userId, filters?)` | `CodePlan[]` | Org-aware; filters: `productId`, `status`, `type`; includes `taskCount`, `completedTaskCount`, `progress`, `productName` |
| `getCodePlan(id, userId)` | `CodePlanDetail` \| `null` | Org-scope guarded; includes full `tasks[]` (the plan's own first, then each linked work item's), `workItemGroups[]` (the linked items in link order, for grouping), `unplannedWorkItemCount` (open linked items with no tasks), `assignees[]`, `targetAssets[]`, `planAssets[]` (per-asset branch/PR); `progress` = % done |
| `getTasks(userId, filters?)` | `TaskWithContext[]` | Org-aware; filters: `planId` (the plan's own tasks and its work items'), `workItemId` (in task order), `assigneeId`, `status`; includes `planId`, `planTitle` and `planStatus` of the plan each task is seen through (null for an item in no plan), `workItemTitle`, `assetName`, `assigneeName` |
| `getWorkItems(userId, filters?)` | `WorkItemWithContext[]` | Org-aware; filters: `productId`, `assetId`, `type`, `status`, `planId`; includes product/asset names, `linkedPlans[]`, `taskCount` and `completedTaskCount` |
| `getWorkItem(id, userId)` | `WorkItemWithContext` \| `null` | Org-scope guarded |
| `getAssetOptions(userId)` | `{id,name,productId}[]` | Flat asset list across accessible products (dropdowns) |
| `getProductDependencyEdges(productId)` | `DependencyEdge[]` | All edges whose source asset is in the product |
| `getImpactedAssets(planId)` | `ImpactedAsset[]` | Dependents of the plan's target assets, excluding targets |
| `getAnalytics(userId, productId?)` | `AnalyticsData` | Velocity by week, tasks by plan type, effort by month, debt by product, cycle time, estimation accuracy, computed insights |
| `getActivityFeed(userId, limit?)` | `ActivityItem[]` | sync_log rows for the user's orgs mapped to feed entries |
| `getIntegrations(orgId)` | `IntegrationSummary[]` | Connections + mirrored-item counts |
| `getOrganization(id)` | `Organization & { memberCount }` \| `null` | memberCount = joined members only |
| `getTeamMembers(orgId)` | `TeamMember[]` | Joined members only; includes nested `user` object |
| `getAssetDetail(id, userId)` | `AssetDetail` \| `null` | Org-scope guarded; owners, derived debt score, plans with per-asset PR context, dependency edges both directions |
| `getAssetHistory(assetId, userId)` | `AssetHistoryEntry[]` \| `null` | Org-scope guarded; composed timeline: release stamps (shipped only), completed plans, resolved items, debt movement, design notes; plan completion time prefers sync_log event |
| `getReleases(userId, filters?)` | `ReleaseListRow[]` | Org-aware; filters: `productId`, `status`; asset/version chips + plan counts + deduped derived work-item counts |
| `getRelease(id, userId)` | `ReleaseDetail` \| `null` | Org-scope guarded; assets & versions, attached plans with progress, derived work items, per-asset PR chips |
| `getSuggestedReleaseAssets(releaseId)` | `ReleaseAssetChip[]` | Assets targeted by attached plans but not yet stamped on the release |
| `getAssetRecord(assetId, userId)` | `AssetRecord` \| `null` | Org-scope guarded; capabilities (incl. tombstones) with their `deliveries`, active specs with `deliveryState` and this asset's delivered version from `specDeliveries`, derived known issues (open bug/ux) & debt register (open tech_debt), `candidates` (resolved feature/enhancement nobody has decided on) and `pendingProposalCount` |
| `getRecordCapture(workItemIds)` | `RecordCapture` | (`lib/db/record-proposals.ts`) What the complete, ship and Record tab pickers need: undecided items with linked specs and any pending proposal, and the active capabilities per asset |
| `listRecordProposals(assetIds, status?)` | `RecordProposal[]` | With current capability text, items, evidence and the decision |
| `getAssetInventory(userId, filters?)` | `AssetInventory` | Org-aware; optional `productId` scope. Every visible asset with effective debt score, open item/debt counts, active plan targets, capability count, latest shipped version stamp, owners — plus the dependency edges among them (edges leaving the scope are dropped) |

---

### Mutation API

These functions trust their caller. Under "Auth check", *caller* means the server
action or MCP tool checks first, as described under Access Control Rules.

| Function | Auth check | Notes |
|---|---|---|
| `createProduct(data, userId)` | caller | Returns full product row |
| `updateProduct(id, data, userId)` | creator or org owner/admin | Returns null if not found/unauthorized |
| `archiveProduct(id)` / `restoreProduct(id)` | caller | Reversible; nothing under the product is touched |
| `createAsset(data)` | caller | Default health=healthy, status=active |
| `updateAsset(id, data)` | caller | Bumps `updatedAt` |
| `archiveAsset(id, reason?)` / `restoreAsset(id)` | caller | Reversible; plans, history and the record keep their references |
| `createCodePlan(data, userId)` | caller | Forces `status='draft'` |
| `updateCodePlan(id, data)` | caller | Bumps `updatedAt` |
| `deleteCodePlan(id, actorId)` | caller | Returns `{ id }` or null |
| `createTask(data)` | caller | Needs exactly one of `codePlanId`, `workItemId`; default status=not_started; goes to the end of its owner's list, or after `afterTaskId` (null: first) |
| `planWorkItem(workItemId, tasks, actor)` | caller | Adds an ordered list of tasks to a work item in one step; a title the item already has is skipped, so a re-run adds nothing twice |
| `updateTask(id, data)` | caller | Bumps `updatedAt`. Starting the first task of a native open or planned work item moves the item to in_progress; finishing the last one never resolves it |
| `updateTaskStatus(id, status)` | caller | Narrow update, bumps `updatedAt` |
| `deleteTask(id)` | caller | Returns `{ id }` or null |
| `moveTask(id, owner)` | caller | Gives the task another owner (plan or work item), at the end of its list; mirrored tasks stay on a plan |
| `moveTaskAfter(id, afterTaskId)` | caller | Reorders within the owner (null: first); leaves `updatedAt` alone |
| `reorderTasks(owner, taskIds)` | caller | Sets the owner's task order; unlisted tasks follow |
| `createRelease(data, userId)` | caller | Forces `status='planned'` |
| `updateRelease(id, data)` | caller | Status → `shipped` sets `shippedAt`; any other status clears it |
| `deleteRelease(id)` | caller | Plans are detached (FK set null), never deleted |
| `attachPlanToRelease` / `detachPlanFromRelease` | caller | Sets/clears `code_plans.releaseId` |
| `setReleaseAsset(releaseId, assetId, data?)` | caller | Upserts the per-asset version stamp |
| `removeReleaseAsset(releaseId, assetId)` | caller | Returns `{ id }` or null |
| `createDesignNote(data)` / `updateDesignNote` / `deleteDesignNote` | caller | `authorKind` defaults `user`; MCP sets `agent`; creation can atomically revise a spec using `revisesSpecId`, `revisedSpecBody`, and optional `expectedSpecVersion` |
| `graduateWorkItem(workItemId, sourceSpecId?, actor?, { sourceSpecVersion, capabilityId, summary }?)` | caller | Validates resolved + feature/enhancement + has asset; idempotent per work item; creates a capability with an `introduced` delivery, or with `capabilityId` adds an `improved` one to an active capability on the same asset; names the linked plan completed last (else an active or draft one, never a cancelled one); pins the linked spec version (explicit choice required for multiple specs); retries preserve the original receipt |
| `moveAsset(assetId, targetProductId)` | at caller layer (both products) | (v0.4.6) Blocked while specs on the asset or its work items would cross product boundaries, or while draft/active plans target the asset (returns `blockingPlans`); work items follow the asset; history (stamps, completed-plan links, capabilities, design log) untouched; no-op if already there |
| `proposeRecordChanges` / `recordDecidedChanges` / `decideRecordProposals` | asset access at caller layer | (`lib/db/record-proposals.ts`) File proposals, apply a person's direct choices, and accept or reject proposals. Per-change results; a repeat is recognised, and accepting a proposal whose capability changed since returns `changed` with the current text |
| `refreshReceipts({ releaseId } \| { codePlanId })` | caller | (`lib/db/capability-deliveries.ts`) Rewrites `originSummary` when a plan joins or leaves a release, or a release ships, is renamed or restamped; not on release deletion, so the text still names it |
| `updateCapability(id, data)` | caller | Edits title/description/area; lineage untouched |
| `removeCapability(id, reason?)` | caller | Tombstone: `status='removed'` + `removedAt`; reason appended to description as `**Removed:**` |

---

### Wiki attribution

`0018_wiki_attribution` adds nullable `createdById`, `createdByKind`,
`updatedById`, and `updatedByKind` to assets, specs, code plans, work items,
releases, design notes, and capabilities in both Drizzle schemas. User FKs use
SET NULL. Authenticated UI/MCP callers pass actor metadata alongside the same
row write; MCP actors are labelled agent. Unknown actors clear last-editor
metadata. Existing creator/reporter/author fields remain available as historical
fallbacks; owner assignments are never used as authorship.

### Views / Routes

#### `/wiki` and `/wiki/[slug]` — Product Wiki

An authenticated route group outside AppShell provides full-window reading,
entered from the main navigation in a new tab. Product selection is URL-scoped.
The home page is a map of the product's assets in layers (`@xyflow/react`), an
asset page puts core features between its neighbours above a work register, and
a core feature or topic page shows what is next and how it got here. What those
pages show is worked out in `lib/wiki/atlas.ts` (pure functions over the data
`lib/db/wiki.ts` loads). `⌘K` opens a search palette (`cmdk`). Canonical
readers cover specs, plans, work items, notes, and releases.
Search includes scoped ranking, excerpts, and pagination; filters cover asset,
kind, status, area, date, and review/archive state. Layer navigation, dependency
links, GFM section anchors, source-relative links, delivery receipts, and grouped
history complete the reading experience. See [the wiki guide](guides/product-wiki.md)
for metadata semantics, URL shapes, implementation limits, and upgrade steps.

#### Auth Routes (`/(auth)`)
Centered layout with no sidebar.

| Route | Status | Notes |
|---|---|---|
| `/setup` | Wired | First run: creates the owner with the code from the server log |
| `/login` | Wired | Email+password form → `signIn` server action |
| `/signup` | Wired | Email+password+name → `signUp`; depends on `REGISTRATION` |
| `/accept-invite` | Wired | Sets a password for an invited account |
| `/forgot-password`, `/reset-password` | Wired | Emails a link that works once, for an hour |

Signing in and signing up redirect to `/`.

---

#### Dashboard Layout (`/(dashboard)`)
All routes share `AppShell`: 64px top header + 256px sidebar. Sidebar contains:
- Product switcher dropdown — **wired**: "All Products" + per-product options; selection persisted in a cookie (`lib/product-scope-cookie.ts`) and scopes the pages below. Lists only products you can open
- Primary nav: Dashboard, My Work, Products, Assets, Work Items, Specs, Code Plans, Releases, Wiki (new tab), Analytics
- Secondary nav: Team, Integrations, Settings
- Org/user footer: org name, links to Team/Settings

**Header:** Global search (`components/search-palette.tsx`): `/` or Cmd/Ctrl+K opens a palette that searches as you type via `GET /api/search`, grouped by type; "See all results" opens `/search?q=` with per-type tabs, counts and paging. Search (`lib/db/search.ts`) covers products, assets, code plans, tasks, work items, specs and releases in every product the user can see (`productAccessWhere`; archived products and assets excluded): every word must appear, case-insensitively, in the title, text or external key, title matches rank first, then most recent. Plain `lower() like`, so it runs the same on SQLite and Postgres with no index. Agents get the same search as the `search` MCP tool. Also: a bell with unread notifications, and a user menu with sign out.

---

#### `/` — Dashboard
| Component | Data source | Status |
|---|---|---|
| Greeting (time-based) | user profile | Wired |
| `StatCards` (4 cards) | `getDashboardStats` | Wired — real data |
| `VelocityChart` | `getAnalytics` | Wired — tasks completed vs created per week (8 weeks) |
| `PlansOverview` | `getCodePlans` | Wired — renders plan list |
| `ActivityFeed` | `getActivityFeed` | Wired — renders sync_log events (native mutations + sync runs) |

---

#### `/my-work` — My Work
An inbox built from responsibilities, in three bands: **Needs you** (reviews to
give, feedback to address, mentions, triage, record proposals, missing evidence,
overdue tasks), **In flight** (your tasks by plan, plans you own, specs you are
writing) and **Watching** (changes to what you are responsible for). **View as**
switches between Developer, Code owner, Architect and Eng manager. Queries live
in `lib/db/my-work.ts`; agents read the same through `get_my_work` and
`get_review_queue`. See [the My Work guide](guides/my-work.md).

#### `/products` — Products List
- Grid of product cards with name, description (truncated), tags (max 3 shown), asset count, active plan count
- "New Product" button and "Add Product" card open the quick-create modal (`ProductCreateDialog`, also reachable from the sidebar switcher) → `createProductAction`
- Card dropdown: View Details, Edit Product (edit side panel → `updateProductAction`), Archive (confirm by typing its name)

---

#### `/products/[slug]` — Product Detail
Tabs: **Assets**, **Description** (rendered markdown, edited in place), **Code Plans**, **Dependencies** and **People & reviews** (responsibilities, the review workflow, and limiting the product to selected members).

**Assets tab** (`assets-section.tsx`):
- Assets grouped by type (app, service, library, datastore, platform)
- Each card shows: name, type label, health status with color-coded icon, description, tags, tech debt score bar (if present)
- Asset card click → **auto-save editor panel** (all fields incl. health + tech debt score; selects commit on change, inputs on blur) → `updateAssetAction`; archive with confirm
- "Add Asset" button → create side panel → `createAssetAction`
- "Settings" button → product edit side panel (`product-edit-panel.tsx`)

**Plans tab:**
- Lists plans for this product: title (link to plan detail), description, status badge, task progress
- "Create Plan" button → plan create side panel (product preselected) → `createCodePlanAction`

**Dependencies tab** (`dependencies-section.tsx`):
- Add-edge form (source, type, target, description) → `addAssetDependencyAction`
- Adjacency view grouped by source asset with per-edge remove

---

#### `/assets` — Asset Atlas (v0.4.5; future phases in `docs/specs/asset-atlas-spec.md`)
Top-level inventory of every visible asset (respects the global product scope + `?product=`), with a stats strip (totals, health breakdown, open debt, active plan targets), search (name/tag), and type/health filters. Three views:
- **Map** (default) — a system map drawn live from the inventory: columns are **products or layers** (v0.4.6 toggle; auto-defaults to Layer columns when a single product is in scope, since the product axis degenerates to one column), assets as nodes (type icon, name, shipped-version chip), `asset_dependencies` edges as curves (line style per dependency type: solid depends_on, dashed integrates_with, dotted aggregates, arrowheads at the target). Layer columns order by the taxonomy (edge → frontend → backend → domain → data → infra → shared, unknown layers appended); in Layer mode with multi-product scope, node sublabels show the product. **Lenses** recolor node accents and detail lines by Health, Debt (effective score thresholds 25/50), or Activity (active plan targets). Hovering an asset highlights its edges and neighbors and dims the rest (blast radius); click navigates to the asset. Hand-rolled deterministic layout (barycenter-ordered columns) — HTML nodes over an SVG underlay, no graph library.
- **Grid** — cards: type icon, product, health dot, version chip, active plans / open debt / core feature counts, debt-score bar, owners.
- **Table** — sortable by name/product/debt/active plans/last shipped.

#### `/assets/[id]` — Asset Detail (v0.3.25)
Header (type/health badges, current version chip from latest shipped release, repo/docs links, owners), summary cards (tech debt score with derived-vs-manual note, open work items, plan count), and tabs (v0.4.4 moved the auto-save description + notes cards into a default **Overview** tab so every tab's content starts above the fold):
- **Overview** (default) — auto-save description + notes (ideation doc) cards
- **Specs** — native spec picker/creator and linked documents with type, area, status, and version; opens the shared spec editor.
- **Work Items / Tech Debt / Code Plans / Dependencies** — the asset's slices of the existing views (plans with per-asset branch/PR chips)
- **History** — reverse-chronological timeline projected from existing rows: shipped releases as version tick marks (with a sticky version ladder), completed plans, resolved work items, debt movement, spec link/update snapshots, and design-log entries (expandable markdown, agent badge for MCP-authored notes, "via plan" anchor chips). Filter chips per entry kind. "Add design note" side panel with optional release/plan anchors and (flagged) AI draft-from-plan.
- **Record** (v0.4.4) — the asset's current-state register: a candidates banner ("N resolved features can join this asset's record" with a dialog asking whether the item is new or improves an existing core feature, and which spec it delivered when several are linked), **Core features** list (delivery count and latest release, verification freshness dot, expandable markdown and deliveries, edit dialog, remove-with-reason dialog), derived **Known issues** (open bug/ux) and **Debt register** (open tech_debt) cards, and a struck-through **Previously** card for tombstoned capabilities. **Proposed changes** sit above Core features, with the current and proposed text, evidence, and Accept, Edit and Reject. A core feature shows when it was last checked against the code, and at which commit. A separate specs section shows draft/active intent with the current version and one delivery line ("Delivered, version not recorded" when no delivery names a version).

#### `/specs` — Specs
Every spec in scope with its type, status, version, review state and open
discussions, split into current, in review and archived. **New Spec** opens the
editor.

#### `/specs/[id]` — Native Spec
Product-authorized reader and TipTap editor with type/area/review metadata,
version, status, associations, and provenance. An action bar shows where the
spec stands and what can happen next. Any two versions can be compared, and
comments attach to a selected passage. Version checks reject stale
saves. Superseded specs are read-only and link to their replacement. Native
spec panels also appear on plan detail and work-item side panels; new-plan and
new-work-item forms offer a picker/creator.

All Markdown readers share `MarkdownContent` with GFM and soft-line-break
support. The shared document CSS supplies paragraphs, headings, lists, task
lists, strikethrough, and fenced code; wide tables/code scroll inside narrow
panels. TipTap uses matching typography and break handling. Raw HTML execution
is disabled.

#### `/releases` & `/releases/[id]` — Releases (v0.4.1)
List: status tabs (All / In Progress / Shipped), rows with asset+version chips, plan counts, derived work-item type dots; create side panel. Detail mirrors plan-detail layout (v0.4.4: description moved into a default **Overview** tab — it is the release notes; empty state points at Draft release notes when AI is enabled):
- **Assets & Versions** — one row per `release_assets` entry with inline version/note editing, per-asset PR chips rolled up from attached plans, and a suggestion banner for plan-targeted assets missing from the release
- **Plans** — attach/detach (a "ships in" picker also exists on plan detail); **Work Items** — derived through attached plans, grouped Features / Bugs & UX / Tech Debt (the release-notes structure)
- **Mark Shipped** confirm lists unversioned assets; shipped/abandoned releases render read-only. "Draft release notes" (flagged AI) opens an editable dialog; saving writes the description explicitly.

#### `/plans` — Code Plans List
Client component (`PlansClient`) with:
- Summary stats: Active / Draft / Completed counts
- Tab filter: All / Active / Draft / Completed (client-side)
- Product dropdown filter (client-side)
- Plan cards: title (link to detail), type badge, status badge, product name, deadline, assignee count, progress bar, tags
- "New Plan" button → plan create side panel (`plan-create-panel.tsx`; preselects the scoped product) → `createCodePlanAction`

---

#### `/plans/[id]` — Plan Detail
- Breadcrumb: Code Plans → plan title
- Header: title, type badge, status badge, description, product link, date range, deadline
- Action buttons (`plan-actions.tsx`): Edit (side panel → `updateCodePlanAction`), "Activate Plan" (draft only → `activatePlanAction`; first lists open linked work items with no tasks and lets the person activate anyway, while the MCP `activate_plan` refuses unless `allowUnplannedWorkItems` is set), "Mark Complete" (active only → `completePlanAction`), Delete → `deleteCodePlanAction`
- **Link Milestone** (`plan-sync-dialog.tsx`): binds the plan to a GitHub milestone via an org connection; milestone issues mirror as read-only plan tasks (mixed with native tasks); Unlink converts mirrored tasks to native. Sync also refreshes `code_plan_assets.prStatus` for PR URLs in the connection's repo
- Stats row: Overall Progress (% + progress bar + task count, over the plan's own tasks and its work items'; says when open linked items have no tasks yet), Target Assets (count + names), Assignees (avatars)
- Tags row
- Tabs (v0.4.4: the long-form description + linked spec moved into a default **Overview** tab — the spec anchors the work, and every tab's content starts above the fold): **Overview** (clamped markdown description via `plan-description-card.tsx`, linked design spec via `SpecCard`, empty-state prompt when neither exists) / Tasks / Assets & PRs / Impact / Work Items / Discussion. A review panel shows who must approve the current revision; in a gated product nothing starts without it
- **Target Assets & PRs** (`plan-assets-section.tsx`): per-asset rows with branch, PR link, PR status badge; inline edit form; add/remove target assets → plan-asset actions
- **Impact Analysis**: assets depending on the plan's targets (via `asset_dependencies`), with dependency path and health badges
- **Linked Work Items**: items linked via `work_item_code_plans` with type/status badges, and their task counts. Linking an item means this plan delivers it: its tasks join the plan's list and progress. Leave follow-ups unlinked
- Tasks section (`plan-tasks-section.tsx`): **list view by default**, grouped (`lib/task-groups.ts`): the plan's own tasks first, then each linked work item with its type, status and "n of m done", or "Not planned yet" when it has no tasks. Groups fold (resolved and won't-fix items start folded), each has an Add row (title + Enter), and tasks are **reordered by hand** inside their group by dragging the handle or with the arrow keys on it; `get_code_plan` returns the same order. New tasks go to the end. Selection checkboxes with a bulk bar (status/priority/assignee/**move to** this plan, one of its work items or another plan); a board toggle, where a card names its work item; wrapped titles with in-progress % shown; board = 3-column kanban by status
  - Done column capped at 5 shown (board view)
  - "Add Task" button → task create form, with a "Part of" choice of this plan or a linked work item → `createTaskAction`
  - Task cards: title (strikethrough if done), priority badge, effort hours

---

#### Task panel
Each task belongs to one code plan or one work item; there is no global Tasks page. `/tasks?task=<id>` (old links, notification emails) redirects to `/plans/<planId>?task=<id>`, or to `/work-items?item=<id>&task=<id>` when the task's work item is in no plan, and plain `/tasks` to `/plans`.

**Task panel** (`plans/[id]/task-panel.tsx`, Sheet-based, deep-linkable on the plan page and in the work item panel via `?task=<id>`; My Work and task notifications link there):
- **Auto-save editor** (no view/edit split): status/priority/assignee selects commit on change, text/effort fields on blur, toast confirm → `updateTaskAction`; delete → `deleteTaskAction`; mirrored tasks disable tracker-owned fields. The description uses the shared markdown rich text editor (same as plans and work items, also in the plan page's Add task dialog); mirrored tasks show it rendered, read-only

---

#### `/work-items` — Work Items
Client component (`WorkItemsClient`) with:
- Stats: Open Items / In Progress / Resolved / Open Tech Debt
- Status tabs (All/Open/Planned/In Progress/Resolved); type, asset, area, **severity** (multi-select) and **tag** (searchable, any-of) filters; source/triage filter when external items exist; view toggle: **List** / **Debt Register**
- Severity, tags and sort live in the URL (`?severity=high,critical&tags=cuda&sort=severity&dir=asc`, logic in `lib/work-item-list.ts`), so a filtered list can be shared; active filters show as removable chips
- List: table with title (+ triage badge, mirrored-source icon, up to three clickable `#tag` chips), type/severity badges, asset + area, linked plan links, status badge with "n of m tasks", created and updated; **Severity, Created and Updated headers sort** (descending → ascending → off) — paginated at 25/50/100 rows (remembered per viewer; resets on filter change)
- Debt Register: open `tech_debt` items grouped by asset with critical/high rollups
- Deep-linkable panel (`?item=<id>`, also reachable at `/work-items/<id>`; opening and closing keeps the list's filters); tags in the panel link to the list filtered by that tag. **Auto-save editor** (selects commit on change, inputs on blur, toast confirm) — no view/edit mode split; a **Tasks** section (`work-item-tasks.tsx`) to add, reorder and open the item's tasks, whether or not it is in a plan; link/unlink to plans; deleting an item deletes its tasks, and the confirmation gives the count; mirrored items disable tracker-owned fields (mutations also reject mirrored-field writes)

#### Route aliases and 404
`next.config.mjs` redirects `/code-plans[/…]` → `/plans[/…]`, and `/work-items/<id>` → `/work-items?item=<id>`. (`/search` used to redirect to the wiki's search; it is now the global search page, which links to the wiki's document search.) Unknown routes render `app/not-found.tsx`, a branded page linking the main sections.

#### `/integrations` — Integrations
Client component (`IntegrationsClient`) with:
- Connection cards: provider icon, name, repo, mirrored count, last sync, status badge, surfaced `lastError`
- "Sync now" → `syncIntegrationAction` (runs the pull-only sync engine; shows created/updated/unchanged, and whether there is more to import)
- "New Connection" dialog: provider select (GitHub / GitLab / Jira / Asana / Linear), name, provider scope (repo, project path, Jira project key + site URL, Asana project GID, Linear team key), target product, and the credential — paste a token (stored encrypted) or name a server env var → `createIntegrationAction`. Cards show credential status (token stored / env ✓ / env missing ⚠) and an edit dialog (rename, re-scope, re-target, replace token — blank keeps current)
- Delete with confirm (mirrored items are kept, stop syncing)
- See [the issue tracker guide](guides/issue-trackers.md)

#### `/api/mcp/[transport]` — MCP server (no UI)
Streamable HTTP endpoint (`mcp-handler`) over the query and mutation layer,
registered in `lib/mcp/register-tools.ts`. The
[AI agents guide](guides/ai-agents.md) lists every tool. `/api/mcp/voice/[transport]`
offers a smaller set for spoken review sessions (`lib/mcp/toolsets.ts`).
`Authorization: Bearer cpk_…` resolves to a user and a scope in
`lib/mcp/auth.ts`; without a valid key the answer is 401. People are named by
their workspace email. The `codeplans` command-line tool uses the same endpoint
and keys.

#### `/team` — Team Management
- Requires org membership; shows message if no org
- `TeamClient` renders:
  - Org info card: name, member count, admins count, pending invites
  - Members table: avatar, name, email, role badge (with crown for owner), joined date, kebab menu per row
  - Kebab menu options: "Change Role" → `changeMemberRoleAction`, "Remove from Team" → `removeMemberAction`
- "Invite Member" button opens dialog with email + role select → `inviteMemberAction`

---

#### `/analytics` — Analytics
All charts are wired to `getAnalytics` (live data). Charts (Recharts):
- Team Velocity: area chart, tasks completed vs created per week (8 weeks)
- Tasks by Type: donut by parent plan type
- Effort Estimation Accuracy: estimated vs actual hours by month (done tasks, 6 months)
- Tech Debt by Product: average effective (manual ?? derived) asset scores
- Insights panel: computed observations (worst-debt asset, velocity trend, overdue active plans)
- Metric cards: velocity, completion rate, avg cycle time, estimation accuracy (within 20% variance)

---

#### `/settings` — Settings
- **Profile:** name, email change with verification, workspace membership
- **Notifications:** which events reach you by email, and the products and assets you muted
- **Security:** change password, which signs out your other sessions
- **API Keys:** create (name and scope, shown once), list and revoke, with connection snippets for each agent
- **Workspace** (owners and admins): the default review workflow, whether agents may record decisions, and workspace notifications (`/settings/notifications`): channels, events and recent deliveries

---

### Infrastructure / Config

**Auth:** email and password accounts in the app's database: bcrypt password hash, Auth.js JWT session cookie, `adminCreateUser` for `/setup`, `ADMIN_EMAIL` and seeding. `REGISTRATION` (`invite` default, `open`, `closed`) controls sign-up.

**DB providers** (pluggable via `DB_PROVIDER` env):
- `sqlite`: `@libsql/client` + `drizzle-orm/libsql`, local file or `:memory:`; tests use isolated temporary files to preserve state across transactions
- `postgres`: `postgres` (postgres.js) + `drizzle-orm/postgres-js`

**Optional features:**
- **AI drafting** (`lib/ai.ts`, official Anthropic and OpenAI SDKs): `AI_PROVIDER` selects `anthropic` (default) or `openai`; values are trimmed and case-insensitive, and unknown values log a warning and disable drafting without stopping the app. Enabled only when the selected provider's environment key (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`) and a non-empty model are configured and `AI_ENABLED` isn't `false`; keys are not stored in the database. Model via `AI_MODEL` (default `claude-opus-5` for Anthropic; required explicitly for OpenAI). OpenAI uses the Responses API with `store: false`. Both providers use the existing prompts and a 16,000-token output limit (including reasoning tokens for OpenAI). Powers "Draft release notes" and "Draft design note from plan" — drafts always land in an editor, never auto-published; refusals, empty drafts and incomplete output surface as errors.

---

### Known Gaps

| Area | Gap |
|---|---|
| Analytics | No time-range filtering (fixed windows: 8 weeks / 6 months) |
| Settings | Photo upload and two-factor authentication are shown but not available |
| Integrations | Sync runs when someone presses **Sync now** or links a milestone; no schedule or webhooks. Assignees are not matched to people. The only write-back is a completion comment |
| Notifications | Slack posts go to one channel for the whole workspace, so they can mention a restricted product |
| Releases | Notes are copied by hand; publishing them to GitHub is planned |
