const { pool } = require('./db');
const { triggerWorkflowRun } = require('./trigger');

// Very small cron matcher: config = { cron: "*/5 * * * *" } evaluated against
// "now"; for the demo we support a simplified "every N minutes" form and an
// explicit next_run_at timestamp stored in config, whichever is present.
async function runDueScheduledWorkflows() {
  const { rows: triggers } = await pool.query(
    `select workflow_id, config from workflow_triggers where type = 'scheduled'`
  );
  const now = new Date();
  const started = [];

  for (const t of triggers) {
    const nextRunAt = t.config?.next_run_at ? new Date(t.config.next_run_at) : null;
    const dueNow = nextRunAt ? nextRunAt <= now : true; // no schedule set -> run every poll (demo-friendly)
    if (!dueNow) continue;

    started.push(
      await triggerWorkflowRun({ workflowId: t.workflow_id, userId: null, triggerType: 'scheduled' })
    );

    if (t.config?.interval_minutes) {
      const next = new Date(now.getTime() + t.config.interval_minutes * 60000);
      await pool.query(
        `update workflow_triggers set config = config || jsonb_build_object('next_run_at', $2::text)
         where workflow_id = $1 and type = 'scheduled'`,
        [t.workflow_id, next.toISOString()]
      );
    }
  }
  return started;
}

module.exports = { runDueScheduledWorkflows };
