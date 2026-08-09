// ============================================================================
// Action handler service — the core integration layer.
// Exposes:
//   POST /actions/trigger-workflow-run   (Hasura Action: triggerWorkflowRun)
//   POST /actions/approve-step           (Hasura Action: approveStep)
//   POST /webhooks/:workflow_id/:secret  (inbound webhook trigger)
//   POST /events/leads-insert            (Hasura Event Trigger -> database_event)
//   POST /scheduled/run-due-workflows    (Hasura cron trigger -> scheduled)
// ============================================================================
require('dotenv').config();
const express = require('express');
const { triggerWorkflowRun } = require('./lib/trigger');
const { approveStep } = require('./lib/approve');
const { runDueScheduledWorkflows } = require('./lib/scheduler');
const { pool } = require('./lib/db');

const app = express();
app.use(express.json());

function callerUserId(req) {
  // nhost/Hasura forwards the caller's session vars on Action requests
  // when forward_client_headers: true is set.
  return (
    req.body?.session_variables?.['x-hasura-user-id'] ||
    req.headers['x-hasura-user-id']
  );
}

// ---------------------------------------------------------------------------
// triggerWorkflowRun Action
// ---------------------------------------------------------------------------
app.post('/actions/trigger-workflow-run', async (req, res) => {
  try {
    const userId = callerUserId(req);
    const { workflow_id } = req.body.input;
    if (!userId) return res.status(401).json({ message: 'Not authenticated' });

    const result = await triggerWorkflowRun({
      workflowId: workflow_id,
      userId,
      triggerType: 'manual',
    });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 400).json({ message: err.message });
  }
});

// ---------------------------------------------------------------------------
// approveStep Action
// ---------------------------------------------------------------------------
app.post('/actions/approve-step', async (req, res) => {
  try {
    const userId = callerUserId(req);
    const { step_run_id } = req.body.input;
    if (!userId) return res.status(401).json({ message: 'Not authenticated' });

    const result = await approveStep({ stepRunId: step_run_id, approverUserId: userId });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 400).json({ message: err.message });
  }
});

// ---------------------------------------------------------------------------
// Webhook trigger — inbound endpoint external systems call to start a run.
// Auth model: the URL embeds the trigger's per-workflow random secret
// (workflow_triggers.webhook_secret), never the caller's identity, since
// external systems have no Hasura session. The secret is validated against
// the DB and the associated org's owner/editor check is skipped (webhook
// callers act as the org, not as a specific user) but quota + org existence
// are still enforced identically to the manual path.
// ---------------------------------------------------------------------------
app.post('/webhooks/:workflow_id/:secret', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `select id from workflow_triggers
       where workflow_id = $1 and webhook_secret = $2 and type = 'webhook'`,
      [req.params.workflow_id, req.params.secret]
    );
    if (rows.length === 0) return res.status(404).json({ message: 'Unknown webhook' });

    const result = await triggerWorkflowRun({
      workflowId: req.params.workflow_id,
      userId: null,
      triggerType: 'webhook',
    });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 400).json({ message: err.message });
  }
});

// ---------------------------------------------------------------------------
// Database-event trigger — fired by a Hasura Event Trigger on INSERT into a
// watched table (e.g. `leads`). Starts every workflow whose trigger config
// names this table.
// ---------------------------------------------------------------------------
app.post('/events/leads-insert', async (req, res) => {
  try {
    const { rows: triggers } = await pool.query(
      `select workflow_id from workflow_triggers
       where type = 'database_event' and config->>'table' = 'leads'`
    );
    const results = [];
    for (const t of triggers) {
      results.push(
        await triggerWorkflowRun({
          workflowId: t.workflow_id,
          userId: null,
          triggerType: 'database_event',
        })
      );
    }
    res.json({ started: results.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

// ---------------------------------------------------------------------------
// Scheduled trigger — polled every 5 min by a Hasura cron trigger; starts
// any workflow whose cron config is due.
// ---------------------------------------------------------------------------
app.post('/scheduled/run-due-workflows', async (req, res) => {
  try {
    const results = await runDueScheduledWorkflows();
    res.json({ started: results.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

const port = process.env.PORT || 4001;
app.listen(port, () => console.log(`Action handler listening on :${port}`));
