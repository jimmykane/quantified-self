import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { buildDemoAccountMonitoring, EVENTS, OWNER, SERVICES } from './definitions.mjs';
import { applyDemoAccountMonitoring } from './cli.mjs';

const project = 'demo-account-monitoring';
const bundle = () => buildDemoAccountMonitoring(project, `projects/${project}/notificationChannels/123`);

test('fixed private-data-free metrics separate removed and committed outcomes and cover missing telemetry', () => {
  const b = bundle(); assert.equal(b.metrics.length, EVENTS.length); assert.equal(b.policies.length, 6);

  for (const metric of b.metrics) {
    assert.deepEqual(metric.metricDescriptor.labels, []); assert.deepEqual(metric.labelExtractors, {});
    assert.match(metric.filter, /europe-west3/); assert.ok(metric.description.startsWith(`[${OWNER}]`));

    for (const service of SERVICES) assert.ok(metric.filter.includes(`"${service}"`));
  }

  assert.ok(b.metrics.some(m => m.filter.includes('jsonPayload.outcome="ready"')));
  assert.ok(b.metrics.some(m => m.filter.includes('jsonPayload.outcome="removed"')));
  const heartbeat = b.policies.find(p => p.userLabels.policy_id === 'heartbeat');
  const dispatchFailure = b.policies.find(p => p.userLabels.policy_id === 'dispatch_failed');
  assert.equal(heartbeat.conditions[0].conditionAbsent.duration, '1800s');
  assert.match(heartbeat.conditions[0].conditionAbsent.filter, /qs_demo_account_heartbeat_v1.*europe-west3/);
  assert.match(dispatchFailure.conditions[0].conditionThreshold.filter, /qs_demo_account_dispatch_failed_v1.*europe-west3/);
  assert.ok(b.policies.every(policy => policy.enabled && policy.notificationChannels.length === 1
    && policy.notificationChannels[0] === `projects/${project}/notificationChannels/123`));
  assert.ok(b.policies.every(p => !JSON.stringify(p.conditions).includes('skipped')));
});

test('preview uses no cloud credentials and invalid targets fail closed', () => {
  const result = spawnSync(process.execPath, ['tools/demo-account-monitoring/cli.mjs', `--project=${project}`], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
  assert.equal(result.status, 0); assert.equal(JSON.parse(result.stdout).metrics.length, EVENTS.length);
  assert.throws(() => buildDemoAccountMonitoring('bad"project', undefined));
});

test('shared apply preserves unrelated resources and reapplies without duplicates', async () => {
  const db = { metrics: [], dashboards: [{ name: `projects/${project}/dashboards/unrelated`, displayName: 'Other', labels: {}, etag: 'etag' }], alertPolicies: [] };
  const writes = [];

  const request = async (method, url, body) => {
    if (url.includes('/notificationChannels/')) return { type: 'email', enabled: true, verificationStatus: 'VERIFIED' };
    const kind = url.includes('/metrics') ? 'metrics' : url.includes('/dashboards') ? 'dashboards' : 'alertPolicies';

    if (method === 'GET') return { [kind]: db[kind] };
    writes.push({ method, url, body }); assert.notEqual(method, 'DELETE');

    if (method === 'POST') {
      const name = kind === 'metrics' ? body.name : `projects/${project}/${kind}/${db[kind].length + 1}`;

      const value = { ...body, name };

      if (kind === 'dashboards') value.etag = 'etag';
      db[kind].push(value);

      return value;
    }

    return body;
  };

  await applyDemoAccountMonitoring(bundle(), request);
  const counts = Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.length]));
  await applyDemoAccountMonitoring(bundle(), request);
  assert.deepEqual(Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.length])), counts);
  assert.ok(writes.every(w => !w.url.endsWith('/unrelated')));
});
