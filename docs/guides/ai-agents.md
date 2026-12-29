# Working with AI Agents

CodePlans ships an MCP (Model Context Protocol) server inside the app —
`/api/mcp/mcp` — so AI coding agents can read and update your planning record
directly: pull the active plan while coding, mark tasks done, file tech debt
as they find it, record design notes, and manage releases end to end.

Because agents act through your API key, **org access rules, role gates, and
mirrored-field protections apply unchanged**. There is no separate agent
permission model to configure.

## Connecting

Generate a key in **Settings → API Keys** and pick its scope:

| Scope | What the key can do |
|-------|---------------------|
| Read-only | Read everything you can see. |
| Review only | Read, decide on your own reviews (never ratify or activate), comment, and manage your notifications. For voice and chat review sessions. |
| Author | Read, and create and edit specs, assets, plans, tasks and work items; comment, request reviews, record design notes. Can't delete, archive, restore, activate, complete, ship, decide or approve, can't move a spec to active or archived or a work item to won't do, and can't decline a work item. Can mark tasks done and resolve work items, to close out its own work. For assistants that draft work for people to ratify. |
| Read + write | Everything you can do. |

The server enforces the scope on every call, whatever the client asks for.
The page shows copy-paste connection snippets for Claude Code, Claude
Desktop, Cursor, Codex CLI, GitHub Copilot (CLI + VS Code), and Antigravity.
For Claude Code:

```sh
claude mcp add --transport http codeplans http://localhost:3000/api/mcp/mcp \
  --header "Authorization: Bearer cpk_your_key"
```

Works identically against a local SQLite instance or a hosted deployment —
the server lives inside the Next.js app.

In Claude Code you can instead install the `codeplans` plugin, which connects
the server and adds the CodePlans [agent skills](agent-skills.md):
`/plugin marketplace add SylonZero/CodePlans`, then
`/plugin install codeplans@codeplans`.

## The tool catalog

There are 98 tools.

**Read** (any key):

| Area | Tools |
|---|---|
| Search | `search`: text search across products, assets, plans, tasks, work items, specs and releases |
| Products & assets | `list_products` · `get_product` · `get_asset` · `get_modeling_guide` |
| Demand & debt | `list_work_items` · `get_work_item` · `get_tech_debt_register` |
| Plans & tasks | `list_code_plans` · `get_code_plan` |
| Releases & history | `list_releases` · `get_release` · `get_asset_history` |
| Asset record | `get_product_record` · `get_asset_record` · `list_record_proposals` |
| Specs | `get_spec` · `list_specs` · `list_spec_revisions` · `get_spec_revision` · `get_spec_outline` · `get_spec_section` · `diff_spec` |
| People & reviews | `list_product_people` · `get_review` · `list_reviews` · `get_review_queue` · `list_comments` |
| My work | `whoami` · `get_my_work` · `list_notifications` |

**Write** (write-scope key):

| Area | Tools |
|---|---|
| Model the graph | `create_product` · `update_product` · `create_asset` · `update_asset` · `move_asset` · `add_asset_dependency` · `remove_asset_dependency` |
| Demand | `create_work_item` · `update_work_item` · `update_work_item_status` · `link_work_item_to_plan` · `unlink_work_item_from_plan` |
| Outside reports | `import_work_items` · `import_github_issues` · `triage_work_item` |
| Plans | `create_code_plan` · `update_code_plan` · `activate_plan` · `complete_plan` · `cancel_plan` · `add_plan_asset` · `remove_plan_asset` · `update_plan_asset` |
| Tasks | `plan_work_item` · `create_task` · `update_task` · `update_task_status` · `reorder_tasks` |
| Releases | `create_release` · `update_release` · `attach_plan_to_release` · `detach_plan_from_release` · `set_release_asset` · `remove_release_asset` · `ship_release` |
| History | `record_design_note` |
| Asset record | `propose_record_changes` · `decide_record_proposals` · `graduate_work_item` |
| Specs | `create_spec` · `update_spec` · `update_spec_section` · `supersede_spec` · `link_spec` · `unlink_spec` |
| Collaboration | `add_comment` · `resolve_comment` · `request_review` |
| Reviews (the key owner's own decisions) | `decide_review` · `approve_spec` · `add_reviewers` · `remove_reviewer` · `withdraw_review` |
| Responsibilities | `assign_responsibility` · `remove_responsibility` |
| Notifications and queue (also review and author keys) | `mark_notifications_done` · `snooze_notifications` · `defer_review_item` · `undefer_review_item` |
| Archive & delete | `archive_product` · `restore_product` · `archive_asset` · `restore_asset` · `delete_code_plan` · `delete_work_item` · `delete_task` · `delete_release` |

Guardrails are enforced at the tool layer, not just the UI: mirrored items
reject writes to tracker-owned fields, shipped releases reject mutation,
`move_asset` is blocked while open plans target the asset (the error lists
them), and `create_asset` / `create_task` are idempotent so agent re-runs
can't duplicate records.

**Modeling boundaries** — before bulk-creating anything, call
`get_modeling_guide`: it carries the boundary rule (*products ship, assets
change*), the layer taxonomy (`edge / frontend / backend / domain / data /
infra / shared`), and a refining recipe (assign layers with `update_asset`,
relocate mis-homed assets with `move_asset` — work items follow, history is
preserved).

**Lists are compact and paged** — `list_work_items` and `list_specs` return
`{ items, total, nextCursor }`. Rows are compact by default (no work item
descriptions, no spec bodies); pass `fields: "full"` when you need them, and
pass `nextCursor` back as `cursor` for the next page (default 50 rows, at most
200). `list_work_items` also filters by `assetId`, `severity`, `tag`, `origin`
and `triageState`. `list_code_plans` and `get_asset_record` answer in full by
default; pass `fields: "compact"` to leave out plan descriptions and delivery
histories. `list_code_plans` with `stale: true` returns only plans that look
finished but were never completed.

**People** — `whoami` returns the key owner's own email and the key's scope, for
work that should be assigned to "me". `list_product_people` returns, in
`assignable`, everyone who can open the product, with the address to pass as an
owner, assignee or reviewer. Letter case in an address doesn't matter.

## Bringing in outside reports

Issues on a repository you can only read, forum posts, emails and support
tickets are *reports*: evidence that something may be wrong, not yet a
decision to do anything. They come in as **external work items** carrying a
key (`owner/repo#123`, `forum:thread-88`), a link, the upstream state and
author, and a **triage state**: `untriaged`, `accepted`, `needs_info` or
`declined`.

- `import_github_issues(productId, repo)` reads a public GitHub repository,
  with no collaborator rights needed, and never writes to GitHub. The server can
  set `GITHUB_PUBLIC_TOKEN` to raise GitHub's anonymous rate limit.
- `import_work_items(productId, items)` takes reports you've gathered yourself
  (up to 500 per call). Pass a `triage` decision with each item if you've
  already judged it, so skipped reports are kept as `declined` with a reason
  instead of being dropped.
- Both are keyed by the external key, so re-running only refreshes upstream
  facts (state, labels, author, link). They never touch the title, the team's
  edits or a decision already made.
- `triage_work_item(id, state, declineReason?, note?)` records a decision.
  Declining needs a reason (`already_shipped`, `question`,
  `question_answered`, `duplicate`, `out_of_scope`, `cannot_reproduce`,
  `show_and_tell`, `spam`) and a note, and sets the status to `wont_do`.
  Moving a declined item to another state reopens it.
- Work through the queue with
  `list_work_items(origin: "external", triageState: "untriaged")`.

Issues synced through a connected tracker (Integrations) arrive the same way,
as untriaged reports. Their status stays owned by the tracker, so a decision
on them is recorded without changing it. `create_work_item` and
`update_work_item` also take `externalKey`/`externalUrl` for a single report.

## Recommended agent workflows

**Before changing an asset** — read its story:
`get_asset` → `get_asset_history` (releases, delivered plans, debt movement,
design notes, spec arrivals and revisions) → `get_tech_debt_register` for what's known-rotten. The agent
starts with the context a senior teammate would have.

**Before implementing a spec** — use `list_specs` / `get_spec` to read the
current document and associations. `create_spec` stores a new document;
`link_spec` connects it to assets, work items, and plans within the product.
For a plan, declare `creates`, `revises`, or `references`. Use `update_spec`
with `expectedVersion` for an edit, or `supersede_spec` for a new approach. In a
long spec, change one section at a time: read it with `get_spec_section`, then
send its new text with `update_spec_section`, which can also add a section after
an existing one.
Imported git URLs are provenance; never replace native edits on a capture rerun.
Specs created with `sourceType: git_import` start in review for a person to
check; only a title or body edit creates a new version.

**Before starting a work item** — break it into tasks, at least one even for a
small item. `activate_plan` refuses while an open linked item has none, and
lists the items to plan; `allowUnplannedWorkItems` overrides it when the person
asks for that. The app warns and lets you continue. `get_work_item` returns
the item with its tasks in order; `plan_work_item` adds an ordered list of
technical steps in one call, whether or not the item is in a plan yet. Once the
item is linked to a plan, `get_code_plan` lists those tasks with the plan's own.
Give `create_task` a `workItemId` for a step that delivers an item, or a
`codePlanId` for work that belongs to the plan itself (setup, installs,
migrations). `reorder_tasks` sets the order.

**While delivering a plan** — keep the record live: `update_task_status` as
work lands, `update_plan_asset` to record branch/PR status, `create_work_item`
(type `tech_debt`) for debt discovered along the way. If the plan won't be
delivered after all, `cancel_plan` closes it, keeps its history, and lists the
linked work items that are still open. `activate_plan` brings it back.

**After completing a plan** — close the loop: `complete_plan` with
`resolveLinkedWorkItems` (the ids of the work items the plan delivered, or
`true` for every linked open item that is safe to resolve, which leaves out
items with unfinished tasks). Completing a plan
never resolves work items on its own; the result lists the ones still open in
`openLinkedWorkItems`. In the same call, `recordChanges` says what each
delivered feature or enhancement changed in its asset's record (below). Then
`record_design_note` on each significantly changed asset — one paragraph on
what changed structurally and why, anchored to the plan so the note carries
lineage. To revise a linked spec at the same time, provide `revisesSpecId`,
`revisedSpecBody`, and optionally `expectedSpecVersion`; the note and revision
commit together with cross-linked History events. Notes show an agent badge
in the UI, attributed to the key's owner.

**Learning what a product does today** — `get_product_record` lists every asset
with the titles of its core features, and where each record needs attention:
features never checked against the code or changed since, delivered items nobody
has recorded, and changes waiting for a person. It is the quickest way to find
the asset that already covers a behaviour.

**Learning what an asset does today** — `get_asset_record` returns the
capabilities register (each with the `deliveries` that introduced and improved
it, and the release each one's plan is in now), open known issues, the debt register, delivered items nobody has recorded yet (`candidates`), how many
proposed changes are waiting, and a separate `activeSpecs` collection. Compare each active spec's `currentVersion`
with `deliveredThroughVersion` to see revisions not yet confirmed by delivery.
Null means no delivery on this asset recorded a version; `deliveryState` says
whether the work itself is delivered. Specs remain design intent and never
become capabilities merely because they were linked. See the
[native specs guide](using-specs.md).

**Changing the record** — agents propose, people decide. Send `recordChanges`
with `complete_plan` or `ship_release`, or call `propose_record_changes` at any
other time. Each change has a `kind`:

| Kind | Meaning |
|---|---|
| `improve` | Delivered items made an existing capability better. Prefer this when one already covers the work |
| `add` | The asset does something new |
| `no_change` | Delivered items changed nothing about what the asset does |
| `update` / `remove` / `verify` | The recorded text is wrong, no longer true, or was checked and still holds |

A change waits on the asset's Record tab until someone accepts it. If the
person has already said yes to those exact changes in your conversation, pass
`acceptRecordChanges: true`, or record their answer to filed ones with
`decide_record_proposals`. It is stored as their decision, recorded by an
agent. A rejected change keeps its reason and isn't filed again unless the
evidence cites a newer commit. `graduate_work_item` still works and files an
`add` proposal.

**Checking the record against the code** — `/codeplans-check-record` reads one
asset's code and files `verify`, `update`, `remove` and `add` changes, each with
`evidence`: the `files`, the `commit` and a short `note`. Use the last commit
that touched the asset's own paths. A short hash matches the full one. A change
to text already checked at that commit comes back `already_recorded`, unless
`changedSinceCheck` is set on the capability. If that check was wrong, send the
`update` or `remove` with `correctsCheck: true`, the files, and a note on what the
check missed. See
[Checking the record](asset-history.md#checking-the-record-against-the-code).

**At release time** — `create_release`, `attach_plan_to_release`,
`set_release_asset` to stamp versions, `ship_release` (it warns if assets
lack version stamps). `remove_release_asset` takes a wrong stamp off before the
release ships. `ship_release` takes the same `resolveLinkedWorkItems`
argument and reports `openLinkedWorkItems` and any attached plans that are
still draft or active. The release notes derive themselves from the work items
the plans delivered.

Each of these workflows is also published as an agent skill
(`/codeplans-context`, `/codeplans-work`, `/codeplans-log`,
`/codeplans-spec`, `/codeplans-close-plan`, `/codeplans-release`,
`/codeplans-check-record` and more).
Install them with `npx skills add SylonZero/CodePlans`, or in Claude Code as a plugin that also
connects the MCP server. See [Agent Skills](agent-skills.md).

## AI drafting

Separately from MCP, the app itself can draft content with Anthropic or OpenAI.
Drafting is off until the selected provider's API key is configured:

| Variable | Default | Effect |
|---|---|---|
| `AI_PROVIDER` | `anthropic` | Select `anthropic` or `openai`; existing Anthropic installations need no changes |
| `ANTHROPIC_API_KEY` | — | Enables drafting when Anthropic is selected |
| `OPENAI_API_KEY` | — | Enables drafting when OpenAI is selected |
| `AI_ENABLED` | `true` | Set `false` to force drafting off even with a key |
| `AI_MODEL` | `claude-opus-5` for Anthropic; required for OpenAI | Model ID for the selected provider |

For Anthropic, set `ANTHROPIC_API_KEY`; optionally override `AI_MODEL`.
For OpenAI, set these variables in `.env.local` or your hosting environment:

```dotenv
AI_PROVIDER=openai
OPENAI_API_KEY=your-openai-api-key
AI_MODEL=your-openai-model
```

Replace the placeholders with your key and a model ID available to your account
that supports the Responses API and a 16,000-token output budget. Restart the
app after changing its environment. Keys stay in the server environment and
are not copied into the database. They are separate from the CodePlans MCP
keys created in Settings.

Only the selected provider is used, even if both keys exist. Drafting controls
are hidden until its key and model are configured. Anthropic has a default
model; OpenAI requires an explicit, non-empty `AI_MODEL`. Provider values are
trimmed and case-insensitive, so `AI_PROVIDER=OpenAI` is accepted. An unknown
provider logs a warning and disables AI drafting while the rest of the app
continues to work.

Both providers receive the same prompts and a 16,000-token output limit.
For OpenAI this budget includes reasoning tokens as well as visible text.
OpenAI requests use `store: false`, so responses are not stored for later API
retrieval; this does not change the provider's other data retention policies.
Release notes are requested under 300 words and design notes under 150 words;
these are prompt instructions, not enforced word counts. Refusals, empty
drafts and incomplete output are shown as errors.

Two actions exist today: **Draft release notes** (from a release's derived
rollup) and **Draft design note from plan** (in the design-note panel).
Drafts are grounded in recorded facts only and always land in an editor —
nothing is saved or published until you confirm.

## What's next

The [Asset Record spec](../specs/asset-record-spec.md) has one part left:
publishing a release's notes to GitHub from CodePlans.
