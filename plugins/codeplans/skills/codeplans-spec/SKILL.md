---
name: codeplans-spec
description: Read, create, revise, supersede or approve a CodePlans spec and connect it to the assets, work items and plans it governs. Use when implementing against a spec, writing a new spec, recording the user's approval of specs, or when the code has diverged from a spec and the spec needs updating.
---

# Work with CodePlans specs

Uses the CodePlans MCP server. If its tools (such as `get_spec`) aren't
available, stop and tell the user to connect CodePlans first: create a key
under **Settings → API Keys** and run
`claude mcp add --transport http codeplans https://<your-codeplans>/api/mcp/mcp --header "Authorization: Bearer cpk_…"`.

Specs are product-owned, versioned markdown documents. CodePlans owns the
body; a git URL is only provenance.

## Before implementing a spec

1. Find it: `list_specs(productId)` or `search` with `types: ["spec"]`.
2. `get_spec` for the current body, version, status, supersession pointers
   and associations. Implement against the current version, and note it.
3. If the spec is `draft` or `in_review`, tell the user: it may not be agreed
   yet.
   For a long spec, `get_spec_outline` lists the sections and
   `get_spec_section` reads one at a time. `diff_spec` shows what changed
   between two versions.
4. Plan the work before coding with `/codeplans-work`: each work item the spec
   covers becomes ordered tasks in a code plan. Link the spec to that plan.

## Writing a new spec

1. `create_spec` with `productId`, `title`, `body` (GitHub-flavoured
   markdown), `specType` (`feature`, `ux`, `api`, `schema`, `architecture`,
   `workflow`, `test`, `integration`, `ops` or the team's own label) and
   optional `area`. New specs start as `draft`. When importing a file from
   the repo, pass `sourceType: git_import` and `sourceUrl`; the spec then
   starts in review for a person to check.
2. `link_spec` to every asset, work item and plan it governs. Plan links
   declare a `relationshipType`: `creates` (the plan builds it), `revises`
   (the plan changes it) or `references`. Asset and work item links take
   none. Link a shared spec rather than copying its text into plan
   descriptions.

## Changing a spec

- **Revision** (same approach, updated details): `update_spec` with the new
  `body`, a `changeSummary`, and `expectedVersion` set to the version you
  read, so a concurrent edit is rejected rather than overwritten. Changing
  the title or body creates a new version, and approvals of the old text go
  stale.
- **One section of a long spec**: read it with `get_spec_section`, then
  `update_spec_section` with its full new text, starting with the heading, and
  the `version` you read as `expectedVersion`. `mode: insert_after` adds a new
  section after that one instead. Each call makes a new version, so change many
  sections with one `update_spec`.
- **New approach**: `supersede_spec` with `oldId` and `newBody`. It creates a
  new draft, carries the associations over, and marks the old spec
  superseded.
- **Status only**: `update_spec` with `status` saves in place without a new
  version. Don't activate a spec on the user's behalf unless they ask. In a
  gated product it can't be activated until an approval covers its current
  version.
- If the change comes with finished work on an asset, prefer
  `record_design_note` with `revisesSpecId` and `revisedSpecBody` (see
  `/codeplans-close-plan`) so the note and the revision are linked.

## Reviewing and approving specs

- To ask for a review, finish the text first (a later edit needs a new
  approval), then ASK and call `request_review` with `subjectType: spec`, the
  spec's id as `subjectId` and a short `note`. Reviewers are suggested from
  the product's responsibilities and notified; if nobody is suggested, ask
  the user who should review and pass `reviewerEmails`. `get_review` shows
  who still has to decide.
- To approve, the user states it per spec and you record it with
  `approve_spec`, passing the version they read as `expectedVersion`. With
  `activate: true` an approved spec is activated through the normal checks;
  one still waiting on other required reviewers stays as it is and is
  reported in `stillWaitingOn`. Work that went ahead on an approval given
  elsewhere is ratified: `ratified: true` plus a `ratificationNote` saying
  who approved, when and through what channel.
- Other decisions on an open review: `decide_review`. Reviewers:
  `add_reviewers`, `remove_reviewer`, `withdraw_review`.
- `list_specs` with `needsApproval: true`, `reviewState` or `deliveryState`
  finds specs to look at; for a ranked worklist use `get_review_queue` and
  follow the review sweep in `/codeplans-my-work`.
- Never record a decision the user has not stated for that spec. Every
  decision you record is shown as recorded through an agent, with their key.

Never write `specUrl` on a plan or work item; it is deprecated.

If a call is refused because the key is author-only (it can't activate,
approve or supersede specs), do the rest, then tell the user which step is
left for them to do in the app.
