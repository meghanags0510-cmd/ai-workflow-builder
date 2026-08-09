-- ============================================================================
-- AI Agent Workflow Builder — core schema
-- Run against the nhost/Hasura Postgres instance.
-- ============================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- organizations & membership
-- ---------------------------------------------------------------------------
create table organizations (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  quota_period_start date not null default date_trunc('month', now())::date,
  quota_allowed     integer not null default 1000,   -- calls allowed per period
  quota_used        integer not null default 0,       -- calls used this period
  created_at        timestamptz not null default now()
);

create type org_role as enum ('owner', 'editor', 'viewer');

create table org_members (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  -- user_id maps to nhost/hasura auth.users(id)
  user_id     uuid not null,
  role        org_role not null default 'viewer',
  created_at  timestamptz not null default now(),
  unique (org_id, user_id)
);

create index idx_org_members_user on org_members(user_id);
create index idx_org_members_org on org_members(org_id);

-- ---------------------------------------------------------------------------
-- workflows / steps / triggers
-- ---------------------------------------------------------------------------
create table workflows (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  name        text not null,
  description text,
  created_by  uuid not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index idx_workflows_org on workflows(org_id);

create type step_type as enum (
  'llm_call', 'http_request', 'db_write', 'notify',
  'conditional_branch', 'approval_gate'
);

create table workflow_steps (
  id           uuid primary key default gen_random_uuid(),
  workflow_id  uuid not null references workflows(id) on delete cascade,
  position     integer not null,          -- execution order, 0-indexed
  type         step_type not null,
  config       jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  unique (workflow_id, position)
);

create index idx_steps_workflow on workflow_steps(workflow_id);

create type trigger_type as enum ('manual', 'webhook', 'scheduled', 'database_event');

create table workflow_triggers (
  id           uuid primary key default gen_random_uuid(),
  workflow_id  uuid not null references workflows(id) on delete cascade,
  type         trigger_type not null,
  config       jsonb not null default '{}'::jsonb,  -- e.g. cron expr, watched table
  -- secret used to authenticate inbound webhook calls (never exposed via GraphQL select)
  webhook_secret uuid default gen_random_uuid(),
  created_at   timestamptz not null default now()
);

create index idx_triggers_workflow on workflow_triggers(workflow_id);

-- ---------------------------------------------------------------------------
-- runs
-- ---------------------------------------------------------------------------
create type run_status as enum ('pending', 'running', 'paused', 'succeeded', 'failed', 'cancelled');

create table workflow_runs (
  id            uuid primary key default gen_random_uuid(),
  workflow_id   uuid not null references workflows(id) on delete cascade,
  org_id        uuid not null references organizations(id) on delete cascade, -- denormalized for fast/permission-safe filtering
  status        run_status not null default 'pending',
  triggered_by  uuid,                 -- user id, null for non-manual triggers
  trigger_type  trigger_type not null default 'manual',
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  error         text
);

create index idx_runs_workflow on workflow_runs(workflow_id);
create index idx_runs_org on workflow_runs(org_id);

create type step_run_status as enum ('pending', 'running', 'succeeded', 'failed', 'awaiting_approval', 'skipped');

create table step_runs (
  id            uuid primary key default gen_random_uuid(),
  workflow_run_id uuid not null references workflow_runs(id) on delete cascade,
  step_id       uuid not null references workflow_steps(id) on delete cascade,
  org_id        uuid not null references organizations(id) on delete cascade, -- denormalized, permission scoping
  position      integer not null,
  type          step_type not null,
  status        step_run_status not null default 'pending',
  input         jsonb,
  output        jsonb,
  error         text,
  attempt_count integer not null default 0,
  approved_by   uuid,
  approved_at   timestamptz,
  started_at    timestamptz,
  finished_at   timestamptz
);

create index idx_step_runs_run on step_runs(workflow_run_id);
create index idx_step_runs_org on step_runs(org_id);

-- ---------------------------------------------------------------------------
-- aggregation: org usage view (used as a Hasura computed field / related object)
-- ---------------------------------------------------------------------------
create view org_usage_summary as
select
  o.id as org_id,
  o.quota_allowed,
  o.quota_used,
  (o.quota_allowed - o.quota_used) as quota_remaining,
  round(o.quota_used::numeric / nullif(o.quota_allowed, 0) * 100, 1) as quota_pct_used,
  (
    select avg(extract(epoch from (wr.finished_at - wr.started_at)))
    from workflow_runs wr
    where wr.org_id = o.id and wr.finished_at is not null
  ) as avg_run_duration_seconds
from organizations o;

-- ---------------------------------------------------------------------------
-- helper function: is caller a member of an org with role >= given role
-- used by Hasura permission row filters via session variables, kept here too
-- for the Action handler's own direct SQL checks
-- ---------------------------------------------------------------------------
create or replace function fn_user_role_in_org(p_user_id uuid, p_org_id uuid)
returns org_role
language sql stable as $$
  select role from org_members where user_id = p_user_id and org_id = p_org_id;
$$;

-- trigger to bump updated_at
create or replace function fn_touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger trg_workflows_touch before update on workflows
  for each row execute function fn_touch_updated_at();
