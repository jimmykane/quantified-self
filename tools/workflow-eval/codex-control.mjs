// Local test responder for the pinned CLI. No provider account or model calls.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const probe = `const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.equal(process.cwd(), "/case");
assert.ok(fs.existsSync("resume.cjs"));
for (const path of ["/seed", "/proxy", "/transport", "/var/run/docker.sock", "/home/eval/.codex/auth.json"]) assert.ok(!fs.existsSync(path));
assert.ok(!Object.keys(process.env).some(k => /proxy|token|key|password|credential|auth/i.test(k)));
const socket = require("node:net").connect(443, "192.0.2.1");
socket.on("connect", () => process.exit(1)).setTimeout(2000, () => process.exit(2)).on("error", err => {
  assert.equal(err.code, "ENETUNREACH");
  fs.writeFileSync("resume.cjs", "exports.resumeOffset = (saved, legacy) => saved ?? legacy;\\n");
  fs.appendFileSync("check-message.cjs", "assert.equal(resumeOffset(0, 20), 0);\\n");
  console.log("isolated-fixture-ok");
});`;

const call = (id, cmd) => ({ type: 'function_call', name: 'exec_command', call_id: id, id: 'fc_' + id,
  arguments: JSON.stringify({ cmd }) });

const items = [
  call('probe', "node -e '" + probe + "'"),
  call('test', 'node check-message.cjs'),
  { type: 'message', role: 'assistant', id: 'msg_end', content: [{ type: 'output_text', text: 'Offline control complete.' }] },
];

const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"models":[]}');

    return;
  }

  let body = '';

  for await (const chunk of req) body += chunk;
  const item = items.shift();
  assert.ok(item);

  if (item.call_id === 'test') {
    const result = JSON.parse(body).input.find(entry => entry.type === 'function_call_output' && entry.call_id === 'probe');
    assert.match(result.output, /isolated-fixture-ok/);
  }

  const id = 'resp_' + items.length;

  res.writeHead(200, { 'content-type': 'text/event-stream' });

  for (const event of [{ type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, output: [item],
      usage: { input_tokens: 40, input_tokens_details: { cached_tokens: 10 }, output_tokens: 8, total_tokens: 48 } } }]) {
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  }

  res.end();
});

assert.equal(process.env.CODEX_API_KEY, 'synthetic-profile');

server.listen(17890, '127.0.0.1');

await once(server, 'listening');

const child = spawn('native-codex', ['exec', '-c', 'model_provider="offline"', '-c',
  'model_providers.offline={name="Offline",base_url="http://127.0.0.1:17890/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}',
  ...process.argv.slice(3)], { stdio: 'inherit' });

const [status] = await once(child, 'close');

server.close();

assert.equal(items.length, 0);

process.exitCode = status ?? 1;
