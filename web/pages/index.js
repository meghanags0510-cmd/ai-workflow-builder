import { useState } from 'react';
import { useRouter } from 'next/router';
import { useAuthenticationStatus, useUserId } from '@nhost/react';
import { useQuery, useMutation, useClient } from 'urql';
import Link from 'next/link';
import { MY_ORGS, ORG_WORKFLOWS, TRIGGER_WORKFLOW_RUN } from '../lib/graphql';

export default function Dashboard() {
  const { isAuthenticated, isLoading } = useAuthenticationStatus();
  const userId = useUserId();
  const router = useRouter();
  const [orgId, setOrgId] = useState(null);

  const [{ data: orgsData }] = useQuery({ query: MY_ORGS, pause: !isAuthenticated });
  const [{ data, fetching }] = useQuery({
    query: ORG_WORKFLOWS,
    variables: { orgId },
    pause: !orgId,
  });
  const [, triggerRun] = useMutation(TRIGGER_WORKFLOW_RUN);

  if (isLoading) return <p>Loading...</p>;
  if (!isAuthenticated) {
    router.push('/login');
    return null;
  }

  const memberships = orgsData?.org_members || [];
  if (!orgId && memberships[0]) setOrgId(memberships[0].organization.id);
  const myRole = memberships.find((m) => m.organization.id === orgId)?.role;
  const org = data?.organizations?.[0];

  async function handleRun(workflowId) {
    const res = await triggerRun({ workflow_id: workflowId });
    if (res.error) {
      alert(res.error.message);
      return;
    }
    router.push(`/run/${res.data.triggerWorkflowRun.workflow_run_id}`);
  }

  return (
    <div className="page">
      <header>
        <h1>Workflows</h1>
        <select value={orgId || ''} onChange={(e) => setOrgId(e.target.value)}>
          {memberships.map((m) => (
            <option key={m.organization.id} value={m.organization.id}>
              {m.organization.name} ({m.role})
            </option>
          ))}
        </select>
        <Link href="/workflow/new">+ New workflow</Link>
      </header>

      {org && (
        <div className="quota">
          Usage: {org.quota_used} / {org.quota_allowed} this period
          <div className="quota-bar">
            <div style={{ width: `${Math.min(100, (org.quota_used / org.quota_allowed) * 100)}%` }} />
          </div>
        </div>
      )}

      {fetching && <p>Loading workflows...</p>}

      <ul className="wf-list">
        {data?.workflows?.map((wf) => (
          <li key={wf.id} className="wf-card">
            <div>
              <strong>{wf.name}</strong>
              <p>{wf.description}</p>
              <span className="steps-count">{wf.steps.length} steps · {wf.triggers.length} triggers</span>
              {wf.runs[0] && <span className={`status status-${wf.runs[0].status}`}>{wf.runs[0].status}</span>}
            </div>
            <div className="actions">
              <Link href={`/workflow/${wf.id}`}>Edit</Link>
              {myRole !== 'viewer' && <button onClick={() => handleRun(wf.id)}>Run</button>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
