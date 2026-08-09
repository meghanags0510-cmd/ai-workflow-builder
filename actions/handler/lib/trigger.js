const { pool, HttpError, requireOrgRole } = require('./db');
const {
  withRetry, runLlmCall, runHttpRequest, runDbWrite, runNotify, evalConditionalBranch,
} = require('./steps');

/**
 * triggerWorkflowRun — the core Action handler.
 *
 * 1. Verifies caller is owner/editor in the workflow's org (skipped for
 *    non-manual triggers, which act with the org's own authority — the
 *    webhook secret / event-trigger membership already scoped that).
 * 2. Checks the org's quota isn't exhausted.
 * 3. Creates workflow_run + one step_run per step (all 'pending').
 * 4. Executes steps in order:
 *    - llm_call / http_request: real external call, retried once on failure
 *    - conditional_branch: evaluates against the previous step's output;
 *      can skip the following step
 *    - approval_gate: sets run to 'paused' and STOPS. A later call to
 *      approveStep resumes execution from here.
 *    - db_write / notify: executed directly (their creation was already
 *      gated to owner-authored steps at workflow-edit time — Layer 2)
 * 5. Updates step_runs/workflow_run status after every step so the
 *    `step_runs` subscription reflects progress live.
 * 6. On completion, increments org quota_used by 1 (one call per run,
 *    simplest billing unit — could be per llm_call/http_request instead).
 */
async function triggerWorkflowRun({ workflowId, userId, triggerType }) {
  const client = await pool.connect();
  try {
    await client.query('begin');

    const { rows: wfRows } = await client.query(
      `select id, org_id from workflows where id = $1 for update`,
      [workflowId]
    );
    if (wfRows.length === 0) throw new HttpError(404, 'Workflow not found');
    const orgId = wfRows[0].org_id;

    // ---- Layer 1: org + role check (manual trigger only; see docstring) ----
    if (triggerType === 'manual') {
      if (!userId) throw new HttpError(401, 'Not authenticated');
      await requireOrgRole(client, userId, orgId, 'editor'); // editor or owner; viewer blocked
    }

    // ---- quota check ----
    const { rows: orgRows } = await client.query(
      `select quota_allowed, quota_used from organizations where id = $1 for update`,
      [orgId]
    );
    const org = orgRows[0];
    if (org.quota_used >= org.quota_allowed) {
      throw new HttpError(429, 'Organization usage quota exhausted for this period');
    }

    // ---- load ordered steps ----
    const { rows: steps } = await client.query(
      `select id, position, type, config from workflow_steps
       where workflow_id = $1 order by position asc`,
      [workflowId]
    );
    if (steps.length === 0) throw new HttpError(400, 'Workflow has no steps');

    // ---- create the run + pending step_runs ----
    const { rows: runRows } = await client.query(
      `insert into workflow_runs (workflow_id, org_id, status, triggered_by, trigger_type)
       values ($1, $2, 'running', $3, $4) returning id`,
      [workflowId, orgId, userId, triggerType]
    );
    const runId = runRows[0].id;

    for (const s of steps) {
      await client.query(
        `insert into step_runs (workflow_run_id, step_id, org_id, position, type, status)
         values ($1, $2, $3, $4, $5, 'pending')`,
        [runId, s.id, orgId, s.position, s.type]
      );
    }

    await client.query('commit');

    // execute steps outside the transaction that created the run, so live
    // subscription updates are visible incrementally rather than all at once
    await executeFrom(runId, orgId, steps, 0, null);

    const { rows: finalRun } = await pool.query(
      `select status from workflow_runs where id = $1`,
      [runId]
    );
    return { workflow_run_id: runId, status: finalRun[0].status };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes steps[startIndex..] in order against runId, threading the prior
 * step's output forward. Stops (leaving status 'paused') on approval_gate.
 * Called both by triggerWorkflowRun (from 0) and by approveStep (resuming
 * after the approved gate).
 */
async function executeFrom(runId, orgId, steps, startIndex, priorOutputIn) {
  let priorOutput = priorOutputIn;
  let skipNext = false;

  for (let i = startIndex; i < steps.length; i++) {
    const step = steps[i];

    if (skipNext) {
      skipNext = false;
      await pool.query(
        `update step_runs set status = 'skipped', started_at = now(), finished_at = now()
         where workflow_run_id = $1 and step_id = $2`,
        [runId, step.id]
      );
      continue;
    }

    await pool.query(
      `update step_runs set status = 'running', started_at = now(), input = $3
       where workflow_run_id = $1 and step_id = $2`,
      [runId, step.id, JSON.stringify(priorOutput ?? null)]
    );

    try {
      if (step.type === 'approval_gate') {
        await pool.query(
          `update step_runs set status = 'awaiting_approval' where workflow_run_id = $1 and step_id = $2`,
          [runId, step.id]
        );
        await pool.query(`update workflow_runs set status = 'paused' where id = $1`, [runId]);
        return; // STOP — resumed later by approveStep
      }

      let output;
      let attempts = 1;

      if (step.type === 'llm_call') {
        const r = await withRetry(() => runLlmCall(step.config, priorOutput), { retries: 1 });
        output = r.result; attempts = r.attempt;
      } else if (step.type === 'http_request') {
        const r = await withRetry(() => runHttpRequest(step.config), { retries: 1 });
        output = r.result; attempts = r.attempt;
      } else if (step.type === 'db_write') {
        output = await runDbWrite(pool, step.config, orgId, priorOutput);
      } else if (step.type === 'notify') {
        output = await runNotify(step.config, priorOutput);
      } else if (step.type === 'conditional_branch') {
        output = evalConditionalBranch(step.config, priorOutput);
        if (output.branch === 'skip_next') skipNext = true;
      } else {
        throw new Error(`Unknown step type: ${step.type}`);
      }

      await pool.query(
        `update step_runs
         set status = 'succeeded', output = $3, attempt_count = $4, finished_at = now()
         where workflow_run_id = $1 and step_id = $2`,
        [runId, step.id, JSON.stringify(output), attempts]
      );
      priorOutput = output;
    } catch (err) {
      await pool.query(
        `update step_runs
         set status = 'failed', error = $3, attempt_count = attempt_count + 1, finished_at = now()
         where workflow_run_id = $1 and step_id = $2`,
        [runId, step.id, String(err.message || err)]
      );
      await pool.query(
        `update workflow_runs set status = 'failed', error = $2, finished_at = now() where id = $1`,
        [runId, String(err.message || err)]
      );
      return;
    }
  }

  // reached the end successfully
  await pool.query(
    `update workflow_runs set status = 'succeeded', finished_at = now() where id = $1`,
    [runId]
  );
  await pool.query(
    `update organizations set quota_used = quota_used + 1
     where id = $1`,
    [orgId]
  );
}

module.exports = { triggerWorkflowRun, executeFrom };
