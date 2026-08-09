const { pool, HttpError, requireOrgRole } = require('./db');
const { executeFrom } = require('./trigger');

/**
 * approveStep — Layer 2 gating.
 * This is a mid-execution decision (not a plain row write) so it cannot be a
 * database permission alone: we must (a) look up which org this step_run
 * belongs to, (b) confirm the approver is owner/editor *in that org*, and
 * only then (c) resume execution from the following step.
 */
async function approveStep({ stepRunId, approverUserId }) {
  if (!approverUserId) throw new HttpError(401, 'Not authenticated');

  const client = await pool.connect();
  let runId, orgId, steps, resumeIndex, priorOutput;
  try {
    await client.query('begin');

    const { rows } = await client.query(
      `select sr.id, sr.workflow_run_id, sr.org_id, sr.status, sr.position,
              wr.workflow_id
       from step_runs sr
       join workflow_runs wr on wr.id = sr.workflow_run_id
       where sr.id = $1 for update`,
      [stepRunId]
    );
    if (rows.length === 0) throw new HttpError(404, 'Step run not found');
    const sr = rows[0];

    if (sr.status !== 'awaiting_approval') {
      throw new HttpError(400, `Step is not awaiting approval (status: ${sr.status})`);
    }

    // Layer 2 check — must be owner/editor in THIS step's org, re-verified
    // here rather than trusted from any earlier request.
    await requireOrgRole(client, approverUserId, sr.org_id, 'editor');

    await client.query(
      `update step_runs set status = 'succeeded', approved_by = $2, approved_at = now(), finished_at = now()
       where id = $1`,
      [stepRunId, approverUserId]
    );
    await client.query(
      `update workflow_runs set status = 'running' where id = $1`,
      [sr.workflow_run_id]
    );

    const { rows: allSteps } = await client.query(
      `select id, position, type, config from workflow_steps
       where workflow_id = $1 order by position asc`,
      [sr.workflow_id]
    );

    runId = sr.workflow_run_id;
    orgId = sr.org_id;
    steps = allSteps;
    resumeIndex = sr.position + 1;

    const { rows: srRow } = await client.query(
      `select output from step_runs where workflow_run_id = $1 and position = $2`,
      [sr.workflow_run_id, sr.position]
    );
    priorOutput = null; // approval_gate itself has no meaningful "output" to thread forward

    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // resume execution (outside the transaction, same pattern as trigger.js)
  await executeFrom(runId, orgId, steps, resumeIndex, priorOutput);

  const { rows: final } = await pool.query(`select status from step_runs where id = $1`, [stepRunId]);
  return { step_run_id: stepRunId, status: final[0].status };
}

module.exports = { approveStep };
