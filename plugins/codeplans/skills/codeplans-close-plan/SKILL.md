---
name: codeplans-close-plan
description: Close out a finished CodePlans code plan. Confirms delivery, completes the plan, records a design note on each significantly changed asset (revising linked specs), and graduates resolved features into the asset record. Use when a plan's PRs have merged and the user wants to wrap it up.
---

# Close out a code plan

Uses the CodePlans MCP server. If its tools (such as `get_code_plan`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

1. **Find the plan**: the one discussed, or `list_code_plans` for the product.
   Rows with `stale` set look finished but were never closed
   (`all_tasks_done`, or `release_shipped`); offer those first. Read the plan
   with `get_code_plan`.
2. **Check it's really done.** Every target asset should have a merged PR
   (`update_plan_asset` with `prStatus: merged` where you can confirm it) and
   every task should be `done` or deliberately dropped. Report anything open
   and ask how to proceed. Unfinished pieces can become work items
   (`create_work_item`) rather than blocking completion. A linked item with
   no tasks was never planned; ask whether it was really delivered.
3. **Decide which linked work items this plan delivered.** `get_code_plan`
   lists them in `linkedWorkItems`. The ones still `open`, `planned` or
   `in_progress` keep counting as open after the plan completes unless you
   resolve them. Split them into delivered (resolve) and real follow-ups
   (leave open). An item also linked to another draft or active plan stays
   open unless this plan finished it.
4. **Complete and resolve in one call**: ASK before calling `complete_plan`,
   because it posts completion comments to linked tracker issues. Pass
   `resolveLinkedWorkItems`: the ids of the delivered items, or `true` to
   resolve every linked open item that is not mirrored from a tracker, not on
   another open plan, and has no unfinished tasks. Read the result: `resolvedWorkItems` is what closed,
   `skippedWorkItems` says why something didn't, and `openLinkedWorkItems`
   is what is still open. Tell the user about anything left open and why.
5. **Design notes**: for each significantly changed asset,
   `record_design_note` with `assetId`, `codePlanId`, a `title`, and a one
   paragraph `body` on what changed structurally and why. Skip assets with
   only trivial changes. If the work changed what a linked spec says, pass
   `revisesSpecId`, `revisedSpecBody` (the full updated markdown) and
   `expectedSpecVersion` (read with `get_spec`), so the note and the spec
   revision are saved together.
6. **Graduate capabilities**: for each resolved `feature` or `enhancement`
   item, `graduate_work_item` puts it in the asset's capabilities register
   with its delivery lineage. When the item has several linked specs, pass
   `sourceSpecId`. Graduating again is harmless; it returns the original
   record.
7. Show the user the closed plan and the notes recorded. If the plan belongs
   in a release, suggest `/codeplans-release`.

Completing a plan and graduating items need a read/write key. With an
author-only key, do the checks and the design notes, then tell the user to
complete the plan in the app.
