---
name: codeplans-check-record
description: Check what CodePlans says an asset does against its code, and propose corrections. Confirms core features that still hold, fixes or removes ones that don't, adds missing ones, and drafts the first core features for an asset whose record is empty. Use when the user asks whether an asset's record is right or up to date, wants its core features filled in, or wants a CodePlans record checked against a repository. Safe to re-run.
---

# Check an asset's record against its code

Uses the CodePlans MCP server. If its tools (such as `get_asset_record`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

The record says what an asset does **today**, as a list of core features
(`capabilities`). You propose changes to it; a person decides. Work on one
asset at a time.

## 1. Pick the asset and find its code

- Take the asset the user named, or match the current folder to an asset's
  `repoPath` with `get_product`. If they asked for a whole product, start with
  the assets whose records are empty or were never checked.
- `get_asset` gives `repositoryUrl` and `repoPath`. Check that this checkout is
  that repository. If the description names other folders that belong to the
  asset, include them. If the code isn't here, say so and stop; never check a
  record from memory or from documentation alone.
- Read the **default branch**, up to date with its remote. Work on a feature
  branch isn't delivered yet.
- Note the commit: the last one that touched the asset's paths, in full.
  `git log -1 --format=%H origin/main -- <paths>`. Use it as
  `evidence.commit` in every change, so commits elsewhere in the repository
  don't make this asset look unchecked.

## 2. Read what is already known

- `get_asset_record`: the capabilities, active and removed, with their
  `revision`, `verifiedCommit` and deliveries; `candidates`, the delivered
  items nobody has recorded; and `activeSpecs`.
- `list_record_proposals` with `status: all`: what is waiting, and what was
  rejected and why.

**Stop here if there is nothing to check.** When every active capability has
this commit as its `verifiedCommit` and none has `changedSinceCheck`, tell the
user the record was already checked at this commit. Only go on to
`candidates`. If proposals from this same commit are still waiting, show those
instead of filing more.

## 3. Compare the record with the code

For each active capability, find the code that does it and propose exactly one
change:

| What the code shows | `kind` | Send |
|---|---|---|
| It does what the text says | `verify` | |
| It does it, but the text is wrong or misleading | `update` | The full new `description`, and a `title` only if that is wrong too |
| It no longer does it | `remove` | A `summary` saying what replaced it, if anything |

Send `capabilityId`, `capabilityRevision` and `evidence` with each:
`commit`, one to five `files` that show it, and a `note` of a sentence or two
on what they show. Read the code before you write the note. Better wording is
not a reason for an `update`: if the text is true, `verify` it. If you can't
tell, propose nothing and say what you couldn't settle.

Then look for significant behaviour the record is missing, and use `add`:

- Something a user, caller or operator of the asset would name if asked what
  it does. Not a helper, a refactor, a library or an internal pattern.
- Not already covered by a capability, a waiting proposal, or a rejected or
  removed one, under any wording.
- A `title` for what it does ("Exports work items to CSV"), a `description` of
  two to four sentences on how it behaves today and its limits, and an `area`
  that matches those in use.

**Delivered items.** Go through `candidates`. Put the ones that built a
missing capability in the `workItemIds` of its `add`, oldest first. Use
`improve` for ones that made an existing capability better. Group the ones
that changed nothing about what the asset does into one `no_change`. Leave any
you can't place.

### First draft for an empty record

Propose about 5 to 10 capabilities that together say what the asset does. Look
at its entry points first: routes, commands, exported functions, jobs, tools.
Group by what it does, not by folder or by ticket. Fewer is fine for a small
asset. Attach the `candidates` that built each one.

## 4. File the changes

- Send them with `propose_record_changes`, up to 50 per call. Nothing in the
  record changes yet.
- Read the outcome of each. `already_pending`, `already_rejected` and
  `already_recorded` mean a decision exists: leave it alone. Don't reword a
  rejected change to get it through. Fix and resend an `error`.
- **A gap between a spec and the code is a work item, not a record change.**
  Look only at `activeSpecs` with `deliveryState: delivered`; one that is
  `not_started` or `in_flight` is still a plan. If the code doesn't do what a
  delivered spec promises, `search` for an existing item, then
  `create_work_item` (`bug`, or `tech_debt` for a known shortcut) with the
  `assetId`, the spec section and the files, and `link_spec` it.

## 5. Show the result and ask

Give the user one short summary:

- how many core features still hold, by name
- each `update`, `remove` and `add` in plain words, with why
- how many delivered items are covered, and any you couldn't place
- work items you filed, and what you couldn't settle

Then ASK whether to accept them now or leave them for the asset's **Record**
tab, where they can be edited one by one. Record an answer with
`decide_record_proposals`: only the changes they said yes to, with their
wording in `edits`, or `reject` with their reason. A `changed` outcome means
the text was edited since: show the current text and ask again. Never accept a
change the person hasn't agreed to, however sure you are.

Proposing needs an author or read/write key, and recording decisions needs a
read/write key. With an author key, stop after filing and point to the Record
tab. Waiting proposals also appear in My Work for the asset's owners; if it has
none, say so.
