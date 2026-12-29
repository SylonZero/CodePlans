# Connecting an issue tracker

If your issues live in GitHub, GitLab, Jira, Asana or Linear, CodePlans can
mirror them as work items. You then plan and deliver them here while the
tracker stays in charge of the issue itself.

| | |
|---|---|
| **Comes in** | Issues, their status, labels and links. Milestones as plan tasks. Pull request status |
| **Goes out** | One comment on an issue when a plan that delivers it is completed. Nothing else |
| **When** | When someone presses **Sync now**, or links a milestone to a plan. There is no schedule and no webhook |

Only need to read issues from a public GitHub repository you don't own? You
don't need a connection. See
[Bringing in outside reports](ai-agents.md#bringing-in-outside-reports).

## Connect

A workspace owner or admin opens **Integrations → New Connection**, picks the
provider and the product the issues belong to, and enters:

| Provider | What to connect | Access token |
|---|---|---|
| GitHub | `owner/repo` | A token that can read the repository's issues and pull requests |
| GitLab | `group/project`, and the instance URL if you host it yourself | A token with `read_api` |
| Jira | Project key, such as `ENG`, and the site URL | `email:api_token` |
| Asana | The project's GID | A personal access token |
| Linear | Team key, such as `ENG` | An API key |

One connection covers one repository or project and fills one product. Add
another connection for the next repository.

**Completion comments** need a token that can write to issues. With a read-only
token everything else works and the comment is skipped.

**Where the token goes.** A pasted token is encrypted with a key derived from
`AUTH_SECRET` and never shown again. To keep it out of the database, leave the
token empty and give the name of an environment variable on the server, such
as `GITHUB_SYNC_TOKEN`. If `AUTH_SECRET` changes, paste the tokens again.

**Jira with a scoped token.** Use the Atlassian API URL,
`https://api.atlassian.com/ex/jira/<cloudId>`, instead of the site URL.

Then press **Sync now**. Editors, admins and owners can sync; only owners and
admins can add, edit or remove a connection.

## What a sync does

Each issue becomes a work item marked **untriaged**, so the team decides
whether it is accepted. The type comes from its labels:

| Label | Type |
|---|---|
| `bug` | Bug |
| `enhancement` | Enhancement |
| `ux`, `design` | UX |
| `tech-debt`, `tech debt`, `debt` | Tech debt |
| `feature`, or none of these | Feature |

The tracker owns the title, description, status and labels, so those are
read-only here. The asset, area, severity, triage decision, tasks, plans and
specs are yours, and a sync never touches them.

Later syncs bring in what changed since the last one. Once a day a sync also
checks for issues that were deleted or moved away, and marks their work items
**Gone from** the tracker. They are kept, not deleted.

If a sync fails, the connection shows the error and admins are notified once.

## Link a milestone to a plan

On a code plan, **Link Milestone** picks a connection and one of its groups.
The issues in it become the plan's tasks, next to any you add yourself.

| Provider | The group |
|---|---|
| GitHub, GitLab | Milestone |
| Jira | Epic |
| Asana | Section |
| Linear | Project |

**Unlink** keeps the tasks and makes them ordinary ones you can edit.

## Pull request status

Paste a pull request's URL on a plan's **Assets & PRs** tab. When a GitHub or
GitLab connection covers that repository, each sync updates whether it is
open, draft, merged or closed. Jira, Asana and Linear have no pull requests.

## Changing or removing a connection

- **Rename it, change its product or replace its token** at any time. A blank
  token keeps the current one.
- **Its repository or project can't change** once it has mirrored something,
  because issue numbers would point at the wrong issues. Add a new connection.
- **Removing it** keeps the work items and stops the updates. Connect the same
  repository again and they are picked up where they were, not duplicated.

## Limits

- GitHub and GitLab read up to about 1,000 results per sync, starting with the
  ones that changed longest ago. On GitHub, pull requests count toward that. In
  a larger repository, the connection says there is more to import: press
  **Sync now** again, and it continues where it stopped.
- GitHub, GitLab and Asana groups bring in the first 100 results of a
  milestone or section.
- The check for deleted issues is skipped for a repository with 5,000 or more
  results.
- Assignees are not matched to people in CodePlans.
- Closing or resolving something here never changes the tracker.
