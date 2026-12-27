---
name: codeplans-my-work
description: Show what is waiting on the user in CodePlans (reviews to give, tasks in flight, work assigned to them, unread notifications), help pick the next thing to do, and run a review sweep that records the user's own review decisions. Use when the user asks what they should work on, what's on their plate, to catch up on CodePlans, or to work through their reviews.
---

# What's on my plate in CodePlans

Uses the CodePlans MCP server. If its tools (such as `get_my_work`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

1. `get_my_work` (optionally for one `productId`). To answer "what's new",
   pass `since` with the time of their last session; rows are then marked
   `isNew` or `isChanged`. It returns the same bands
   as the My Work page: `needsYou` (each with a verb, the reason it's theirs
   and a link; review items also carry the review queue's `section` and
   `rank`), `inFlight` (tasks grouped by plan, plans they own, specs
   they're writing) and `watching`.
2. `list_notifications` for anything unread that isn't already covered.
3. Summarise briefly, most urgent first: what needs them (reviews, decisions,
   blocked tasks), then what's in flight. Include links. Don't dump raw
   lists.
4. Suggest the next thing to pick up and offer to start it. When they choose
   a work item, task or plan, continue with `/codeplans-work`.
5. Only call `mark_notifications_done` for the notifications the user says
   they've dealt with. For "not now", `snooze_notifications` hides them until
   a date.
6. If reviews are a large part of it, offer a review sweep (below).

## Review sweep

When the user wants to work through reviews (catch up on specs, clear their
review backlog, ratify work that went ahead):

1. `get_review_queue` with no arguments. It returns a summary, never the
   whole queue: sections with counts (`blocking`, `look_again`, `catch_up`,
   `requested`, `unrequested`, `optional`), the next 5 items in rank order
   and a `suggestedPass` (the top items by rank, counted by section in rank
   order). Tell the user what is waiting, by section, and propose a pass.
2. Take the next few items in rank order (drill down with `section`, `lens`,
   `limit` and `cursor`). For each, read the subject with `get_spec` or
   `get_code_plan`, its bundle (a plan and its specs arrive together, specs
   first). `diff_spec` shows what changed in a spec: with no versions given,
   since the one they last decided on (`look_again` rows); with `fromVersion`
   set to `version` minus `versionsBehind`, since the one the work was built
   from. Summarise what it commits to and what was actually delivered, and
   say why it is ranked there (the row's `why`).
3. The user states a decision for each item. Record exactly those: specs
   with `approve_spec` (several at once, each with the version they read;
   `activate: true` only if they ask), anything with an open review with
   `decide_review`. When the approval was given outside CodePlans, ask for a
   ratification note (who approved, when, through what channel) and pass
   `ratified: true` with it.
   To put a requested review off, `defer_review_item` takes the row's
   `reviewId` and `until` a date or `untilChanged`; `undefer_review_item`
   brings it back.
4. Fetch the next few. Stop when the user does.
5. Report what was recorded, what is still waiting on other reviewers
   (`stillWaitingOn`, `waitingOn`) and what failed, with the reason.

Never record a decision the user has not stated for that item: no "approve
the rest", no inferring approval from silence or from a summary they liked.
Every decision you record is stored and shown as recorded through an agent
with their API key. If a row has `canDecide: false`, say why (its `note`:
a read-only or author-only key, or the product blocks agent decisions) and give them the
`url` to decide in the app.
