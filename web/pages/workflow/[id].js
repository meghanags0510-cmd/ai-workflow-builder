import { useState } from 'react';
import { useRouter } from 'next/router';
import { useUserId } from '@nhost/react';
import { useMutation, useQuery } from 'urql';
import { CREATE_WORKFLOW, MY_ORGS } from '../../lib/graphql';

const STEP_TYPES = ['llm_call', 'http_request', 'db_write', 'notify', 'conditional_branch', 'approval_gate'];
const TRIGGER_TYPES = ['manual', 'webhook', 'scheduled', 'database_event'];
// Layer 2: these types are owner-only; the frontend hides them for non-owners
// as a UX nicety, but the Action handler / edit mutation is the real gate.
const OWNER_ONLY_STEPS = new Set(['db_write', 'notify']);
const OWNER_ONLY_TRIGGERS = new Set(['webhook']);

export default function WorkflowBuilder() {
  const router = useRouter();
  const isNew = router.query.id === 'new';
  const userId = useUserId();

  const [{ data: orgsData }] = useQuery({ query: MY_ORGS });
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [steps, setSteps] = useState([]);
  const [trigger, setTrigger] = useState({ type: 'manual', config: {} });
  const [, createWorkflow] = useMutation(CREATE_WORKFLOW);

  const myRole = orgsData?.org_members?.find((m) => m.organization.id === orgId)?.role;

  function addStep(type) {
    setSteps((s) => [...s, { position: s.length, type, config: defaultConfigFor(type) }]);
  }
  function updateStepConfig(idx, config) {
    setSteps((s) => s.map((st, i) => (i === idx ? { ...st, config } : st)));
  }
  function removeStep(idx) {
    setSteps((s) => s.filter((_, i) => i !== idx).map((st, i) => ({ ...st, position: i })));
  }
  function move(idx, dir) {
    setSteps((s) => {
      const copy = [...s];
      const j = idx + dir;
      if (j < 0 || j >= copy.length) return copy;
      [copy[idx], copy[j]] = [copy[j], copy[idx]];
      return copy.map((st, i) => ({ ...st, position: i }));
    });
  }

  async function handleSave() {
    const res = await createWorkflow({
      org_id: orgId,
      name,
      description,
      created_by: userId,
      steps: steps.map(({ position, type, config }) => ({ position, type, config })),
      triggers: [{ type: trigger.type, config: trigger.config }],
    });
    if (res.error) {
      alert(res.error.message);
      return;
    }
    router.push('/');
  }

  return (
    <div className="page">
      <h1>{isNew ? 'New workflow' : 'Edit workflow'}</h1>

      <label>Organization</label>
      <select value={orgId} onChange={(e) => setOrgId(e.target.value)}>
        <option value="">Select...</option>
        {orgsData?.org_members
          ?.filter((m) => m.role !== 'viewer')
          .map((m) => (
            <option key={m.organization.id} value={m.organization.id}>
              {m.organization.name} ({m.role})
            </option>
          ))}
      </select>

      <label>Name</label>
      <input value={name} onChange={(e) => setName(e.target.value)} />

      <label>Description</label>
      <textarea value={description} onChange={(e) => setDescription(e.target.value)} />

      <h2>Trigger</h2>
      <select value={trigger.type} onChange={(e) => setTrigger({ type: e.target.value, config: {} })}>
        {TRIGGER_TYPES.filter((t) => !OWNER_ONLY_TRIGGERS.has(t) || myRole === 'owner').map((t) => (
          <option key={t} value={t}>{t}</option>
        ))}
      </select>

      <h2>Steps</h2>
      <div className="step-palette">
        {STEP_TYPES.filter((t) => !OWNER_ONLY_STEPS.has(t) || myRole === 'owner').map((t) => (
          <button key={t} onClick={() => addStep(t)}>+ {t}</button>
        ))}
      </div>

      <ol className="step-list">
        {steps.map((s, i) => (
          <li key={i} className="step-item">
            <span className="step-type">{s.type}</span>
            <StepConfigEditor type={s.type} config={s.config} onChange={(c) => updateStepConfig(i, c)} />
            <div className="step-controls">
              <button onClick={() => move(i, -1)}>↑</button>
              <button onClick={() => move(i, 1)}>↓</button>
              <button onClick={() => removeStep(i)}>✕</button>
            </div>
          </li>
        ))}
      </ol>

      <button className="primary" onClick={handleSave} disabled={!orgId || !name || steps.length === 0}>
        Save workflow
      </button>
    </div>
  );
}

function defaultConfigFor(type) {
  switch (type) {
    case 'llm_call': return { prompt: 'Summarize: {{prior_output}}' };
    case 'http_request': return { url: 'https://api.example.com/endpoint', method: 'GET' };
    case 'db_write': return { target_table: 'workflow_results' };
    case 'notify': return { message: 'Workflow step completed' };
    case 'conditional_branch': return { field: 'response', operator: 'contains', value: 'yes', then: 'continue', else: 'skip_next' };
    case 'approval_gate': return { required_role: 'editor' };
    default: return {};
  }
}

function StepConfigEditor({ type, config, onChange }) {
  const set = (k, v) => onChange({ ...config, [k]: v });
  if (type === 'llm_call') return (
    <textarea value={config.prompt || ''} onChange={(e) => set('prompt', e.target.value)} placeholder="Prompt (use {{prior_output}})" />
  );
  if (type === 'http_request') return (
    <div className="inline-fields">
      <input value={config.url || ''} onChange={(e) => set('url', e.target.value)} placeholder="URL" />
      <select value={config.method || 'GET'} onChange={(e) => set('method', e.target.value)}>
        <option>GET</option><option>POST</option><option>PUT</option>
      </select>
    </div>
  );
  if (type === 'conditional_branch') return (
    <div className="inline-fields">
      <input value={config.field || ''} onChange={(e) => set('field', e.target.value)} placeholder="field path e.g. response" />
      <select value={config.operator || 'contains'} onChange={(e) => set('operator', e.target.value)}>
        <option value="contains">contains</option><option value="equals">equals</option><option value="exists">exists</option>
      </select>
      <input value={config.value || ''} onChange={(e) => set('value', e.target.value)} placeholder="value" />
    </div>
  );
  if (type === 'notify') return (
    <input value={config.message || ''} onChange={(e) => set('message', e.target.value)} placeholder="Message" />
  );
  if (type === 'approval_gate') return <span className="hint">Pauses run until an owner/editor approves</span>;
  return null;
}
