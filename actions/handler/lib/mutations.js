const { HttpError } = require('./db');

// LAYER 2: which step/trigger types require the caller to be an owner
// (not just an editor) in the workflow's org. Called from the create/edit
// workflow flow — this is the authoritative check; the Hasura row
// permissions on workflow_steps/workflow_triggers are defense-in-depth only,
// since Hasura can't easily express "check owner-ness conditionally on the
// value of `type`" in a single declarative permission.
const OWNER_ONLY_STEP_TYPES = new Set(['db_write']);
const OWNER_ONLY_TRIGGER_TYPES = new Set(['webhook']);
// notify is also owner-only per spec:
OWNER_ONLY_STEP_TYPES.add('notify');

function assertStepTypeAllowed(stepType, callerRole) {
  if (OWNER_ONLY_STEP_TYPES.has(stepType) && callerRole !== 'owner') {
    throw new HttpError(403, `Only an org owner may add a '${stepType}' step`);
  }
}

function assertTriggerTypeAllowed(triggerType, callerRole) {
  if (OWNER_ONLY_TRIGGER_TYPES.has(triggerType) && callerRole !== 'owner') {
    throw new HttpError(403, `Only an org owner may add a '${triggerType}' trigger`);
  }
}

module.exports = { assertStepTypeAllowed, assertTriggerTypeAllowed };
