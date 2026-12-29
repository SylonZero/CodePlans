---
name: codeplans-close-plan
description: Close out a finished CodePlans code plan. Confirms delivery, drafts what the work changed in each asset's record, and after one yes completes the plan, resolves its work items, updates the record and adds design notes. Use when a plan's PRs have merged and the user wants to wrap it up.
---

# Close out a code plan

Uses the CodePlans MCP server. If its tools (such as `get_code_plan`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

1. **Find the plan**: the one discussed, or `list_code_plans` for the product
   with `fields: compact`. Rows with `stale` set look finished but were never
   closed (`all_tasks_done`, or `release_shipped`); offer those first. Read the plan
   with `get_code_plan`.
2. **Check it's really done.** Every target asset should have a merged PR
   (`update_plan_asset` with `prStatus: merged` where you can confirm it) and
   every task should be `done` or deliberately dropped. Report anything open
   and ask how to proceed. Unfinished pieces can become work items
   (`create_work_item`) rather than blocking completion. A linked item with
   no tasks was never planned; ask whether it was really delivered.
   If the plan was abandoned, not delivered, ASK and use `cancel_plan` instead,
   put the reason on it with `add_comment`, and sort out the open items it lists.
3. **Sort the linked work items.** `get_code_plan` lists them in
   `linkedWorkItems`. The ones still `open`, `planned` or `in_progress` keep
   counting as open after the plan completes unless you resolve them. Split
   them into delivered (resolve) and real follow-ups (leave open). An item
   also linked to another draft or active plan stays open unless this plan
   finished it.
4. **Draft what changed in the record.** The record says what each asset does
   today, as a list of core features (`capabilities`). For each asset with a
   delivered `feature` or `enhancement`, read `get_asset_record` (compact) and the
   merged changes, then draft one entry per delivered item in `recordChanges`:
   - `improve`, with the `capabilityId`: an existing core feature now does
     more. Prefer this whenever one already covers the area. Give a one-line
     `summary` of what was added. Send a new `description` only if the current
     text is no longer true.
   - `add`: the asset does something no core feature covers. Write the `title`
     as what it does now, not as the task that built it. Several items that
     built one thing together share one entry in `workItemIds`.
   - `no_change`: nothing about what the asset does changed.

   Each entry needs `workItemIds`. When an item has several linked specs, add
   the `specId` it delivered. An item with no asset can't be recorded: propose
   an asset for it (`update_work_item`). Bugs, tech debt and items already in
   the record need no entry.
5. **Show one summary and ASK once.** List the items to resolve, the record
   changes in plain words ("Improves *Search*: filters by owner"), the items
   that stay open and why, and any spec the plan creates or revises that is
   still draft or in review. Say that completing the plan posts comments on
   linked tracker issues.
6. **On a yes, make one call**: `complete_plan` with `resolveLinkedWorkItems`
   (the ids of the delivered items), `recordChanges` and
   `acceptRecordChanges: true`. If the person changed an entry, send their
   version. If they agreed to complete the plan but not to the record changes,
   leave `acceptRecordChanges` out: the changes are filed for someone to decide
   on the asset's Record tab. Never set it without a yes to those entries.
7. **Read the result.** `resolvedWorkItems` is what closed,
   `skippedWorkItems` says why something didn't, `openLinkedWorkItems` is
   still open, `recordChanges` has an outcome per entry, and
   `unrecordedWorkItems` are delivered items nobody has decided on. Report
   anything that didn't go through.
8. **Design notes**: for each significantly changed asset,
   `record_design_note` with `assetId`, `codePlanId`, a `title`, and a one
   paragraph `body` on what changed structurally and why. Skip assets with
   only trivial changes. If the work changed what a linked spec says, pass
   `revisesSpecId`, `revisedSpecBody` (the full updated markdown) and
   `expectedSpecVersion` (read with `get_spec`), so the note and the spec
   revision are saved together.
9. If the plan belongs in a release, suggest `/codeplans-release`. If an
   asset's record was empty or looked out of date, suggest
   `/codeplans-check-record` for it.

Completing a plan and accepting record changes need a read/write key. With an
author-only key, do the checks and design notes, file the record changes with
`propose_record_changes`, then tell the user to complete the plan in the app,
where the dialog starts from what you filed.
