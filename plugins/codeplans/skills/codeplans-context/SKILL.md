---
name: codeplans-context
description: Before changing code, read what CodePlans knows about the assets involved (owners, dependents, history, design notes, specs, known debt and open issues). Use when starting work on a package, service or area of the codebase, or when the user asks why something is the way it is.
---

# Load context from CodePlans before a change

Uses the CodePlans MCP server (read-only tools). If its tools aren't
available, say so and continue without it; suggest connecting CodePlans with
a key from **Settings → API Keys**.

1. **Identify the assets.** Match the folders you're about to change against
   asset `repoPath`s: `list_products`, then `get_product`. `search` finds an
   asset, plan or work item by name. `get_product_record` shows what every asset
   does in titles, when you don't know which one covers a behaviour.
2. **Read each asset's story:**
   - `get_asset`: owners, dependency edges in both directions (who depends on
     it is your blast radius), and the plans touching it now.
   - `get_asset_history`: releases, delivered plans, design notes, debt
     movement, and spec arrivals and revisions.
   - `get_asset_record`: what the asset does today (capabilities with the
     `deliveries` that built them), open known issues, pattern decisions, and
     active specs. A spec whose `currentVersion` is ahead of its
     `deliveredThroughVersion` describes something not built yet. When that
     is null, `deliveryState` says whether the work was delivered. Trust the
     code over a capability with no `verifiedAt`, or with `changedSinceCheck`.
   - `get_tech_debt_register` for the product: what's known to be rotten.
3. **Check for work in flight**: `list_code_plans` for the product with
   `fields: compact`, and `list_work_items` with the `assetId`. If an active plan or an item
   already covers this change, use it rather than starting a parallel effort,
   and read it with `get_code_plan` or `get_work_item` to see which tasks are
   done.
4. **Read the specs** that govern the change with `get_spec`. For a long one,
   `get_spec_outline` lists the sections and `get_spec_section` reads the
   ones that matter.

Summarise for the user before you start: who owns it and who depends on it,
the decisions recorded in design notes that constrain the change, the specs
that apply, debt and open issues you'll touch, and any overlapping plan. Keep
it short, and quote the design notes that matter.

Don't write anything. To plan the change and track it while you code, continue
with `/codeplans-work`; to record work that is already done, use
`/codeplans-log`. If the record is empty or disagrees with the code, suggest
`/codeplans-check-record`.
