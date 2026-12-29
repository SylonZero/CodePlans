# Asset History & the Design Log

Open any asset and the **History** tab shows its story, newest first: releases
that shipped it (with version tick marks), plans delivered to it (with their
branch/PR chips), work items resolved against it, tech-debt opened and paid
down, spec arrivals and revisions, and design notes recorded along the way. A sticky **version ladder**
anchors into the timeline; the asset header shows the current version from the
latest shipped release.

The design principle: **history that must be manually maintained will rot;
history projected from work already recorded cannot.** Almost everything on
the timeline is derived from data you were already entering — plans, work
items, releases. The one authored layer is the design log.

## What appears automatically

| Entry | Source |
|---|---|
| 🚀 Version stamp | A shipped [release](releases-and-versions.md) that versioned this asset |
| 📋 Plan delivered | A completed plan that targeted the asset (`code_plan_assets`), with branch/PR chips |
| ✅ Work item resolved | A resolved feature/bug/UX item with this asset set |
| 📑 Spec linked or updated | Durable snapshots of spec title, type, and version, with plan/work-item anchors when applicable; unlinking does not erase them |
| ↑ / ↓ Debt movement | Tech-debt items opened or resolved on the asset; each version segment shows its net debt delta |

Anything not yet shipped in a release accrues under an **Unreleased** segment
at the top — visible drift is the nudge to cut the next release.

## The design log

Derived history says *what changed*; the design log says *what it meant*. A
design note is a short, durable entry — "moved retry logic behind the outbox,
because…" — anchored optionally to the release and/or plan that motivated it.

- **Add design note** on the History tab: title, markdown body, optional
  release/plan anchors.
- Notes render inline in the timeline with an expandable body and full
  attribution. Notes recorded by coding agents carry an **agent badge** plus
  the API key owner's name — machine-drafted, human-verifiable.
- The asset's freeform *Notes* document is unchanged and complementary: it's
  the forward-looking scratchpad; the design log is the backward-looking
  record.

## Let your agents keep it

The highest-leverage habit: the coding agent that just implemented a plan is
the best-informed author of "what this changed about the asset's design," at
exactly the moment it knows. The MCP `record_design_note` tool exists for
this, and its description prompts agents to record one note per significantly
changed asset after completing a plan. Before starting new work, agents can
call `get_asset_history` to read the asset's whole story in one call.

With [AI drafting](ai-agents.md#ai-drafting) enabled, the design-note panel
can also draft a note from a completed plan's context — into the editor, for
your review, never auto-saved.

## Revising a spec with a design note

A design note explains a decision retrospectively; a [spec](using-specs.md)
describes the intended behavior. MCP `record_design_note` can update both in
one transaction: provide `revisesSpecId` and `revisedSpecBody`, with
`expectedSpecVersion` to reject a stale edit. The timeline receives separate
note and spec-revision entries linked to each other. Note text never silently
replaces a spec body, and a failed revision rolls back the note too.

## History and Record

History is the diary. [Asset Record](../specs/asset-record-spec.md) shows
what the asset does now, under **Core features**. Each lists the deliveries that
built it: the work item that introduced it, then any that improved it.

The record is kept up to date when work finishes. **Mark Complete** on a plan
and **Mark Shipped** on a release ask what each delivered feature or enhancement
changed:

| Choice | What it does |
|---|---|
| Improves an existing core feature | Adds a line to that feature, and leaves its title and description alone unless you change them |
| New core feature | Adds one to the asset |
| No change to what the asset does | Records that you looked, and asks no more |
| Decide later | Finishes the plan anyway. The item waits on the Record tab |

Your choices are saved when you submit; there is no second approval.

### Proposed changes

An agent can propose changes but can't make them. They appear above Core
features as **Proposed changes**, with the current text beside the proposed
text, the work items behind them and the evidence. Accept one, edit it first, or
reject it with a reason. Anyone who can edit the asset can decide, and its
owners see waiting proposals in [My Work](my-work.md). If the core feature
changed after a proposal was made, you see its current text before you accept.
Decisions appear in History under **Record**.

### Releases and specs

A delivery's release follows its plan, so attaching the plan to a release later
fills it in. A separate section compares current spec versions with versions
confirmed by delivery.

### Checking the record against the code

Text goes out of date when nobody updates it. In a checkout of the asset's
repository, ask your agent to run `/codeplans-check-record`. It reads the code
on the default branch and proposes one of these for each core feature:

| Proposal | Meaning |
|---|---|
| Still true | The code does what the text says |
| Updates the description | The asset still does it, but the text is wrong |
| Removes | The asset no longer does it. It moves to **Previously** when you accept |

It also proposes core features the record is missing, and matches delivered
items to them. For an asset with an empty record it drafts about 5 to 10. When
the code doesn't do what a delivered spec promises, or has a defect, it files a work item
instead, because the record only holds what is true now.

Each proposal names the files and commit that were read. **Confirm all** accepts
the "still true" ones together; the rest you decide one at a time. Accepting any
of them sets the date shown as **Checked**, here and on the feature's
[Wiki](product-wiki.md) page. Open a core feature to see the commit, and
whether it changed since.

Running the check again on the same code files nothing new, so it is safe to
repeat. The exception is a check that got something wrong: the agent can file a
correction for the same commit, with a note on what was missed. CodePlans doesn't read your repository itself; the agent does.
