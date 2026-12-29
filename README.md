# CodePlans

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle_ORM-SQLite_%7C_Postgres-C5F74F?logo=drizzle&logoColor=black)](https://orm.drizzle.team)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-38BDF8?logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![CI](https://github.com/SylonZero/CodePlans/actions/workflows/test.yml/badge.svg)](https://github.com/SylonZero/CodePlans/actions/workflows/test.yml)
[![MCP tools](https://img.shields.io/badge/MCP-98_tools-8B5CF6)](docs/guides/ai-agents.md)
[![Docs](https://img.shields.io/badge/Docs-GitHub_Pages-4ade80)](https://sylonzero.github.io/CodePlans)
[![Deploy](https://img.shields.io/badge/Deploy-Railway_%7C_Fly.io_%7C_Docker-0B0D0E?logo=docker&logoColor=white)](docs/guides/deploying.md)

**Coordinate and track changes across your software architecture.**

CodePlans is an open-source engineering planning tool that helps teams manage coordinated code changes across complex systems. It maps demand (work items: features, bugs, tech debt) onto delivery (code plans and tasks) across your architecture (products and assets), giving teams a shared view of what's changing, where, and why. Code owners and architects review plans and specs before the work starts, My Work tells each person what needs them, and the Product Wiki brings specs, decisions, and delivery records together into a searchable view of your system.

→ **Beta signup:** [codeplans.ai](https://codeplans.ai) · **Docs:** [sylonzero.github.io/CodePlans](https://sylonzero.github.io/CodePlans) · **What's new:** [release notes](https://github.com/SylonZero/CodePlans/releases)

| | |
|---|---|
| [![A code plan with its target assets and a review waiting on a code owner](docs/screenshots/plan-detail.png)](https://sylonzero.github.io/CodePlans/plan.html) | [![The Asset Atlas: a live system map with dependency edges](docs/screenshots/asset-map.png)](https://sylonzero.github.io/CodePlans/assets.html) |
| **[Plan & deliver →](https://sylonzero.github.io/CodePlans/plan.html)** Code plans, work items and releases | **[Assets →](https://sylonzero.github.io/CodePlans/assets.html)** The Atlas, asset record and history |
| [![A spec diff between two versions, with the version history](docs/screenshots/spec-history.png)](https://sylonzero.github.io/CodePlans/specs.html) | [![A plan review waiting on a code owner and an engineering manager](docs/screenshots/plan-review.png)](https://sylonzero.github.io/CodePlans/reviews.html) |
| **[Specs & Wiki →](https://sylonzero.github.io/CodePlans/specs.html)** Versioned specs, diffs and the Product Wiki | **[Reviews →](https://sylonzero.github.io/CodePlans/reviews.html)** Plan and spec reviews, anchored discussion |
| [![My Work for a code owner: reviews, triage and mentions](docs/screenshots/my-work.png)](https://sylonzero.github.io/CodePlans/my-work.html) | [![Workspace notification settings with Resend and Slack connected](docs/screenshots/notification-settings.png)](https://sylonzero.github.io/CodePlans/my-work.html) |
| **[My Work →](https://sylonzero.github.io/CodePlans/my-work.html)** An inbox built from your responsibilities | **[Notifications →](https://sylonzero.github.io/CodePlans/my-work.html)** Bell, email (Resend) and Slack |

*Screenshots come from the demo workspace (`pnpm db:seed-demo`). [Take the full tour →](https://sylonzero.github.io/CodePlans)*

---

## Why CodePlans?

Modern engineering teams struggle with change coordination across distributed codebases. Tickets track individual tasks but miss the bigger picture; architecture docs go stale; migrations and refactors span multiple services with no shared source of truth.

CodePlans sits between your issue tracker and your architecture diagram:

- **Products** group your system's components under a planning boundary
- **Assets** represent individual components (apps, services, libraries, datastores, platforms) with health and tech debt tracking
- **Work Items** are the demand side — features, bugs, UX issues, and tech debt items — linked many-to-many to the plans that address them (natively, or mirrored from [your issue tracker](docs/guides/issue-trackers.md))
- **Code Plans** coordinate related changes across assets with owners, assignees, deadlines, per-asset branch/PR tracking, and progress
- **Specs** say what is intended, version by version, and link to the assets, work items and plans they apply to
- **Releases** group the plans that ship together and stamp each asset's version
- **Asset record** says what each asset does today, as core features with the deliveries that built them
- **Tasks** are the technical steps of a work item, in order, or work that belongs to a plan itself; a plan lists both, grouped by work item
- **Responsibilities** (engineering managers, architects, code owners) decide who reviews what and what shows up in each person's My Work; org roles still decide what they're allowed to do

---

## Product Wiki

**See how your product is built, asset by asset.** Open Wiki in its own browser
tab and start from a map of the product: apps at the top, what they run on at
the bottom, and lines for what relies on what.

- **Go inside an asset:** its core features, what uses it and what it relies on, and a work register of bugs, tech debt, features to build, plans in flight and specs. Every item opens the real record.
- **Follow a feature:** what is next, and every delivery that built it, month by month.
- **Find anything:** ⌘K jumps to an asset, feature, spec, plan or work item, or searches inside every document.

[![The Wiki's map of a product: assets in layers, coloured by open work and joined by what relies on what](docs/screenshots/wiki-overview.png)](docs/guides/product-wiki.md)

*Screenshots come from the demo workspace. [See asset pages, the reader and search in the visual tour →](https://sylonzero.github.io/CodePlans/specs.html)*

See the [wiki guide](docs/guides/product-wiki.md).

---

## An asset record that stays true

**Know what each part of your system does today, and what built it.** Specs say
what you intend. The record says what is there.

- **It fills in as work finishes.** Completing a plan or shipping a release asks what each delivered feature changed: a new core feature, an improvement to one, or nothing.
- **Agents propose, people decide.** An agent drafts the changes with its evidence. Nothing changes until someone accepts, edits or rejects them.
- **It can be checked against the code.** Run `/codeplans-check-record` in a checkout. It confirms what still holds, corrects what doesn't, and shows when each core feature was last checked.

[![An asset's record: a change an agent proposed, with the current and new text and its evidence, waiting for a person to accept](docs/screenshots/asset-record.png)](docs/guides/asset-history.md#history-and-record)

See [asset history and record](docs/guides/asset-history.md#history-and-record).

---

## Reviews, My Work & notifications

**Stop a misdirected change before anyone spends effort on it.** Code owners
review a plan before work starts, not the PR after it's done.

- **Responsibilities, not permissions:** name engineering managers and architects per product, and code owners per asset. Reviewers are suggested from them.
- **Reviews pinned to a version:** approving v3 says nothing about v4. Revising a spec or plan marks earlier approvals outdated and tells the people involved. Products choose **Open** (optional reviews), **Guided** (suggested reviewers, confirmation before activating unapproved work) or **Gated** (nothing starts without an approval of the current version).
- **Anchored discussion:** comment on selected spec text, ask questions, suggest changes, @mention teammates and resolve threads.
- **My Work:** an inbox of what needs you (reviews, triage, mentions, evidence gaps), what you're carrying, and what changed, with Developer, Code owner, Architect and Eng manager lenses.
- **Notifications:** a bell in the app, plus email through Resend and a Slack incoming webhook. Admins choose events per channel; people turn off their own email and mute products or assets.

[![My Work for a code owner, with plan reviews, triage and mentions](docs/screenshots/my-work.png)](https://sylonzero.github.io/CodePlans/my-work.html)

See the [reviews guide](docs/guides/reviews-and-comments.md), [My Work guide](docs/guides/my-work.md) and [notifications guide](docs/guides/notifications.md).

---

## Features

| Feature | Status |
|---|---|
| Products & asset inventory | ✅ Available |
| Product, asset, plan & task create/edit (side panels & quick modals) | ✅ Available |
| Workspace product switcher (filter all pages by product) | ✅ Available |
| Tech debt scoring per asset | ✅ Available |
| Code Plans with status lifecycle (draft → active → completed) | ✅ Available |
| Tasks on work items and plans (plan a work item as ordered steps, grouped plan task list, board view, deep-linkable task panel) | ✅ Available |
| Dashboard with velocity metrics | ✅ Available |
| Organization & team management | ✅ Available |
| Role-based access (owner / admin / editor / viewer), and products limited to selected members | ✅ Available |
| SQLite local mode (no cloud required) | ✅ Available |
| Postgres for larger or managed deployments | ✅ Available |
| Work items — features, bugs & tech debt register, linkable to code plans | ✅ Available |
| Per-asset branch & PR tracking on code plans | ✅ Available |
| Asset dependency mapping & plan impact analysis | ✅ Available |
| Asset Atlas — live system map with health/debt/activity lenses, plus grid & table views | ✅ Available |
| Analytics wired to real data (velocity, effort accuracy, debt by product) | ✅ Available |
| Activity feed | ✅ Available |
| Global search — `/` or ⌘K across everything you can see | ✅ Available |
| [GitHub, GitLab, Jira, Asana & Linear](docs/guides/issue-trackers.md) — issues mirrored as work items, with a comment back when a plan completes | ✅ Available |
| Outside reports — import from public GitHub repositories, forums or support, with triage | ✅ Available |
| MCP server — text search, native specs with version history, reviews & comments, responsibilities, product/asset/dependency management, model refactoring (move_asset), releases, design notes & the asset record | ✅ Available |
| Agent skills — a Claude Code plugin, or `npx skills add` for any agent | ✅ Available |
| Command-line tool — [`@codeplans/cli`](docs/guides/cli.md), with product setup from a manifest | ✅ Available |
| API key scopes — read, review only, author, read + write | ✅ Available |
| Milestone-linked plans with mirrored tasks (mixed mode) | ✅ Available |
| PR auto-linking (plan-asset PR status refreshed on sync) | ✅ Available |
| Releases — delivery grouping with per-asset version stamps & derived release notes | ✅ Available |
| Asset record — core features with the deliveries that built them, proposed changes & checks against the code | ✅ Available |
| Asset history timeline, version ladder & design log (user + agent authored) | ✅ Available |
| Native specs — versioned editing, supersession, asset/plan/work-item links & pinned delivery receipts | ✅ Available |
| Spec revision history — read-only earlier versions and line diffs | ✅ Available |
| Responsibilities — engineering managers & architects per product, code owners per asset | ✅ Available |
| Plan & spec reviews pinned to a version, with Open / Guided / Gated workflows | ✅ Available |
| Threaded, anchored comments with @mentions on specs, plans, work items, releases & assets | ✅ Available |
| My Work — needs you / in flight / watching, role lenses & evidence gaps | ✅ Available |
| Notifications — in-app bell, email (Resend) & Slack webhook, per-event admin rules, email opt-outs & mutes | ✅ Available |
| Product Wiki — a map of the product, asset pages with core features and a work register, document readers & ⌘K search | ✅ Available |
| Shared GFM Markdown — paragraphs, line breaks, tables & task lists across pages and side panels | ✅ Available |
| AI drafting — release notes & design notes (Anthropic or OpenAI, configured through environment variables) | ✅ Available |
| AI-assisted effort estimation | 🔜 Planned |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | [Next.js 16](https://nextjs.org) (App Router, Server Components) |
| Language | TypeScript 5.7 |
| Styling | Tailwind CSS v4 + Radix UI primitives |
| ORM | [Drizzle ORM](https://orm.drizzle.team) |
| Database | SQLite (local / libsql) or PostgreSQL (cloud) |
| Auth | Email and password (bcrypt + Auth.js session cookie) |
| Charts | Recharts |
| Testing | Vitest |

---

## Accounts and sign-up

An instance is one workspace. Accounts are email and password, stored in the
app's own database (SQLite or Postgres). The owner is created at `/setup` on
first run (or from `ADMIN_EMAIL`), and `REGISTRATION` decides how everyone
else gets in:

| Value | Description |
|---|---|
| `invite` | The default. Admins invite people from the **Team** page; `/signup` says the workspace is invite-only. |
| `open` | Anyone who can reach the server can sign up and joins the workspace as an editor. |
| `closed` | No sign-up page at all. Accounts come only from invites, `/setup`, `ADMIN_EMAIL` or `pnpm db:seed`. |

**Forgot password** on the sign-in page emails a link to choose a new
password. It works once, for one hour, and the page answers the same whether
or not the address has an account. Without `RESEND_API_KEY` the link is
written to the server log instead, for whoever runs the instance. Changing
or resetting a password signs that account out everywhere else.

Commercial/hosted-only features are built as an optional private module the
app loads at startup, never as forked or hidden code in this repo. See the
[enterprise extensions guide](docs/guides/enterprise-extensions.md).

---

## Getting Started

### Deploy to the cloud (Railway, Fly.io, Docker)

The repo ships a Dockerfile, `railway.json` and `fly.toml`. The image chooses
the database from `DATABASE_URL` and runs migrations when it starts. You
create the first account in the browser at `/setup`, using a code printed in
the server log, so there's no shell step.

| | SQLite (default) | Postgres |
|---|---|---|
| Choose it by | leaving `DATABASE_URL` unset and mounting a volume at `/data` | setting `DATABASE_URL=postgres://…` |
| Good for | one team, cheapest setup, one instance | managed backups, several instances, zero-downtime deploys |

```bash
# Fly.io, SQLite on a volume
fly launch --copy-config --no-deploy && fly deploy && fly logs   # then open /setup

# Any Docker host
docker build -t codeplans . && docker run -p 3000:3000 -v codeplans-data:/data codeplans
```

On Railway, deploy the repo, attach a volume at `/data` or add a Postgres
database with `DATABASE_URL=${{Postgres.DATABASE_URL}}`, and generate a domain.
The [deployment guide](docs/guides/deploying.md) has step-by-step instructions
for each platform, the first sign-in flow, upgrades and every setting.

### Prerequisites

- Node.js 22.12+ (Node 22 is used by Docker and CI)
- pnpm (`npm install -g pnpm`)

### Run from source (SQLite, no cloud required)

```bash
# 1. Clone the repo
git clone https://github.com/SylonZero/CodePlans.git
cd CodePlans

# 2. Install dependencies
pnpm install

# 3. Configure environment
cp .env.example .env.local
# .env.example defaults to SQLite and invite-only sign-up — no changes needed

# 4. Run migrations and create the admin account
pnpm db:migrate
pnpm db:seed

# 5. Start the dev server
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in with:

| Field | Value |
|---|---|
| Email | `admin@example.com` |
| Password | `Password1!` |

Change your password in **Settings → Security** after first login.

> **Want realistic demo data?** Run `pnpm db:seed-demo` after `pnpm db:seed` to populate the workspace with products, assets, plans, and tasks. All demo accounts use password `Password1!` — see [Demo accounts](#demo-accounts) below.

> **Running this on a server?** Prefer the [Docker image](docs/guides/deploying.md). For `pnpm build && pnpm start`, set `AUTH_URL=https://your-server-domain` (or `http://ip:port`). Auth.js uses it to build callback URLs, and Railway, Fly and Render domains are detected automatically.  
> If running the dev server on a remote machine, also set `ALLOWED_DEV_ORIGINS=your.server.ip`.

### Postgres

Point `DATABASE_URL` at any Postgres database (`postgresql://…`), set
`AUTH_SECRET`, and run `pnpm db:migrate` and `pnpm dev`. See the
[deployment guide](docs/guides/deploying.md) for Railway, Fly.io and Docker.

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Port the server binds to |
| `REGISTRATION` | `invite` | `invite`, `open` or `closed` — who can create accounts (see above) |
| `DB_PROVIDER` | from `DATABASE_URL` | `sqlite` or `postgres`; only needed to override the URL-based choice |
| `DATABASE_URL` | SQLite at `$DATA_DIR/codeplans.db` | `postgres://…` selects Postgres; `file:…`, `libsql://…` or `:memory:` select SQLite |
| `DATA_DIR` | `data` (`/data` in the image) | Where the default SQLite file lives |
| `DB_SSL` | from the URL and host | Postgres TLS: off for private hosts (`*.railway.internal`, `*.flycast`, localhost), on otherwise; `sslmode=` or `true`/`false` overrides |
| `AUTH_SECRET` | generated on the volume for SQLite | Session signing and token encryption key (min 32 chars). **Required for Postgres** |
| *(integration tokens)* | — | Paste tokens directly on connections (stored AES-256-GCM-encrypted with a key derived from `AUTH_SECRET`), or reference a server env var by name for secrets-in-deployment postures |
| `AUTH_URL` | detected on Railway, Fly.io, Render | Public URL of the server (e.g. `https://codeplans.yourteam.com`). Set it for custom domains and other hosts. Not needed for `localhost` dev. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | — | Create the owner account on first boot instead of using `/setup` |
| `MIGRATE_ON_BOOT` | on in production | Apply pending migrations at server start; `false` to run `pnpm db:migrate` yourself |
| `GITHUB_PUBLIC_TOKEN` | — | Optional personal token used by the read-only `import_github_issues` MCP tool to raise GitHub's anonymous rate limit (no scopes needed) |
| `ALLOW_EPHEMERAL_DB` | — | On Railway, Fly.io and Render, SQLite refuses to start unless its folder is on a volume (otherwise every deploy wipes it). `true` allows it for a throwaway trial |
| `ALLOWED_DEV_ORIGINS` | — | Comma-separated hosts allowed to access Next.js dev resources (needed when running on a remote server) |
| `RESEND_API_KEY` | — | Resend API key for transactional email and the fallback notification email channel. Without this, verification URLs are logged to the server console (dev only). Admins can also connect Resend in **Settings → Workspace → Manage workspace notifications**. |
| `RESEND_FROM_EMAIL` | `CodePlans <noreply@codeplans.ai>` | From address used in outgoing emails |
| `RESEND_API_URL` | `https://api.resend.com` | Send notification email through a Resend-compatible relay |
| `NOTIFY_WEBHOOK_ALLOWED_HOSTS` | — | Extra hosts allowed for the notification webhook (only `hooks.slack.com` by default) |
| `CRON_SECRET` | — | Enables `/api/cron/notifications` for email/Slack retries from an external cron |
| `NOTIFY_INTERVAL_SECONDS` | `60` | The server retries notifications in-process at this interval; `0` turns it off |

---

## Project Structure

```
CodePlans/
├── app/
│   ├── (auth)/                 # Sign-in, sign-up, setup and invitations
│   ├── (dashboard)/            # The app: my work, products, assets, work items,
│   │                           #   specs, plans, releases, analytics, settings
│   ├── (wiki)/                 # The Product Wiki, in its own full-window layout
│   └── api/                    # MCP server, search, health check, cron
├── cli/                        # The codeplans command-line tool (npm: @codeplans/cli)
├── components/                 # Shared UI, including Radix/shadcn primitives
├── lib/
│   ├── auth/                   # Accounts and sessions
│   ├── db/                     # Schemas (SQLite and Postgres), queries, writes,
│   │                           #   permissions, migrations and seed data
│   ├── integrations/           # GitHub, GitLab, Jira, Asana and Linear connectors
│   ├── mcp/                    # MCP tools, API keys and their scopes
│   └── wiki/                   # What the Wiki's map and pages show
├── plugins/codeplans/          # Agent skills and the Claude Code plugin
├── tests/
└── docs/                       # Docs site, guides and design specs
```

---

## Data Model

```
workspace
  └── products
        ├── assets ─── dependencies, code owners, core features, design notes
        ├── work items ─── tasks
        ├── code plans ─── tasks, target assets with their pull requests
        ├── releases ─── plans, asset versions
        └── specs ─── versions, links to assets, work items and plans
```

SQLite and Postgres schemas are maintained in parallel under `lib/db/`, with migrations in `lib/db/migrations/{sqlite,postgres}/`. See the [database reference](docs/db-diagrams/database-schemas-current.md) for every table.

---

## Running Tests

```bash
pnpm test              # run all tests
pnpm test:watch        # watch mode
pnpm test:coverage     # with coverage report
```

Tests use an in-memory SQLite database and run in isolated forked processes.

---

## Database Scripts

```bash
pnpm db:generate       # generate migrations from schema changes
pnpm db:migrate        # apply migrations
pnpm db:push           # push schema directly (dev only)
pnpm db:studio         # open Drizzle Studio
pnpm db:seed           # create admin account + default workspace
pnpm db:seed-demo      # populate with realistic multi-user demo data
```

The seed scripts respect three optional env vars for the admin account:

```bash
SEED_ADMIN_EMAIL=admin@example.com   # default
SEED_ADMIN_PASSWORD=Password1!       # default
SEED_ADMIN_NAME=Admin                # default
SEED_ORG_NAME="My Workspace"         # default
```

---

## Demo accounts

After running `pnpm db:seed-demo`, five accounts are available:

| Name | Email | Role | Responsibilities |
|---|---|---|---|
| Alex Chen | `alex.chen@codeplans.local` | Owner | Eng manager of Platform; architect (area `api`) on API; code owner of Plan Engine, Auth Service, PostgreSQL |
| Sarah Kim | `sarah.kim@codeplans.local` | Admin | Eng manager of API; architect (area `schema`) on Platform |
| Mike Jones | `mike.jones@codeplans.local` | Editor | Contributor; code owner of Web Application and UI Component Library |
| Lisa Wang | `lisa.wang@codeplans.local` | Editor | Architect of Platform; eng manager of Mobile; code owner of Search, Analytics DB, Android App |
| James Lee | `james.lee@codeplans.local` | Viewer | — |

Every password is `Password1!`. The demo workspace includes 3 products, 15 assets, 11 code plans and ~65 tasks, plus versioned specs, open reviews, anchored discussion and two evidence gaps, so each role's My Work has something in it. Sign in as Mike for a code owner's view and Alex for an engineering manager's.

---

## Contributing

Contributions are welcome. To get started:

1. Fork the repo and create a feature branch
2. Make your changes — the SQLite local mode requires no cloud setup
3. Add or update tests in `tests/`
4. Open a pull request with a clear description

Please keep PRs focused. Bug fixes, test coverage improvements, and documentation updates are especially appreciated.

---

## Design Specs

Specs are native, product-owned documents stored as GFM Markdown. Create or link one from an asset's **Specs** tab or the plan/work-item panels, edit with version checks, and supersede a document when the approach changes. Recording a delivery pins the linked spec version to it; Asset Record shows current intent and delivery coverage separately.

Existing git URLs remain readable citations. Apply `pnpm db:migrate`, then preview their import with `pnpm specs:migrate --product=<product-id> --dry-run`; review the report before using `--apply`. Both SQLite and PostgreSQL have additive Drizzle migrations. Imports preserve source URLs, deduplicate within each product, and never overwrite later native edits on reruns.

See the [specs guide](docs/guides/using-specs.md) for editing, MCP, and migration details, or the [monorepo modeling guide](docs/guides/modeling-monorepos.md) for choosing asset boundaries.

---

## Connect an AI coding agent (MCP)

CodePlans ships an MCP server at `/api/mcp/mcp` (Streamable HTTP, bearer-token auth). Create an API key in **Settings → API Keys** with a scope of read-only, review only, author (create and edit work, never delete, archive, activate, ship or approve) or read + write; see [key scopes](docs/guides/ai-agents.md#connecting). The settings page shows these snippets with your host and freshly minted key pre-filled, for Claude Code, Cursor, Codex, GitHub Copilot, and Antigravity.

**Claude Code** (user scope — available in every project):

```bash
claude mcp add --scope user --transport http codeplans http://localhost:3000/api/mcp/mcp \
  --header "Authorization: Bearer cpk_your_key"
```

**Cursor** — add to `~/.cursor/mcp.json` (or `.cursor/mcp.json` per project), then enable under Settings → MCP:

```json
{
  "mcpServers": {
    "codeplans": {
      "url": "http://localhost:3000/api/mcp/mcp",
      "headers": { "Authorization": "Bearer cpk_your_key" }
    }
  }
}
```

**Codex CLI** — reads the bearer token from an environment variable rather than storing it in `~/.codex/config.toml` directly:

```bash
export CODEPLANS_API_KEY="cpk_your_key"
codex mcp add codeplans \
  --url http://localhost:3000/api/mcp/mcp \
  --bearer-token-env-var CODEPLANS_API_KEY
```

**GitHub Copilot CLI**:

```bash
copilot mcp add --transport http codeplans http://localhost:3000/api/mcp/mcp \
  --header "Authorization: Bearer cpk_your_key"
```

In VS Code's Copilot Chat instead, add the same URL/header under a `"servers"` entry in `.vscode/mcp.json` with `"type": "http"`.

**Antigravity** — add to `~/.gemini/config/mcp_config.json` (note the field is `serverUrl`, not `url`), then reload MCP servers from the agent panel:

```json
{
  "mcpServers": {
    "codeplans": {
      "serverUrl": "http://localhost:3000/api/mcp/mcp",
      "headers": { "Authorization": "Bearer cpk_your_key" }
    }
  }
}
```

**Agent skills** — CodePlans publishes [agent skills](docs/guides/agent-skills.md) for its workflows (`/codeplans-model`, `/codeplans-context`, `/codeplans-work`, `/codeplans-log`, `/codeplans-spec`, `/codeplans-close-plan`, `/codeplans-release`, `/codeplans-check-record`, `/codeplans-my-work`, `/codeplans-capture`). In Claude Code, the plugin installs them and connects the MCP server in one go; it asks for your CodePlans URL and API key:

```text
/plugin marketplace add SylonZero/CodePlans
/plugin install codeplans@codeplans
```

For any other agent (or Claude Code without the plugin), install the skills with `npx skills add SylonZero/CodePlans` and connect the server as above.

Your agent can then read specs, plans, work items, and tech debt and (with a write-scope key) create, revise, supersede, and link specs, model products, assets, and dependencies, manage plans end-to-end (create, target assets, activate/complete), file work items, manage tasks, and record branch/PR status on plan assets. Keys act as your user, so org access rules and mirrored-field protections apply unchanged. See [`docs/specs/mcp-server-spec.md`](docs/specs/mcp-server-spec.md).

### Command-line tool

`codeplans` uses the same endpoint and API keys from your terminal: see what's waiting on you, script plans and tasks, and set up products, assets, dependencies and responsibilities from a manifest with `codeplans apply`.

```bash
npm install -g @codeplans/cli
codeplans login --url https://acme.codeplans.app --key cpk_…
codeplans me
```

See the [CLI guide](docs/guides/cli.md).

---

## Roadmap

**Next**

- [ ] Publish a release's notes to GitHub from CodePlans (see the [asset record spec](docs/specs/asset-record-spec.md))
- [ ] AI-assisted effort estimation

**Shipped.** The [release notes](https://github.com/SylonZero/CodePlans/releases) have every version in full.

- **v0.7.31 — The whole record workflow over MCP:** read a product's record in one call, correct an earlier check, edit one spec section, cancel a plan, and see who can be assigned
- **v0.7.29 — Restricted products stay private:** mentions, notifications, pickers and the activity feed follow who can open a product
- **v0.7.25–v0.7.28 — A record that stays true** (see [asset history and record](docs/guides/asset-history.md#history-and-record)): core features with every delivery that built them, changes captured when a plan or release closes, and checks against the code that a person accepts
- **v0.7.27 — The Wiki as a map** (see the [wiki guide](docs/guides/product-wiki.md)): a map of the product's assets, asset pages with core features and a work register, feature pages, and ⌘K
- **v0.7.23–v0.7.24 — Work items planned as tasks:** ordered steps on a work item, before or inside a code plan, and `/codeplans-work` for the whole coding workflow
- **v0.7.13–v0.7.19 — Reviews with an agent:** a ranked review queue over MCP, decisions recorded with where they came from, a voice toolset, and review-only and author API keys
- **v0.7.12 — Closing the loop:** completing a plan or shipping a release resolves the work items it delivered
- **v0.7.9 — Restricted products:** limit a product to selected members
- **v0.7.7 — Command-line tool:** [`@codeplans/cli`](docs/guides/cli.md), with product setup from a manifest
- **v0.7.5 — Gated reviews:** nothing starts without an approval of the current version
- **v0.7.1–v0.7.3 — Outside reports, search and skills:** import and triage external issues, global search, published [agent skills](docs/guides/agent-skills.md)
- **v0.7.0 — Deploy anywhere:** one image for Railway, Fly.io or Docker, on SQLite or Postgres
- **v0.6.0–v0.6.2 — Collaboration loop** (see the [design](docs/specs/collaboration-review-notifications-spec.md)): responsibilities, reviews pinned to a version, anchored comments, My Work, and notifications in-app, by email and in Slack

<details>
<summary>Earlier versions (v0.1.5 to v0.5.3)</summary>

- Product & asset CRUD forms — shipped in v0.1.5 (side panels & quick modals)
- Code Plan create/edit flows — shipped in v0.1.5
- Task create/edit panel + inline status updates — shipped in v0.1.5
- Team invite flow (invite, change role, remove)
- **v0.2.0 — Schema foundations & single-team cleanup:** work items + plan links, per-asset plan rows (branch/PR fields), repo paths, provenance columns; default-org bootstrap, org-membership access model
- **v0.2.1 — Work items & tech debt UI:** backlog views, debt register by asset/area, activity feed (event log)
- **v0.2.2 — Dependency mapping & impact analysis;** analytics wired to real data
- **v0.2.3 — Integrations framework** + first connector (GitHub Issues), pull-only sync
- **v0.2.4 — Task-level sync & mixed plans;** PR auto-linking
- **v0.2.5 — GitLab Issues connector** (incl. self-hosted instances)
- **v0.3.0 — Write-back:** plan-completion comments on mirrored tracker issues; deprecated plan array columns dropped
- **v0.3.1 — MCP server:** API-key auth, for Claude Code and Claude Desktop
- **v0.3.2 — MCP management tools:** products, assets, dependencies, plan lifecycle/targets
- **v0.3.4 — Linked design specs:** Spec URL on plans/work items, read-only in-app markdown rendering (private repos via connection tokens)
- **v0.3.5–v0.3.9 — Agent-driven modeling & spec polish:** modeling guidance in MCP tools + monorepo modeling guide, re-runnable modeling (reconcile + dedup), docs-corpus capture support, spec rendering in work-item panels, paginated list views
- **v0.3.10–v0.3.16 — Editing & workflow UX:** auto-save panels, inline row editing, quick-add & bulk select, invite emails, My Work view, task scheduling dates, plan-centric task editing; paste-able integration tokens encrypted at rest
- **v0.3.17 — Jira / Asana / Linear connectors** (pull-only mirror), edit-connection UI, "Me" filters
- **v0.3.18–v0.3.23 — UI refinement:** agent connect snippets beside API key generation, light/dark/system theme switcher, Code Plan detail redesign, plan assignees derived from task assignment, Work Items filters + reworked Tech Debt Register, persisted view preferences
- **v0.3.24–v0.3.25 — Asset ownership & detail page:** code owners (routing & visibility), asset detail page with notes/ideation doc
- **v0.3.26–v0.3.29 — Rich text editing:** TipTap editor (markdown + GFM canonical) and markdown rendering for plan descriptions; MCP connect snippets for Codex, Copilot & Antigravity
- **v0.4.0 — Derived asset history:** History tab on assets — plans delivered, work items resolved, debt movement, projected from existing data
- **v0.4.1 — Releases:** delivery grouping above code plans with per-asset version stamps, derived work-item rollups (release notes), ship lifecycle
- **v0.4.2 — Version-structured history & design log:** version ladder on asset history, user/agent-authored design notes, plan-side release picker, MCP release tools
- **v0.4.3 — AI drafting (feature-flagged):** release notes & design notes drafted from delivered work, always landing in an editor
- **v0.4.4 — Asset Record (Phase A):** per-asset capabilities register with delivery lineage, graduation from resolved work items, derived known-issues/debt sections, tombstoned removals, `get_asset_record` + `graduate_work_item` MCP tools (41 total)
- **v0.4.5 — Asset Atlas** (see [`docs/specs/asset-atlas-spec.md`](docs/specs/asset-atlas-spec.md)): top-level Assets view — a live system map (products as columns, dependency edges, health/debt/activity lenses, blast-radius hover) plus grid and sortable table views
- **v0.4.6 — Layers & model boundaries** (see [`docs/specs/layers-and-boundaries-spec.md`](docs/specs/layers-and-boundaries-spec.md)): asset `layer` field with display-time type defaults, Atlas layer columns (auto for single-product scope), `move_asset` model refactoring, boundary rule + layer taxonomy in the MCP modeling guide 
- **[v0.4.7 — Native Specs](https://github.com/SylonZero/CodePlans/releases/tag/v0.4.7):** first-class versioned specs, asset/plan/work-item associations, pinned delivery receipts, legacy URL import, and consistent GFM rendering
- **[v0.5.0 — Product Wiki](https://github.com/SylonZero/CodePlans/releases/tag/v0.5.0):** full-window asset pages and document readers, product-wide search, contextual links, versions, timestamps, and creator/editor attribution
- **[v0.5.1 — Deletion, cascade safety & audit trail](https://github.com/SylonZero/CodePlans/releases/tag/v0.5.1):** MCP delete tools for tasks, work items, plans & releases with blast-radius disclosure; confirmation dialogs on every destructive UI action; a centralized audit log covering every mutation across the UI and MCP; standardized creator/updater attribution with a data backfill for pre-existing rows; role-based delete authorization (org owner/admin vs. creator-or-assignee-only for everyone else); and a fixed privilege-escalation gap in team role management
- **[v0.5.2 — Asset archive & attribution visibility](https://github.com/SylonZero/CodePlans/releases/tag/v0.5.2):** Asset delete replaced with a reversible archive/soft-delete tombstone — hidden from lists/pickers/Atlas but nothing referencing it is touched — plus `archive_asset`/`restore_asset` MCP tools disclosing reference counts; `createdById`/`updatedById` now exposed through the query layer (plans, tasks, work items, releases), closing a gap from v0.5.1 where attribution was backfilled but never surfaced to readers
- **[v0.5.3 — Product archive & hardened authorization](https://github.com/SylonZero/CodePlans/releases/tag/v0.5.3):** Product hard-delete replaced with the same archive/soft-delete tombstone, the highest blast radius in the schema — nothing beneath a product (assets, plans, releases, work items, specs) is touched, it just stops resolving until restored; `archive_product`/`restore_product` MCP tools; typed-name confirmation with a full blast-radius breakdown in the UI; and a closed access-control gap where `updateAssetAction` had no check that the asset was actually accessible to the caller. Completes the deletion & audit initiative started in v0.5.1

</details>

See [`docs/app-spec.md`](docs/app-spec.md) for the full current state of the app, and [`docs/specs/design-spec-v3.md`](docs/specs/design-spec-v3.md) for the target design and detailed roadmap.

---

## License

MIT — see [LICENSE](LICENSE).

---

Built by [Sai Prakash](https://github.com/SylonZero) · [Sign up for the beta](https://codeplans.ai)
