# Agent Skills

CodePlans publishes a set of agent skills: short instructions that teach a
coding agent the CodePlans workflows (model a repo, read an asset's story
before changing it, plan and carry out the work, log it, keep specs current,
close plans, ship releases, check a record against the code). They use the [MCP server](ai-agents.md), so the
agent needs a
CodePlans API key either way.

The skills live in [`plugins/codeplans/skills`](../../plugins/codeplans/skills)
and follow the open [Agent Skills](https://agentskills.io) format, so they
work in Claude Code, Codex, Cursor, GitHub Copilot and other agents that
support it.

## Install

### Claude Code: the plugin (recommended)

The plugin installs every skill and connects the MCP server for you:

```text
/plugin marketplace add SylonZero/CodePlans
/plugin install codeplans@codeplans
```

From a shell, the same commands are `claude plugin marketplace add
SylonZero/CodePlans` and `claude plugin install codeplans@codeplans`.

Claude Code then asks for two settings: your **CodePlans URL** (for example
`https://acme.codeplans.app` or `http://localhost:3000`, with no trailing
slash) and an **API key** from **Settings → API Keys**. The key is stored as
a secret, not in your settings file. Change them later with `/plugin configure
codeplans@codeplans`.

If you already added the server with `claude mcp add`, you can keep that and
install only the skills with the command below; installing the plugin as
well would connect a second copy of the server.

### Any agent: `npx skills`

```sh
npx skills add SylonZero/CodePlans
```

The [`skills`](https://github.com/vercel-labs/skills) tool asks which skills
and which agents to install for, then copies them into the agent's skills
folder (`.claude/skills/`, `.agents/skills/` and so on). Useful options:

| Option | Effect |
|---|---|
| `--list` | Show the skills without installing |
| `--skill codeplans-log` | Install one skill (repeat for more) |
| `-a claude-code` | Install for one agent |
| `-g` | Install for your user rather than this project |

This installs the skills only. Connect the MCP server yourself as described
in [Connecting](ai-agents.md#connecting); the **Settings → API Keys** page has
a snippet for each agent.

## Update

The skills change when CodePlans does, so update them when you upgrade your
instance. They describe the tools of the current release; on an older server,
an agent may be told to use a tool that isn't there yet.

- **Claude Code plugin:** `claude plugin marketplace update codeplans`, then
  `claude plugin update codeplans@codeplans`, and restart Claude Code. To get
  updates automatically, turn on auto-update for the `codeplans` marketplace
  under `/plugin` → **Marketplaces**.
- **`npx skills`:** `npx skills check` shows what is out of date, and
  `npx skills update` updates it. Add `-g` for skills you installed with `-g`.
  This replaces the installed files, so keep a copy of any you edited.

## The skills

A typical change runs `/codeplans-context` → `/codeplans-work` →
`/codeplans-close-plan`. Use `/codeplans-log` instead when the work was done
before anyone planned it.

| Skill | Use it to |
|---|---|
| `/codeplans-model` | Inventory a repo or monorepo and model it as a product, assets and dependency edges. Proposes only the delta, so it's safe to re-run. See [Modeling Monorepos](modeling-monorepos.md). |
| `/codeplans-context` | Before a change, read what CodePlans knows about the assets involved: owners, dependents, history, design notes, specs, debt and open issues. Read-only. |
| `/codeplans-work` | Start and carry out tracked work: find or file the work item, plan it as ordered tasks, put it in a code plan, ask for a review where one is required, and keep task and PR status current while coding. |
| `/codeplans-log` | At the end of a session, record the plan, tasks, branch and PR status, and the debt and follow-ups found. Updates an existing plan rather than duplicating it. See [Logging Work](logging-work.md). |
| `/codeplans-spec` | Read, create, revise or supersede a spec and link it to assets, work items and plans. See [Native Specs](using-specs.md). |
| `/codeplans-close-plan` | Finish a plan with one confirmation: resolve what it delivered, update what each asset's record says it does, and add design notes (revising linked specs). |
| `/codeplans-release` | Create a release, attach its plans, stamp asset versions, record what it changed and ship it. See [Releases & Versions](releases-and-versions.md). |
| `/codeplans-check-record` | Compare what an asset's record says it does with its code, and propose corrections. Also drafts the first core features for an asset that has none. See [Checking the record against the code](asset-history.md#checking-the-record-against-the-code). |
| `/codeplans-my-work` | Show what's waiting on you, pick the next thing to do, and work through your reviews. |
| `/codeplans-capture` | Import an existing docs folder as plans, work items and native specs. See [Capturing a Docs Corpus](capturing-docs.md). |

Agents also pick a skill on their own when a request matches its description,
so "log this in CodePlans" runs `/codeplans-log` without the slash command.

Every skill that writes asks before the steps people would want to check:
`/codeplans-model` and `/codeplans-capture` propose changes before making
them, `/codeplans-work` shows you the plan before activating it, and
`request_review`, `complete_plan` and `ship_release` always need your
go-ahead. `/codeplans-check-record` files its changes as proposals, which do
nothing until a person accepts them.

### Which API key

| Key | What the skills can do with it |
|---|---|
| Read/write | Everything |
| Author | Everything except activating and completing plans, approving, activating and superseding specs, deciding changes to asset records (it can propose them), creating products, archiving or moving assets, and changing releases. The agent does the rest and tells you what is left to do in the app |
| Review | `/codeplans-context` and the review sweep in `/codeplans-my-work`, except ratifying an approval given elsewhere |
| Read-only | `/codeplans-context`, and reading with the others |

## Customising

The skills are plain markdown. To adapt one (say, the docs layout table in
`/codeplans-capture`), install it with `npx skills add` and edit the copy in
your agent's skills folder, or fork the repository and point the commands
above at your fork.

## For contributors

`tests/plugins/codeplans.test.ts` checks that every skill's frontmatter is
valid, that each skill names only MCP tools the server registers, and that the
two manifests agree. When you add, rename or remove an MCP tool, or change
what one refuses, update the skills in the same change. The plugin has no
`version` on purpose: Claude Code then treats each commit as a new version,
while a pinned one would hold back every edit until it was bumped. Run
`claude plugin validate .` to check the manifests the
way Claude Code reads them.
