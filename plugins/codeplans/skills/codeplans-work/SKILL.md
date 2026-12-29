---
name: codeplans-work
description: Start and carry out coding work that is tracked in CodePlans. Finds or files the work item, plans it as ordered tasks, puts it in a code plan, gets any required review, then keeps task and PR status current while coding. Use when the user asks to implement, fix or pick up a work item, task or code plan, or to plan a change in CodePlans before coding.
---

# Work on something tracked in CodePlans

Uses the CodePlans MCP server. If its tools (such as `get_work_item`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

A work item says **what** is wanted. Its tasks say **how**: the technical
steps, in order. A code plan delivers one or more work items.

## Before coding

1. **Find the work.** `get_work_item` or `get_code_plan` if you have an id;
   otherwise `search`, then `list_work_items` for the product. If nothing
   matches, file it with `create_work_item`, titled as the outcome wanted. To
   put it in the user's name, pass the email from `whoami` as `ownerEmail`. If
   someone is already on it (tasks in progress, or an active plan with an
   open PR), tell the user before going on.
2. **Load the context** for the assets it touches: follow
   `/codeplans-context`.
3. **Plan the item as tasks.** Read the code first, then `plan_work_item`
   with the technical steps in the order to do them, at least one. Each task
   is one concrete change, named after what changes ("Add position column and
   backfill"), with the files or functions in its description. Include tests
   and docs. If the item already has tasks, continue from those; calling
   `plan_work_item` again adds what's missing, and `reorder_tasks` changes
   the order.
4. **Put it in a code plan.** Use the draft or active plan that should
   deliver it, or `create_code_plan` with a fitting `type`, the
   `targetAssetIds` it changes and the item in `workItemIds`. Add an item to
   an existing plan with `link_work_item_to_plan`. Linking means the plan
   delivers the item, so leave everything else unlinked. Work that serves the
   whole plan (setup, installs, a release step) goes on the plan itself:
   `create_task` with `codePlanId`.
5. **Show the user the plan** before activating it: the items, their tasks in
   order, and the assets affected.
6. **Activate it** with `activate_plan`. If it is refused:
   - *A linked item has no tasks*: plan that item, or
     `unlink_work_item_from_plan` if this plan won't deliver it. Set
     `allowUnplannedWorkItems` only when the user says to go ahead without a
     breakdown.
   - *The product uses a gated review workflow*: see "When a review is
     required".

## While coding

- Work the tasks in order. `update_task_status` to `in_progress` when you
  start one and `done` when it is finished and checked, not in one batch at
  the end. Starting an item's first task moves the item to in progress.
- If the approach changes, change the tasks: add steps with `create_task`
  (`workItemId`, and `afterTaskId` to place it) or edit them with
  `update_task`.
- For something you find but won't do now, `create_work_item` and leave it
  unlinked. Use `tech_debt` with its `assetId` and `area` for a known gap,
  `bug` for a defect.
- When you open or merge a PR, `update_plan_asset` on each asset it changes
  with the `branch`, `prUrl` and `prStatus`.

## When a review is required

In a gated product, a plan can't be activated and its tasks can't be started
until an approval covers the plan's current version. That applies to work
item tasks too, through the plan that delivers the item.

1. Finish the plan first. Changing its description, target assets, work
   items or linked specs afterwards needs a new approval.
2. ASK, then `request_review` with `subjectType: code_plan`, the plan's id as
   `subjectId` and a short `note`. It notifies the reviewers, who are
   suggested from the product's responsibilities. If nobody is suggested it
   fails: ask the user who should review and pass `reviewerEmails`. A draft
   spec the plan builds may need its own review.
3. `get_review` shows who still has to decide. Tell the user who that is, and
   stop there. Don't code around the gate, and never record an approval the
   user hasn't stated.

## Finishing

When every task of an item is done and it has been delivered, resolve it with
`update_work_item_status`, or leave it for the plan's close-out. Once the
PRs are merged, `/codeplans-close-plan` completes the plan and records what
changed. If the session ends earlier, leave the task and PR status accurate
so the next person or agent can continue.

If a call is refused because the key is author-only (it can't activate or
complete plans), do the rest, then tell the user which step is left for them
to do in the app.
