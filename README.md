# AI Agent Workflow Builder

A mini n8n for chaining AI agent steps, built on nhost + Hasura + PostgreSQL + GraphQL,
with a Next.js frontend and a small Node/Express service that hosts the Hasura Actions
(`triggerWorkflowRun`, `approveStep`) and the webhook/scheduled/event trigger endpoints.

> **Honesty note:** this repo was assembled in a sandboxed environment with no outbound
> network access, so nothing here has been deployed live — you'll need to run the steps
> below yourself (roughly 15–20 minutes: `nhost up`, apply the SQL, apply Hasura metadata,
> deploy the action handler somewhere reachable, `vercel deploy` the frontend). Everything
> is written to work end-to-end once wired up; treat this as a ready-to-deploy repo rather
> than a demo you can click through immediately.

## Repo layout

```
db/migrations/0001_init.sql        -- full Postgres schema (tables, enums, view, fn)
hasura/metadata/databases/.../tables.yaml   -- Layer 1 permissions (org + role scoping)
hasura/metadata/actions.yaml       -- Action/event-trigger/cron-trigger definitions
actions/handler/                   -- Node/Express service: the Action handler
  index.js                         -- HTTP routes
  lib/trigger.js                   -- triggerWorkflowRun + step executor (core engine)
  lib/approve.js                   -- approveStep (Layer 2 gate check + resume)
  lib/steps.js                     -- llm_call / http_request / db_write / notify / branch
  lib/mutations.js                 -- Layer 2 step-type gating for workflow create/edit
  lib/scheduler.js                 -- scheduled-trigger polling logic
web/                                -- Next.js frontend
  pages/login.js                   -- nhost auth
  pages/index.js                   -- dashboard: org switcher, workflow list, quota, Run
  pages/workflow/[id].js           -- workflow builder: steps, trigger, save
  pages/run/[id].js                -- live run view: subscription + approve UI
  lib/graphql.js                   -- all queries/mutations/subscriptions
  lib/nhost.js                     -- nhost + urql client wiring
WRITEUP.md                          -- schema reasoning, permission layers, pause/resume
```

## Setup

### 1. nhost project
```
npm install -g nhost
nhost login
nhost init
nhost up
```
This gives you local Postgres + Hasura + Auth. Grab the local Hasura endpoint/admin secret
from the CLI output.

### 2. Schema
```
psql "$DATABASE_URL" -f db/migrations/0001_init.sql
```

### 3. Hasura metadata
Copy `hasura/metadata/*` into your nhost project's `nhost/metadata/` (or use
`hasura metadata apply` from the Hasura CLI pointed at the local endpoint), then track all
tables/relationships and apply the permissions in `tables.yaml`. Apply `actions.yaml` for
the Action, Event Trigger, and cron trigger definitions — replace `{{ACTION_BASE_URL}}`
with wherever you deploy the handler (step 4), e.g. via ngrok while developing locally:
```
ngrok http 4001
```

**On the session variables in `tables.yaml`:** the permission filters reference array
session variables like `X-Hasura-User-Org-Ids`, `X-Hasura-EditorPlus-Org-Ids`, and
`X-Hasura-Owner-Org-Ids`. These aren't in the JWT by default — configure an nhost
[custom JWT claim](https://docs.nhost.io/authentication/jwt) (via a Postgres function or
Hasura Auth hook) that computes, per user, the arrays of org ids where they're any member,
editor+, and owner respectively, from `org_members`. This keeps every Layer-1 check a plain
row filter with no per-request DB round trip. If you'd rather not set up custom claims,
the commented-out fallback filter in `org_members`' select permission shows the simpler
(slower) join-based equivalent — apply the same pattern to the other tables.

### 4. Action handler
```
cd actions/handler
cp .env.example .env   # fill in DATABASE_URL, HASURA_GRAPHQL_ADMIN_SECRET, LLM_API_KEY (optional)
npm install
npm run dev
```
Without `LLM_API_KEY` set, `llm_call` steps use a disclosed stub (an 800ms simulated delay
and a canned response) — see `lib/steps.js:runLlmCall`.

### 5. Frontend
```
cd web
cp .env.local.example .env.local   # fill in your nhost subdomain/region + Hasura URLs
npm install
npm run dev
```
Deploy to Vercel with the same env vars set as project environment variables, plus
`NEXT_PUBLIC_HASURA_GRAPHQL_URL` / `NEXT_PUBLIC_HASURA_WS_URL` pointed at your live
nhost project once you promote past local dev (`nhost deploy`).

### 6. Seed two orgs for the Final Task demo
Org membership isn't self-service (by design — Layer 1 owner-only). After two users sign
up via `/login`, insert rows directly into `org_members` (Hasura console, admin role) to
make one an owner of Org A and the other an owner of Org B.

## Running the Final Task scenario
1. As Org A's owner, build a workflow with an `llm_call`, an `http_request`, a
   `conditional_branch` keyed off the LLM output, and an `approval_gate`, plus a `webhook`
   trigger (owner-only step/trigger types — this exercises Layer 2 at creation time).
2. Click **Run** (manual trigger) — watch `pages/run/[id].js` stream step statuses live via
   the `step_runs` subscription, including `awaiting_approval`.
3. Approve the gate as an editor/owner in Org A — the run resumes and the subscription
   updates without a refresh.
4. `curl -X POST https://<handler>/webhooks/<workflow_id>/<webhook_secret>` to start the
   same workflow the second way (grab the secret from the `workflow_triggers` table — it's
   deliberately excluded from the GraphQL API's selectable columns).
5. Log in as the Org B user: confirm Org A's workflows/runs/step_runs don't appear in any
   query, and that querying `step_runs` or calling `approveStep` with Org A's `step_run_id`
   pasted in directly returns nothing / a 403 — see `WRITEUP.md` for why that holds even
   under direct ID guessing.
