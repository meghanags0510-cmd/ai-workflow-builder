import { useRouter } from 'next/router';
import { useSubscription, useMutation } from 'urql';
import { STEP_RUNS_SUBSCRIPTION, APPROVE_STEP } from '../../lib/graphql';

export default function RunView() {
  const router = useRouter();
  const { id } = router.query;
  const [{ data, fetching, error }] = useSubscription({
    query: STEP_RUNS_SUBSCRIPTION,
    variables: { workflow_run_id: id },
    pause: !id,
  });
  const [, approveStep] = useMutation(APPROVE_STEP);

  if (!id || fetching && !data) return <p className="page">Connecting to live run...</p>;
  if (error) return <p className="page error">{error.message}</p>;

  const run = data?.workflow_runs_by_pk;
  const stepRuns = data?.step_runs || [];

  async function handleApprove(stepRunId) {
    const res = await approveStep({ step_run_id: stepRunId });
    if (res.error) alert(res.error.message);
  }

  return (
    <div className="page">
      <h1>Run {id}</h1>
      {run && <span className={`status status-${run.status}`}>{run.status}</span>}
      {run?.error && <p className="error">{run.error}</p>}

      <ol className="run-steps">
        {stepRuns.map((sr) => (
          <li key={sr.id} className={`run-step run-step-${sr.status}`}>
            <div className="run-step-head">
              <strong>{sr.position + 1}. {sr.type}</strong>
              <span className={`status status-${sr.status}`}>{sr.status.replace('_', ' ')}</span>
            </div>
            {sr.output && <pre>{JSON.stringify(sr.output, null, 2)}</pre>}
            {sr.error && <p className="error">{sr.error}</p>}
            {sr.attempt_count > 1 && <span className="hint">retried, {sr.attempt_count} attempts</span>}

            {sr.status === 'awaiting_approval' && (
              <div className="approval-box">
                <p>This run is paused, waiting for an owner/editor to approve.</p>
                <button className="primary" onClick={() => handleApprove(sr.id)}>Approve & resume</button>
              </div>
            )}
            {sr.approved_by && <span className="hint">approved by {sr.approved_by} at {sr.approved_at}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}
