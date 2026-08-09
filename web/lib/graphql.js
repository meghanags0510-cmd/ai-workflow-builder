import { gql } from '@urql/core';

// Query: an org's workflows with steps, triggers, and most recent run status
export const ORG_WORKFLOWS = gql`
  query OrgWorkflows($orgId: uuid!) {
    workflows(where: { org_id: { _eq: $orgId } }, order_by: { created_at: desc }) {
      id
      name
      description
      created_at
      steps(order_by: { position: asc }) {
        id
        position
        type
        config
      }
      triggers {
        id
        type
        config
      }
      runs(order_by: { started_at: desc }, limit: 1) {
        id
        status
        started_at
        finished_at
      }
    }
    organizations(where: { id: { _eq: $orgId } }) {
      id
      name
      quota_allowed
      quota_used
    }
  }
`;

// Mutation: create a workflow with steps + triggers in one shot
export const CREATE_WORKFLOW = gql`
  mutation CreateWorkflow(
    $org_id: uuid!
    $name: String!
    $description: String
    $created_by: uuid!
    $steps: [workflow_steps_insert_input!]!
    $triggers: [workflow_triggers_insert_input!]!
  ) {
    insert_workflows_one(
      object: {
        org_id: $org_id
        name: $name
        description: $description
        created_by: $created_by
        steps: { data: $steps }
        triggers: { data: $triggers }
      }
    ) {
      id
    }
  }
`;

// Action: trigger a run (manual trigger)
export const TRIGGER_WORKFLOW_RUN = gql`
  mutation TriggerWorkflowRun($workflow_id: uuid!) {
    triggerWorkflowRun(workflow_id: $workflow_id) {
      workflow_run_id
      status
    }
  }
`;

// Action: approve a paused approval_gate step
export const APPROVE_STEP = gql`
  mutation ApproveStep($step_run_id: uuid!) {
    approveStep(step_run_id: $step_run_id) {
      step_run_id
      status
    }
  }
`;

// Subscription: live step-by-step progress for a run
export const STEP_RUNS_SUBSCRIPTION = gql`
  subscription StepRuns($workflow_run_id: uuid!) {
    step_runs(
      where: { workflow_run_id: { _eq: $workflow_run_id } }
      order_by: { position: asc }
    ) {
      id
      position
      type
      status
      output
      error
      attempt_count
      approved_by
      approved_at
      started_at
      finished_at
    }
    workflow_runs_by_pk(id: $workflow_run_id) {
      id
      status
      finished_at
      error
    }
  }
`;

export const MY_ORGS = gql`
  query MyOrgs {
    org_members {
      role
      organization {
        id
        name
      }
    }
  }
`;
