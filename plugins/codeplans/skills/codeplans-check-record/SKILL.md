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
  `repoPath` with `get_product`. If they asked for a whole product, call
  `get_product_record` and start with the assets that have no `coreFeatures`,
  then those with ones that are `never_checked` or `changed_since_check`.
- `get_asset` gives `repositoryUrl` and `repoPath`. Check that this checkout is
  that repository. If the code isn't here, say so and stop; never check a
  record from memory, or from documentation about the code.
- **Settle the asset's paths.** Start with `repoPath` and add the other files
  and folders that clearly belong to it: ones its description names, and ones
  its entry points rely on that no other asset covers. Leave out folders that
  belong to another asset. Tell the user which paths you used.
- Read the **default branch**, up to date with its remote. Work on a feature
  branch isn't delivered yet.
- Note the commit: the last one that touched the asset's paths, in full.
  `git log -1 --format=%H origin/HEAD -- <paths>` (name the default branch if
  `origin/HEAD` isn't set). Use it as `evidence.commit` in every change, so
  commits elsewhere in the repository don't make this asset look unchecked.

## 2. Read what is already known

- `get_asset_record`: the capabilities, active and removed, with their
  `revision`, `verifiedCommit` and deliveries; `candidates`, the delivered
  items nobody has recorded; and `activeSpecs`.
- `list_record_proposals` with `status: all`: what is waiting, and what was
  rejected and why.

**Stop here if there is nothing to check.** A capability is up to date when it
has a `verifiedCommit`, no `changedSinceCheck`, and nothing in the asset's paths
differs since that commit apart from version bumps
(`git diff --stat <verifiedCommit> <commit> -- <paths>`). No `verifiedCommit`
means it was never checked. If all of them are up to date, say so and only go on
to `candidates`. If proposals from this same code are still waiting, show those
instead of filing more.

## 3. Compare the record with the code

For each active capability, find the code that does it and propose exactly one
change:

| What the code shows | `kind` | Send |
|---|---|---|
| It does what the text says | `verify` | |
| It does it, but the text is wrong, or is mostly notes about the work instead of what the asset does | `update` | The full new `description`, a `title` only if that is wrong too, and a `summary` of what was wrong |
| It no longer does it | `remove` | A `summary` saying what replaced it, if anything |

Send `capabilityId`, `capabilityRevision` and `evidence` with each:
`commit`, one to five `files` that show it, and a `note` of a sentence or two
on what they show. Read the code before you write the note. If the text is true
and says what the asset does, `verify` it, even if you would word it better. If
you can't tell, propose nothing and say what you couldn't settle.

When one capability covers several separate things, narrow it with an `update`
and `add` the others, and say so in each `summary`.

Then look for significant behaviour the record is missing, and use `add`:

- Something a user, caller or operator of the asset would name if asked what
  it does. Not a helper, a refactor, a library or an internal pattern.
- Not already covered by a capability, a waiting proposal, or a rejected or
  removed one, under any wording.
- Recorded once per product. When assets share a behaviour, it belongs to the
  one whose code does the work. An asset that offers it in its own way (a
  screen, a command, a tool) records only what is particular to that. Check
  `get_product_record` and the product's waiting proposals first.

Write the text so it stays true:

- A `title` for what it does ("Exports work items to CSV"), a `description` of
  two to four sentences or a short list on how it behaves today, and an `area`
  that matches those in use.
- Limits that are there by design belong in it. **Defects don't**: they become a
  work item (step 4), and the text would be wrong the day they are fixed.
- Leave out counts that grow with every addition, pull request numbers and who
  checked what.

**Delivered items.** Go through `candidates`. Put the ones that built or
improved a missing capability in the `workItemIds` of its `add`, oldest first.
Use `improve` for ones that made an existing capability better. If its text is
wrong too, put the new `description` in that `improve` instead of sending an
`update` as well. Group the ones
that changed nothing about what the asset does into one `no_change`. Leave any
you can't place.

### First draft for an empty or nearly empty record

Aim for about 5 to 10 capabilities that together say what the asset does. Look
at its entry points first: routes, commands, exported functions, jobs, tools.
Group by what it does, not by folder or by ticket. Fewer is fine for a small
asset. Attach the `candidates` that built each one.

## 4. File the changes

- Send them with `propose_record_changes`, up to 50 per call. Nothing in the
  record changes yet.
- Read the outcome of each. `already_pending`, `already_rejected` and
  `already_recorded` mean a decision exists: leave it alone. Don't reword a
  rejected change to get it through. Fix and resend an `error`.
- **When an earlier check at the same commit was wrong**, the change comes back
  `already_recorded`. Read the code again. If the text really is untrue, resend
  the `update` or `remove` with `correctsCheck: true`, the `files`, and a `note`
  on what the check missed. Never use it to reword text that is true.
- **What the code gets wrong is a work item, not a record change.** That covers a
  delivered spec the code doesn't meet, and any defect you run into. Confirm it
  in the code, `search` for an existing item, then `create_work_item` (`bug`, or
  `tech_debt` for a known shortcut) with the `assetId`, the files and what you
  saw. Say whether you reproduced it. If a spec promised it, `link_spec` it.
- For specs, look only at `activeSpecs` with `deliveryState: delivered` that are
  about this asset's own behaviour. One that is `not_started` or `in_flight` is
  still a plan. Name the ones you didn't read.
- When the code moved on from a spec on purpose, the spec is out of date, not
  the code. Tell the user, and suggest `/codeplans-spec`. Do the same for an
  asset description that is wrong, and offer to fix it with `update_asset`.

## 5. Show the result and ask

Give the user one short summary:

- how many core features still hold, by name
- each `update`, `remove` and `add` in plain words, with why
- how many delivered items are covered, and any you couldn't place
- work items you filed, specs or descriptions that are out of date, and what you
  couldn't settle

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
