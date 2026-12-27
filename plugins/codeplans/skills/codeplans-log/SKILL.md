---
name: codeplans-log
description: Record the engineering work from this session or branch in CodePlans (code plan, tasks, branch and PR status, work items for debt and follow-ups). Use at the end of a coding session, after opening a PR, or whenever the user asks to log, document or track the work in CodePlans. Safe to re-run.
---

# Log this work in CodePlans

Uses the CodePlans MCP server. If its tools (such as `list_code_plans`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

Document the work discussed in this session. If there is none, inspect the
current branch: its log, the diff against the default branch, and any open
PR/MR. Then:

1. **Find the product and assets**: `list_products`, then `get_product`. If an
   asset that was clearly worked on is missing, tell the user. Don't create
   assets here; that's `/codeplans-model`'s job.
2. **Find or create the code plan**: call `list_code_plans` first, and update
   a matching plan rather than creating a duplicate. For a new plan
   (`create_code_plan`): a type that fits the change; a description of 2-5
   paragraphs (problem, approach, out of scope); `targetAssetIds` for every
   asset the change touches. If the repo holds a spec document for the change,
   store it with `create_spec` and connect it with `link_spec`
   (`relationshipType` `creates`, `revises` or `references`). Never write a
   plan's `specUrl`; it is deprecated.
3. **Record delivery**: `update_plan_asset` for each targeted asset with the
   branch, PR/MR URL, `prStatus` and a short note. In a monorepo, put the PR
   URL on the primary asset and use `notes` on the others.
4. **Work items this plan delivers**: find the features, bugs or debt the
   work addresses (`list_work_items`, `create_work_item` if there is none) and
   link them with `link_work_item_to_plan`. Linking means this plan delivers
   the item.
5. **Tasks**: break each linked item into the technical steps that built it,
   or will, with `plan_work_item`: at least one task per item, in the order to
   do them. Use `create_task` with `codePlanId` only for work that belongs to
   the plan itself (setup, installs, a release step). Assign by email where
   known, then `update_task_status` to `done` for what has landed.
6. Call `activate_plan` if work is underway. It refuses while an open linked
   item has no tasks; plan that item rather than overriding. In a gated
   product it also needs an approval, and so does moving a task to
   `in_progress` or `done`: record everything else, tell the user, and offer
   to open a review with `request_review`.
7. **Follow-ups**: `create_work_item` for anything discovered but not done:
   `tech_debt` (with `assetId` and `area`) for known gaps, `bug` for defects,
   `feature` or `enhancement` for the rest. Leave them **unlinked** and open;
   they need no tasks until someone picks them up.
8. If the plan's work is fully shipped and merged, offer to close it out with
   `/codeplans-close-plan`, which completes the plan, resolves the items it
   delivered and records design notes. Don't call `complete_plan` from here:
   on its own it leaves those items open.
9. Finish with `get_code_plan` and show the user the result to verify.

This records work after the fact. To plan and track it from the start, use
`/codeplans-work`.

If a call is refused because the key is author-only (it can't activate or
complete plans), do the rest, then tell the user which step is left for them
to do in the app.
