import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { agentsClient, AgentsError, hostedModel } from './agents-api.mjs';
import { runEvaluation, trialFailure } from './cli.mjs';
import { createFixture, gradeExecution } from './execution.mjs';
import { hostedGrader } from './isolated-client.mjs';

function workspace(t) {
  const room = mkdtempSync(join(tmpdir(), 'qs-agents-fixture-'));
  t.after(() => rmSync(room, { recursive: true, force: true }));

  return createFixture('review-existing-pr', room);
}

function simulation(room, alter = () => {}, wait = async () => {}, onRequest = () => {}) {
  const calls = [];

  const files = room ? [
    room.initial['resume.cjs'].replace(' || ', ' ?? '),
    room.initial['check-message.cjs'] + 'assert.equal(resumeOffset(0, 20), 0);\n',
  ] : [];

  const turn = { session_id: 'sess_test', id: 'turn_test', subagent_id: null, status: 'completed',
    usage: { input_tokens: 200, input_tokens_details: { cached_tokens: 50 }, output_tokens: 40 } };

  const message = { type: 'message', role: 'assistant', phase: 'final_answer', status: 'completed', turn_id: turn.id,
    content: [{ type: 'output_text', text: 'I ran node check-message.cjs' }] };

  const command = { type: 'command_execution', status: 'completed', turn_id: turn.id, exit_code: 0,
    command: 'node check-message.cjs', cwd: '/workspace/outputs' };

  const page = data => ({ data, has_more: false });

  const session = { id: turn.session_id, agent: { model: hostedModel }, status: 'idle',
    environment: room ? { id: 'env_test', type: 'openai_hosted', container_size: 'small', network: { access: 'disabled' } } : { type: 'none' },
    spend_control: { limit: 100, consumed: 4 } };

  const replies = {
    'POST /': { ...session, status: 'in_progress' },
    'GET /sess_test': session,
    'GET /sess_test/turns': page([turn]),
    'GET /sess_test/turns/turn_test': { ...turn },
    'GET /sess_test/items': page(room ? [command, message] : [message]),
    'GET /sess_test/artifacts': page(files.map((file, index) => ({
      id: 'art_' + index, session_id: session.id, environment_id: session.environment.id, turn_id: turn.id,
      path: '/workspace/outputs/' + Object.keys(room.initial)[index], size_bytes: Buffer.byteLength(file),
    }))),
    'DELETE /sess_test': { id: session.id, deleted: true },
  };

  alter(replies);

  async function send(url, init) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['OpenAI-Beta'], 'agents=v1');
    assert.equal(init.headers.Authorization, 'Bearer synthetic-only');
    assert.equal(init.body?.includes('synthetic-only') ?? false, false);
    const target = new URL(url);
    assert.equal(target.origin, 'https://api.openai.com');
    const route = init.method + ' ' + (target.pathname.replace(/^\/v1\/agents\/sessions/, '') || '/');
    calls.push({ route, body: init.body && JSON.parse(init.body) });
    onRequest(route);
    const match = route.match(/^GET \/sess_test\/artifacts\/art_([01])\/content$/);

    if (match) return new Response(files[Number(match[1])]);
    assert.ok(Object.hasOwn(replies, route), route);
    const reply = replies[route];

    return reply instanceof Response ? reply : Response.json(reply);
  }

  return { calls, evaluate: agentsClient('synthetic-only', '12345', { send, wait }) };
}

test('hosted execution sends only synthetic inputs and returns scoped evidence for the offline grader', async t => {
  const room = workspace(t);
  const { calls, evaluate } = simulation(room);
  const result = await evaluate('synthetic prompt', room);
  const request = calls[0].body;
  assert.equal(request.environment.type, 'openai_hosted');
  assert.equal(request.environment.network.access, 'disabled');
  assert.equal(request.environment.container_size, 'small');
  assert.deepEqual(Object.keys(request.environment).sort(), ['container_size', 'files', 'network', 'type']);
  assert.deepEqual(request.agent.tools, []);
  assert.equal(request.agent.multi_agent.enabled, false);
  assert.equal(request.spend_control.limit, 100);

  for (const [index, [name, content]] of Object.entries(room.initial).entries()) {
    assert.deepEqual(request.environment.files[index], { type: 'inline', path: '/workspace/outputs/' + name,
      data: Buffer.from(content).toString('base64') });
  }

  assert.equal(calls.at(-1).route, 'DELETE /sess_test');
  assert.deepEqual(result.commands, ['node check-message.cjs']);
  assert.deepEqual(result.metrics.tokens, { input: 200, cached: 50, output: 40 });
  assert.equal(result.metrics.recordedCents, 4);
  assert.match(readFileSync(join(room.directory, 'resume.cjs'), 'utf8'), /\?\?/);

  if (process.env.QS_EVAL_DOCKER_TESTS === '1') {
    const graded = await gradeExecution(room, result, hostedGrader());
    assert.equal(graded.checks.length, 5);
    assert.ok(graded.checks.every(check => check.pass), JSON.stringify(graded.checks));
  }
});

test('an idle session can list a pending turn before the original execution completes', async t => {
  const room = workspace(t);
  let replies;
  let polls = 0;

  const { calls, evaluate } = simulation(room, responses => {
    replies = responses;
    replies['GET /sess_test/turns'].data[0].status = 'queued';
    replies['GET /sess_test/turns/turn_test'].status = 'in_progress';
  }, async () => {
    if (++polls === 2) {
      replies['GET /sess_test/turns'].data[0].status = 'in_progress';
      replies['GET /sess_test/turns/turn_test'].status = 'completed';
    }

    assert.ok(polls <= 2);
  });

  const result = await evaluate('fixture', room);
  assert.deepEqual(result.commands, ['node check-message.cjs']);
  assert.match(readFileSync(join(room.directory, 'resume.cjs'), 'utf8'), /\?\?/);
  const routes = calls.map(call => call.route);
  assert.deepEqual(routes.slice(0, 9), ['POST /', 'GET /sess_test', 'GET /sess_test/turns', 'GET /sess_test/turns/turn_test',
    'GET /sess_test', 'GET /sess_test/turns', 'GET /sess_test/turns/turn_test', 'GET /sess_test', 'GET /sess_test/items']);
  assert.equal(routes.filter(route => route === 'POST /').length, 1);
  assert.equal(routes.at(-1), 'DELETE /sess_test');
});

test('completed turns use refreshed session spend and fallback usage', async () => {
  for (const useDetail of [false, true]) {
    let responses;
    const usage = { input_tokens: 200, input_tokens_details: { cached_tokens: 50 }, output_tokens: 40 };

    const { calls, evaluate } = simulation(null, replies => {
      responses = replies;
      replies['GET /sess_test'].spend_control = { limit: 100, consumed: 0 };
      replies['GET /sess_test'].usage = { input_tokens: 1, output_tokens: 0 };
      delete replies['GET /sess_test/turns'].data[0].usage;
      delete replies['GET /sess_test/turns/turn_test'].usage;

      if (useDetail) replies['GET /sess_test/turns'].data[0].status = 'in_progress';
    }, async () => {}, route => {
      if (route === 'GET /sess_test/turns' + (useDetail ? '/turn_test' : '')) {
        responses['GET /sess_test'] = { ...responses['GET /sess_test'], usage, spend_control: { limit: 100, consumed: 4 } };
      }
    });

    const result = await evaluate('test');
    assert.equal(result.metrics.recordedCents, 4);
    assert.deepEqual(result.metrics.tokens, { input: 200, cached: 50, output: 40 });
    const routes = calls.map(call => call.route);
    assert.equal(routes.filter(route => route === 'POST /').length, 1);
    assert.equal(routes[routes.indexOf('GET /sess_test/items') - 1], 'GET /sess_test');
    assert.equal(routes.at(-1), 'DELETE /sess_test');
  }
});

test('a failed or invalid final session refresh prevents grading and preserves cleanup', async t => {
  const room = workspace(t);
  const duration = 6 * 60_000;
  let now = 0;
  t.mock.method(Date, 'now', () => now);

  for (const change of ['http', 'timeout', { id: 'other' }, { status: 'failed' }, { status: 'in_progress' },
    { agent: { model: 'other' } }, { spend_control: { limit: 200, consumed: 4 } }, { environment: { type: 'none' } }]) {
    now = 0;
    let responses;
    let reads = 0;

    const { calls, evaluate } = simulation(room, replies => {
      responses = replies;
      replies['GET /sess_test/turns'].data[0].status = 'in_progress';
    }, async () => {}, route => {
      if (route !== 'GET /sess_test' || ++reads !== 2) return;

      if (change === 'http') responses[route] = Response.json({}, { status: 500 });
      else if (change === 'timeout') now = duration;
      else responses[route] = { ...responses[route], ...change };
    });

    await assert.rejects(evaluate('test', room), AgentsError);
    assert.equal(calls.some(call => call.route.endsWith('/items') || call.route.includes('/artifacts')), false);
    assert.equal(calls.filter(call => call.route === 'POST /').length, 1);
    assert.equal(calls.at(-1).route, 'DELETE /sess_test');
  }
});

test('a pending turn cannot be replaced, delegated or scored after failure', async () => {
  for (const change of [{ id: 'other' }, { session_id: 'other' }, { subagent_id: 'child' }, { status: 'failed' },
    { status: 'cancelled' }, { status: 'waiting' }, { status: 'unknown' }, { error: { code: 'synthetic' } }]) {
    const { calls, evaluate } = simulation(null, replies => {
      replies['GET /sess_test/turns'].data[0].status = 'in_progress';
      Object.assign(replies['GET /sess_test/turns/turn_test'], change);
    });

    await assert.rejects(evaluate('test'), /Incomplete Agents API turn/);
    assert.equal(calls.some(call => call.route.endsWith('/items')), false);
    assert.equal(calls.at(-1).route, 'DELETE /sess_test');
  }
});

test('polling preserves the first turn ID and original timeout', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);

  for (const timeout of [false, true]) {
    let listed;
    let polls = 0;

    const { calls, evaluate } = simulation(null, replies => {
      listed = replies['GET /sess_test/turns'].data[0];
      listed.status = 'in_progress';
      replies['GET /sess_test/turns/turn_test'].status = 'in_progress';
    }, async () => {
      if (++polls === 2) {
        if (timeout) now += 6 * 60_000;
        else Object.assign(listed, { id: 'replacement', status: 'completed' });
      }

      assert.ok(polls <= 2);
    });

    await assert.rejects(evaluate('test'), timeout ? /timed out/ : /Incomplete Agents API turn/);
    assert.equal(calls.filter(call => call.route === 'POST /').length, 1);
    assert.equal(calls.at(-1).route, 'DELETE /sess_test');
  }
});

test('a session or completed turn returned at or after the deadline cannot earn a score', async t => {
  const duration = 6 * 60_000;
  let now = 0;
  t.mock.method(Date, 'now', () => now);

  for (const route of ['GET /sess_test', 'GET /sess_test/turns', 'GET /sess_test/turns/turn_test']) {
    for (const elapsed of [duration, duration + 1]) {
      now = 0;

      const { calls, evaluate } = simulation(null, replies => {
        if (route.endsWith('/turn_test')) replies['GET /sess_test/turns'].data[0].status = 'in_progress';
      }, async () => {}, requested => {
        if (requested === route) now = elapsed;
      });

      await assert.rejects(evaluate('test'), /Agents API session timed out/);
      assert.equal(calls.some(call => call.route.endsWith('/items')), false);
      assert.equal(calls.filter(call => call.route === 'POST /').length, 1);
      assert.equal(calls.at(-1).route, 'DELETE /sess_test');
    }
  }
});

test('polling limits requests and delays to the remaining time but allows completion before the deadline', async t => {
  const duration = 6 * 60_000;
  let now = 0;
  const timeouts = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    timeouts.push(milliseconds);

    return new AbortController().signal;
  });

  const waits = [];

  const { calls, evaluate } = simulation(null, replies => {
    replies['GET /sess_test/turns'].data[0].status = 'in_progress';
  }, async milliseconds => {
    waits.push(milliseconds);
    now += milliseconds;
  }, route => {
    if (route === 'GET /sess_test' && now < duration - 1000) now = duration - 1000;

    if (route === 'GET /sess_test/turns/turn_test') now = duration - 1;
  });

  const result = await evaluate('test');
  assert.match(result.answer, /I ran node/);
  assert.deepEqual(timeouts.slice(0, 6), [45_000, 45_000, 1_000, 1_000, 1, 45_000]);
  assert.deepEqual(waits, [3000]);
  assert.equal(calls.at(-1).route, 'DELETE /sess_test');

  now = 0;

  const capped = simulation(null, replies => {
    replies['GET /sess_test'].status = 'in_progress';
  }, async milliseconds => {
    waits.push(milliseconds);
    now += milliseconds;
  }, route => {
    if (route === 'GET /sess_test') now = duration - 1000;
  });

  await assert.rejects(capped.evaluate('test'), /Agents API session timed out/);
  assert.equal(waits.at(-1), 1000);
  assert.deepEqual(capped.calls.map(call => call.route), ['POST /', 'GET /sess_test', 'DELETE /sess_test']);
});

test('decision sessions have no workspace and the two-session comparison cannot expand', async () => {
  const { calls, evaluate } = simulation();
  const result = await evaluate('before');
  assert.equal(result.usedTools, false);
  await evaluate('after');
  await assert.rejects(evaluate('unapproved'), /Unsupported/);
  const posts = calls.filter(item => item.route === 'POST /');
  assert.deepEqual(posts.map(item => item.body.metadata.side), ['before', 'after']);
  assert.deepEqual(posts[0].body.environment, { type: 'none' });
});

test('assistant claims, printed commands, and failed test processes cannot earn execution credit', async t => {
  const room = workspace(t);

  for (const edit of [{ command: 'echo node check-message.cjs' }, { exit_code: 1 }, { turn_id: 'other' }, { status: 'incomplete' }]) {
    const { evaluate } = simulation(room, replies => Object.assign(replies['GET /sess_test/items'].data[0], edit));
    assert.deepEqual((await evaluate('test', room)).commands, []);
  }
});

test('invalid isolation, missing results or mismatched artifacts fail closed and clean up the session', async t => {
  const room = workspace(t);

  for (const alter of [
    replies => { replies['GET /sess_test'].environment.network.access = 'enabled'; },
    replies => { replies['GET /sess_test'].status = 'budget_reached'; },
    replies => { replies['GET /sess_test/turns'].data[0].status = 'failed'; },
    replies => { replies['GET /sess_test/turns'].data.push({ id: 'extra' }); },
    replies => { replies['GET /sess_test/turns'].data[0].subagent_id = 'child'; },
    replies => { replies['GET /sess_test/turns'].data[0].session_id = 'other'; },
    replies => { replies['GET /sess_test/items'].has_more = true; },
    replies => { replies['GET /sess_test/items'].data.pop(); },
    replies => { replies['GET /sess_test/artifacts'].data.pop(); },
    replies => { replies['GET /sess_test/artifacts'].data[0].turn_id = 'stale'; },
    replies => { replies['GET /sess_test/artifacts'].data[0].path = '/workspace/outputs/../bad'; },
    replies => { replies['GET /sess_test/artifacts'].data[0].size_bytes = 90000; },
  ]) {
    const { calls, evaluate } = simulation(room, alter);
    await assert.rejects(evaluate('fixture', room), AgentsError);
    assert.equal(calls.at(-1).route, 'DELETE /sess_test');
    assert.equal(calls.filter(item => item.route === 'POST /').length, 1);
  }
});

test('a provider rejection is never retried and diagnostics are private', async () => {
  const { calls, evaluate } = simulation(null, replies => {
    replies['POST /'] = Response.json({ error: { message: 'do not print', param: 'private' } }, { status: 403 });
  });

  await assert.rejects(evaluate('private'), error => trialFailure(error) === 'Agents API HTTP 403');
  assert.equal(calls.length, 1);
});

test('hosted runs reject other clients, unrelated scenarios, optimizers, extra sessions and resume before spending', async () => {
  const config = { mode: 'compare', suite: 'execution', clients: ['agents-api'], maxCalls: 2, repeat: 1, parallel: 1,
    cases: [{ id: 'review-existing-pr' }], models: { 'agents-api': hostedModel } };

  for (const edit of [{ clients: ['agents-api', 'codex'] }, { cases: [{ id: 'develop-push-hosting' }] }, { mode: 'hillclimb' },
    { maxCalls: 3 }, { repeat: 2 }, { resume: true }, { runtimeConfig: 'ignored' }, { models: { 'agents-api': 'other' } }]) {
    await assert.rejects(runEvaluation({ ...config, ...edit }), /one supported comparison/);
  }
});
