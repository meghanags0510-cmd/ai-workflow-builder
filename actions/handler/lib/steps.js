const fetch = global.fetch || require('node-fetch');

async function withRetry(fn, { retries = 1, delayMs = 500 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return { result: await fn(), attempt: attempt + 1 };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw Object.assign(lastErr, { attempts: retries + 1 });
}

// ---------------------------------------------------------------------------
// llm_call — real API call (Groq/OpenRouter/Gemini, whatever LLM_API_* env
// points at). Falls back to a disclosed stub if no key is configured, per
// the assignment's allowance.
// ---------------------------------------------------------------------------
async function runLlmCall(config, priorOutput) {
  const prompt =
    typeof config.prompt === 'string'
      ? config.prompt.replace('{{prior_output}}', JSON.stringify(priorOutput ?? ''))
      : 'Say hello';

  if (!process.env.LLM_API_KEY) {
    await new Promise((r) => setTimeout(r, 800)); // disclosed artificial delay
    return {
      stubbed: true,
      note: 'No LLM_API_KEY configured — returning a stubbed response with a simulated 800ms delay.',
      prompt,
      response: `[stub] Processed: ${prompt.slice(0, 120)}`,
    };
  }

  const resp = await fetch(process.env.LLM_API_URL || 'https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: process.env.LLM_MODEL || 'llama-3.1-8b-instant',
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!resp.ok) throw new Error(`LLM API error: ${resp.status} ${await resp.text()}`);
  const data = await resp.json();
  const text = data.choices?.[0]?.message?.content ?? JSON.stringify(data);
  return { prompt, response: text };
}

// ---------------------------------------------------------------------------
// http_request — generic external call
// ---------------------------------------------------------------------------
async function runHttpRequest(config) {
  const resp = await fetch(config.url, {
    method: config.method || 'GET',
    headers: config.headers || {},
    body: config.body ? JSON.stringify(config.body) : undefined,
  });
  const text = await resp.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
  return { status: resp.status, body };
}

// ---------------------------------------------------------------------------
// db_write — save a result into our own tables (LAYER 2 sensitive: only
// owner-authored steps reach here, enforced at workflow-edit time)
// ---------------------------------------------------------------------------
async function runDbWrite(client, config, orgId, priorOutput) {
  const table = config.target_table || 'workflow_results';
  await client.query(
    `insert into workflow_results (org_id, payload) values ($1, $2)`,
    [orgId, JSON.stringify({ config, priorOutput })]
  ).catch(async (e) => {
    // table may not exist in minimal demo installs — create lazily
    if (e.code === '42P01') {
      await client.query(`create table if not exists workflow_results (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null,
        payload jsonb not null,
        created_at timestamptz not null default now()
      )`);
      await client.query(
        `insert into workflow_results (org_id, payload) values ($1, $2)`,
        [orgId, JSON.stringify({ config, priorOutput })]
      );
    } else {
      throw e;
    }
  });
  return { written: true, table };
}

// ---------------------------------------------------------------------------
// notify — Slack/email alert (LAYER 2 sensitive, owner-only step type)
// ---------------------------------------------------------------------------
async function runNotify(config, priorOutput) {
  if (config.slack_webhook_url) {
    await fetch(config.slack_webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: config.message || `Workflow step result: ${JSON.stringify(priorOutput)}` }),
    });
    return { channel: 'slack', sent: true };
  }
  // No webhook configured — log instead of failing the whole run
  console.log('[notify] (stub) would send:', config.message, priorOutput);
  return { channel: 'stub', sent: true };
}

// ---------------------------------------------------------------------------
// conditional_branch — if/else based on the previous step's output
// ---------------------------------------------------------------------------
function evalConditionalBranch(config, priorOutput) {
  // config: { field: "response", operator: "contains", value: "yes", then: "continue", else: "skip_next" }
  const value = config.field ? getPath(priorOutput, config.field) : priorOutput;
  let matched;
  switch (config.operator) {
    case 'contains':
      matched = String(value ?? '').toLowerCase().includes(String(config.value).toLowerCase());
      break;
    case 'equals':
      matched = value === config.value;
      break;
    case 'exists':
      matched = value !== undefined && value !== null;
      break;
    default:
      matched = Boolean(value);
  }
  return { matched, branch: matched ? (config.then || 'continue') : (config.else || 'continue'), evaluated_value: value };
}

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

module.exports = {
  withRetry,
  runLlmCall,
  runHttpRequest,
  runDbWrite,
  runNotify,
  evalConditionalBranch,
};
