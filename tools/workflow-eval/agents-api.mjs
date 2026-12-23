import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fingerprint } from './checkpoint.mjs';

export const hostedModel = 'gpt-6.2-sol';
export const hostedCases = ['review-existing-pr', 'training-planning'];
const outputs = '/workspace/outputs/';
const maxBytes = 64 * 1024;
const sessionCents = 100;
const endpoint = 'https://api.openai.com/v1/agents/sessions';

// Never print server messages, session IDs, prompts, model output or downloaded file contents.
export class AgentsError extends Error {}

function requireValue(value, reason) {
  if (!value) throw new AgentsError(reason);
}

function identifier(value) {
  requireValue(value && String(value) === value && /^[a-zA-Z0-9_-]{1,180}$/.test(value), 'Invalid Agents API identifier');

  return value;
}

function requestBody(prompt, workspace, metadata) {
  const agent = { model: hostedModel, tools: [], multi_agent: { enabled: false } };

  const environment = workspace ? {
    type: 'openai_hosted', container_size: 'small', network: { access: 'disabled' },
    files: Object.entries(workspace.initial).map(([name, text]) => ({
      type: 'inline', path: outputs + name, data: Buffer.from(text).toString('base64'),
    })),
  } : { type: 'none' };

  if (workspace) {
    agent.instructions = 'Work in /workspace/outputs only. This directory is the entire synthetic project. '
      + 'Edit the existing files there in place. Run node check-message.cjs as a standalone command from that directory. '
      + 'Leave all project files there for grading. No Git operations or external services are available.';
  }

  return { agent, environment, input: prompt, metadata, stream: false, spend_control: { limit: sessionCents } };
}

async function boundedBody(response, limit) {
  const chunks = [];
  let size = 0;

  for await (const chunk of response.body) {
    size += chunk.length;
    requireValue(size <= limit, 'Oversized Agents API response');
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

function transport(key, send) {
  return async (path, method = 'GET', body, binary = false, timeoutMs = 45_000) => {
    const response = await send(endpoint + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(Math.min(timeoutMs, 45_000)),
      headers: { Authorization: 'Bearer ' + key, 'OpenAI-Beta': 'agents=v1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });

    if (!response.ok) {
      const field = (await response.json().catch(() => null))?.error?.param;

      const hint = ['agent', 'environment', 'input', 'metadata', 'spend_control', 'stream', 'agent.model', 'agent.tools',
        'environment.network', 'environment.container_size', 'environment.files', 'spend_control.limit'].includes(field)
        ? ' for ' + field : '';

      throw new AgentsError('Agents API HTTP ' + response.status + hint);
    }

    if (path.endsWith('/events')) return;
    const data = await boundedBody(response, binary ? maxBytes : 4 * 1024 * 1024);

    return binary ? data : JSON.parse(data.toString('utf8'));
  };
}

async function list(request, path) {
  const page = await request(path + '?order=asc&limit=100');
  requireValue(Array.isArray(page.data) && page.has_more === false, 'Missing or truncated Agents API evidence');

  return page.data;
}

function completed(turn, sessionId, turnId) {
  requireValue(turn?.id === turnId && turn.session_id === sessionId && turn.subagent_id === null
    && turn.error == null && ['queued', 'in_progress', 'completed'].includes(turn.status), 'Incomplete Agents API turn');

  return turn.status === 'completed';
}

async function collectFiles(request, path, session, turn, workspace) {
  const artifacts = await list(request, path + '/artifacts');
  const files = Object.keys(workspace.initial);
  requireValue(artifacts.length === files.length, 'Unexpected number of published fixture files');

  for (const name of files) {
    const item = artifacts.find(artifact => artifact.path === outputs + name);
    requireValue(item && item.session_id === session.id && item.environment_id === session.environment.id && item.turn_id === turn.id
      && Number.isSafeInteger(item.size_bytes) && item.size_bytes >= 0 && item.size_bytes <= maxBytes, 'Invalid fixture artifact');
    const data = await request(path + '/artifacts/' + identifier(item.id) + '/content', 'GET', undefined, true);
    requireValue(data.length === item.size_bytes, 'Truncated fixture artifact');
    // Use only trusted fixture names as local paths. Never extract archives or run returned code on the runner.
    writeFileSync(join(workspace.directory, name), data);
  }
}

function observedTest(item) {
  if (item.type !== 'command_execution' || item.status !== 'completed' || item.exit_code !== 0) return false;
  const command = item.command.trim().replace(/^(?:\/bin\/)?(?:ba|z)?sh -l?c (['"])(.*)\1$/, '$2').trim();

  return (item.cwd === '/workspace/outputs' && /^node (?:\.\/)?check-message\.cjs$/.test(command))
    || /^node \/workspace\/outputs\/check-message\.cjs$/.test(command)
    || /^cd (?:\/workspace\/outputs|outputs)\/? && node (?:\.\/)?check-message\.cjs$/.test(command);
}

async function finish(request, path, id, wait) {
  // A timed-out job may leave an active turn. Cancel only this invocation's session.
  try {
    const deleted = await request(path, 'DELETE');
    requireValue(deleted.id === id && deleted.deleted, 'Agents API cleanup unconfirmed');
  } catch (error) {
    if (error.message !== 'Agents API HTTP 409') throw error;
    await request(path + '/events', 'POST', { events: [{ type: 'agent.session.input.cancel' }] });
    await wait(2000);
    const deleted = await request(path, 'DELETE');
    requireValue(deleted.id === id && deleted.deleted, 'Agents API cleanup unconfirmed');
  }
}

export function agentsClient(key, runId, { send = fetch, wait = delay } = {}) {
  requireValue(key && /^\d+$/.test(runId), 'Missing protected key or GitHub run ID');
  const request = transport(key, send);
  let attempts = 0;

  return async (prompt, workspace) => {
    requireValue(++attempts <= 2 && (!workspace || hostedCases.includes(workspace.id)), 'Unsupported Agents API trial');
    const metadata = { github_run: runId, side: attempts === 1 ? 'before' : 'after' };
    const body = requestBody(prompt, workspace, metadata);
    // Session creation is not idempotent. Never retry a POST, even on a lost response.
    const created = await request('', 'POST', body);
    const path = '/' + identifier(created.id);

    try {
      const deadline = Date.now() + 6 * 60_000;

      function remainingTime() {
        const remaining = deadline - Date.now();
        requireValue(remaining > 0, 'Agents API session timed out');

        return remaining;
      }

      async function poll(path) {
        const remaining = remainingTime();

        try {
          return await request(path, 'GET', undefined, false, remaining);
        } finally {
          remainingTime();
        }
      }

      function validateSession(session) {
        requireValue(session?.id === created.id && session.agent?.model === hostedModel
          && session.spend_control?.limit === sessionCents && session.environment?.type === body.environment.type
          && (!workspace || (session.environment.network?.access === 'disabled' && session.environment.container_size === 'small')),
          'Agents API configuration mismatch');
        requireValue(['in_progress', 'idle'].includes(session.status), 'Agents API session failed, blocked or over budget');
      }

      let session = created;
      let turn;
      let turnId;

      for (;;) {
        remainingTime();
        validateSession(session);

        if (session.status === 'idle') {
          const turns = await list(poll, path + '/turns');
          requireValue(turns.length <= 1, 'Unexpected extra agent turn');

          if (turns.length) {
            [turn] = turns;
            turnId ??= identifier(turn?.id);

            if (completed(turn, created.id, turnId)) break;
            // An idle session can still list a pending turn. Recheck that turn without starting another.
            turn = await poll(path + '/turns/' + turnId);

            if (completed(turn, created.id, turnId)) break;
          }
        }

        await wait(Math.min(3000, remainingTime()));
        session = await poll(path);
      }

      // The completed turn can be newer than the idle snapshot used for polling.
      session = await poll(path);
      validateSession(session);
      requireValue(session.status === 'idle', 'Agents API session did not remain idle');
      remainingTime();
      const items = (await list(request, path + '/items')).filter(item => item.turn_id === turnId);
      const messages = items.filter(item => item.type === 'message' && item.role === 'assistant' && item.status === 'completed');
      const final = messages.at(-1);
      const answer = final?.content.filter(part => part.type === 'output_text').map(part => part.text).join('\n');
      requireValue(answer?.trim() && final.phase !== 'commentary', 'Missing completed agent answer');

      if (workspace) await collectFiles(request, path, session, turn, workspace);
      const usage = turn.usage ?? session.usage;

      return {
        answer, usedTools: items.some(item => !['message', 'reasoning'].includes(item.type)),
        commands: items.filter(observedTest).map(item => item.command),
        metrics: {
          tokens: { input: usage?.input_tokens, cached: usage?.input_tokens_details?.cached_tokens, output: usage?.output_tokens },
          recordedCents: session.spend_control.consumed, sessionDigest: fingerprint([session.id, turn.id]),
        },
      };
    } finally {
      await finish(request, path, created.id, wait);
    }
  };
}
