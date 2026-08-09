# Write-up

## Schema reasoning
The core chain is `organizations → org_members → workflows → workflow_steps /
workflow_triggers`, and separately `workflows → workflow_runs → step_runs`. I denormalized
`org_id` onto `workflow_runs` and `step_runs` (rather than requiring a join through
`workflow_id → workflow_id → org_id` every time) specifically so that both the Hasura
permission filters and the Action handler's own SQL can scope by org in a single
indexed predicate — that denormalization is what makes the cross-org isolation cheap to
enforce consistently everywhere, instead of it being correct in the query builder but
forgotten in a raw SQL string somewhere. `step_runs` carries its own `status`, `attempt_count`,
`approved_by/approved_at` rather than reusing `workflow_runs` fields, because approval and
retry are per-step facts, not per-run facts — a run can have one step retried twice while
another succeeds on the first try, and the live subscription needs that granularity.

## How the two permission layers are enforced differently
**Layer 1** (org + role scoping — who can see/trigger a workflow at all) is enforced
almost entirely as **declarative Hasura row permissions**, filtering every table by the
caller's org membership via session variables derived from `org_members`. This is
intentionally *not* app code: it's the same guarantee on every query, mutation, and
subscription the frontend can construct, including ones I didn't anticipate — so an editor
in Org A structurally cannot see Org B's rows no matter what `where` clause they craft, and
no `_in`/`_eq` on a raw id can get around it because the filter is `AND`-ed in server-side
regardless of the client's filter.

**Layer 2** (step-type gating — `db_write`/`notify`/webhook triggers need owner, and
`approval_gate` needs a live role check) is **not** expressed as a Hasura permission,
because Hasura permissions can't cleanly say "this insert is allowed only if role=owner
*and* the row's `type` column equals one of these three specific values" — conditional-on-
value logic isn't what row/column permissions are built for. So Layer 2 lives in application
code that the frontend actually calls: `assertStepTypeAllowed`/`assertTriggerTypeAllowed`
in `lib/mutations.js` at workflow-authoring time, and — the case the spec calls out
specifically — the `approveStep` Action handler re-checking the approver's org role
server-side before writing anything, because that's a mid-execution decision no static
permission could express. The narrow Hasura insert permissions on `workflow_steps` /
`workflow_triggers` (editor+/owner+) are kept as defense-in-depth, but the authoritative
check is in the handler.

## Approval-gate pause/resume
`triggerWorkflowRun` creates the run and all `step_runs` rows up front (all `pending`),
then executes steps in a loop, threading each step's output into the next as `priorOutput`.
When it reaches an `approval_gate` step it sets that `step_runs` row to `awaiting_approval`,
sets `workflow_runs.status = 'paused'`, and **returns** — nothing is polling or blocking;
the process simply stops there and the DB is the source of truth. `approveStep` is invoked
later, as an independent request, potentially minutes or days after and by a different
server instance: it re-fetches the step's org, re-runs the Layer 2 role check, writes
`approved_by/approved_at`, flips the run back to `running`, and calls the same step-executor
function (`executeFrom`) starting at `position + 1`. Because every status write happens via
`UPDATE ... WHERE id = $1` against Postgres and the frontend subscribes directly to
`step_runs`/`workflow_runs`, the pause and the eventual resume are both visible to the
subscription live, with no polling or refresh on the client.
