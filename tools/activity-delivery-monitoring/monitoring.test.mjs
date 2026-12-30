import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildActivityDeliveryMonitoring, OWNER, metricType } from './definitions.mjs';
import { applyActivityDeliveryMonitoring } from './cli.mjs';
import { buildHealthSleepMonitoring } from '../health-sleep-monitoring/definitions.mjs';
import { buildImportMonitoring } from '../import-monitoring/definitions.mjs';
import { buildTrainingMonitoring } from '../training-monitoring/definitions.mjs';

const project = 'demo-delivery-monitor'; const channel = `projects/${project}/notificationChannels/123`;
const bundle = () => buildActivityDeliveryMonitoring(project, channel);
const type = filter => /metric\.type="([^"]+)"/.exec(filter)?.[1];

test('fixed dimensions, committed semantics and exact native queue scope', () => {
  const config = bundle(); assert.equal(config.metrics.length, 18); assert.equal(config.policies.length, 12);
  const logTypes = new Set(config.metrics.map(metric => `logging.googleapis.com/user/${metric.name}`));
  const native = new Set(['depth', 'task_attempt_count', 'task_attempt_delays'].map(key => `cloudtasks.googleapis.com/queue/${key}`));

  for (const metric of config.metrics) {
    assert.ok(metric.description.startsWith(`[${OWNER}]`)); assert.match(metric.filter, /telemetryVersion=1/);
    const sportFailure = metric.name.endsWith('coros_sport_failures_v1');
    assert.match(metric.filter, sportFailure ? /jsonPayload.message="\[COROSActivityUpload\] Processing failed\."/ : /jsonPayload.message="\[ActivityDelivery\]"/);
    assert.ok(metric.metricDescriptor.labels.every(label => (sportFailure ? ['fit_sport', 'fit_sub_sport'] : ['source', 'destination', 'mode', 'outcome', 'reviewKind']).includes(label.key)));
    assert.equal(metric.metricDescriptor.metricKind, 'DELTA');
  }

  for (const tile of config.dashboard.mosaicLayout.tiles.slice(1)) {
    const filter = tile.widget.xyChart.dataSets[0].timeSeriesQuery.timeSeriesFilter.filter;
    assert.ok(logTypes.has(type(filter)) || native.has(type(filter)));
    assert.match(filter, /resource.labels.project_id="demo-delivery-monitor"/);

    if (native.has(type(filter))) {
      assert.match(filter, /resource.type="cloud_tasks_queue"/); assert.match(filter, /resource.labels.queue_id="processActivitySyncTask"/);
      assert.match(filter, /resource.labels.location="europe-west3"/);
    }
  }

  const failures = config.metrics.find(metric => metric.name.endsWith('worker_failures_v1'));
  assert.doesNotMatch(failures.filter, /provider_pending|expected_contention|acknowledged|manual_reconciliation/);
  const dispatch = config.metrics.find(metric => metric.name.endsWith('dispatch_failures_v1'));
  assert.match(dispatch.description, /deduplication and stale marker refusals are not failures/);
  assert.doesNotMatch(config.policies.find(policy => policy.userLabels.policy_id === 'dispatch').documentation.content, /unconfirmed dispatch/);

  for (const key of ['new_dead_letters', 'new_reconciliation']) assert.match(config.metrics.find(m => m.name === `qs_activity_delivery_${key}_v1`).filter, /event="committed"/);
});

test('sustained alerts use bounded metrics, idle heartbeats and explicit missing-data behavior', () => {
  for (const policy of bundle().policies) {
    assert.equal(policy.userLabels.managed_by, OWNER); assert.deepEqual(policy.notificationChannels, [channel]);
    assert.deepEqual(policy.alertStrategy.notificationPrompts, policy.userLabels.policy_id === 'coros-sport' ? ['OPENED'] : ['OPENED', 'CLOSED']);
    assert.match(policy.documentation.content, /Never blindly resend/);

    for (const condition of policy.conditions) {
      if (condition.conditionMatchedLog) {
        assert.equal(policy.userLabels.policy_id, 'coros-sport');
        assert.match(condition.conditionMatchedLog.filter, /\[COROSActivityUpload\] Processing failed/);
        continue;
      }

      const body = condition.conditionThreshold || condition.conditionAbsent;
      assert.ok(type(body.filter).startsWith('logging.googleapis.com/user/qs_activity_delivery_'));

      if (condition.conditionThreshold) { assert.equal(body.evaluationMissingData, 'EVALUATION_MISSING_DATA_INACTIVE'); assert.equal(body.duration, '60s'); }
      else if (policy.userLabels.policy_id === 'send-cleanup-heartbeat') { assert.equal(body.duration, '10800s'); assert.equal(type(body.filter), metricType('send_cleanup_runs')); }
      else { assert.equal(body.duration, '7200s'); assert.equal(type(body.filter), metricType(policy.userLabels.policy_id === 'review-heartbeat' ? 'review_samples' : 'queue_samples')); }
    }
  }

  assert.equal(bundle().policies.at(-1).conditions.length, 3);
  assert.doesNotMatch(JSON.stringify(bundle().metrics.map(metric => metric.labelExtractors)), /userID|eventID|uploadID|title|credential|error/i);
});

test('offline preview needs no credentials or network', () => {
  const result = spawnSync(process.execPath, ['tools/activity-delivery-monitoring/cli.mjs', `--project=${project}`], { encoding: 'utf8', env: { PATH: '/no-credentials' } });
  assert.equal(result.status, 0); assert.equal(JSON.parse(result.stdout).policies[0].notificationChannels.length, 0);
  assert.match(readFileSync('.github/workflows/_run-tests.yml', 'utf8'), /npm run test:activity-delivery-monitoring/);
});

test('all monitoring CLI previews run from a checkout without package installation', t => {
  const checkout = mkdtempSync(join(tmpdir(), 'qs-monitoring-preview-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const tools = join(checkout, 'tools');
  mkdirSync(tools);
  cpSync('tools/monitoring', join(tools, 'monitoring'), { recursive: true });
  const directories = readdirSync('tools').filter(name => name.endsWith('-monitoring'));
  assert.ok(directories.includes('activity-delivery-monitoring'));

  for (const directory of directories) {
    cpSync(join('tools', directory), join(tools, directory), { recursive: true });
  }

  for (const directory of directories) {
    const result = spawnSync(process.execPath, [join('tools', directory, 'cli.mjs'), `--project=${project}`], {
      cwd: checkout, encoding: 'utf8', env: { PATH: '/no-credentials' },
    });

    assert.equal(result.status, 0, `${directory}: ${result.stderr}`);

    const preview = JSON.parse(result.stdout);
    assert.equal(preview.project, project);
    assert.ok(preview.policies.every(policy => policy.notificationChannels.length === 0));
  }
});

function transport(existing = false, collision = false) {
  const config = bundle(); const others = [buildTrainingMonitoring(project, channel), buildImportMonitoring(project, channel), buildHealthSleepMonitoring(project, channel)]; const calls = [];

  return { calls, request: async (method, url, body) => {
    calls.push({ method, url, body });

    if (method !== 'GET') return { name: `projects/${project}/dashboards/delivery` };

    if (url.endsWith('/notificationChannels/123')) return { type: 'email', enabled: true };

    if (url.endsWith('/dashboards')) return { dashboards: [...others.map((b, i) => ({ ...b.dashboard, name: `projects/${project}/dashboards/other-${i}`, etag: 'other' })), ...(existing || collision ? [{ ...config.dashboard, labels: collision ? {} : config.dashboard.labels, name: `projects/${project}/dashboards/delivery`, etag: 'etag' }] : [])] };

    if (url.endsWith('/alertPolicies')) return { alertPolicies: [...others.flatMap((b, i) => b.policies.map((p, j) => ({ ...p, name: `projects/${project}/alertPolicies/other-${i}-${j}` }))), ...(existing ? config.policies.map((p, i) => ({ ...p, name: `projects/${project}/alertPolicies/delivery-${i}`, conditions: p.conditions.map((c, j) => ({ ...c, name: `projects/${project}/alertPolicies/delivery-${i}/conditions/${j}` })) })) : [])] };

    if (url.endsWith('/metrics')) return { metrics: [...others.flatMap(b => b.metrics), ...(existing ? config.metrics : [])] };
    throw new Error('Unexpected synthetic request');
  } };
}

test('serial create/reapply preserves other bundles, condition IDs and etags without deletion', async () => {
  for (const existing of [false, true]) {
    const source = transport(existing); const result = await applyActivityDeliveryMonitoring(bundle(), source.request);
    assert.equal(result.metrics, 18); assert.equal(result.policies, 12);
    assert.equal(source.calls.filter(call => call.method === 'POST').length, existing ? 0 : 13);
    assert.ok(source.calls.every(call => call.method !== 'DELETE'));
    assert.ok(source.calls.filter(call => call.method !== 'GET').every(call => !call.url.includes('other-')));

    if (existing) {
      const patches = source.calls.filter(call => call.method === 'PATCH');
      assert.equal(patches[0].body.etag, 'etag'); assert.equal(patches[1].body.conditions[0].name, `projects/${project}/alertPolicies/delivery-0/conditions/0`);
    }
  }
});

test('COROS sport discovery emails group only confirmed processing failures with bounded private-safe labels', () => {
  const config = bundle(), policy = config.policies.find(p => p.userLabels.policy_id === 'coros-sport');
  const metric = config.metrics.find(m => m.name.endsWith('coros_sport_failures_v1'));
  assert.match(metric.filter, /severity=WARNING/);
  assert.doesNotMatch(metric.filter, /provider_pending|userID|uploadId|queueItemId|retry/);
  assert.deepEqual(metric.metricDescriptor.labels.map(l => l.key), ['fit_sport', 'fit_sub_sport']);
  assert.deepEqual(policy.notificationChannels, [channel]);
  const condition = policy.conditions[0].conditionMatchedLog;
  assert.equal(condition.filter, metric.filter);
  assert.deepEqual(condition.labelExtractors, { fit_sport: 'EXTRACT(jsonPayload.fit_sport)', fit_sub_sport: 'EXTRACT(jsonPayload.fit_sub_sport)' });
  assert.equal(policy.alertStrategy.notificationRateLimit.period, '86400s');
  assert.match(policy.documentation.content, /\$\{log.extracted_label.fit_sport\}/);
  assert.doesNotMatch(policy.documentation.content, /\$\{metric.label.fit_sport\}/);
  assert.match(policy.documentation.content, /not distinct workouts/);
  assert.match(policy.documentation.content, /does not prove the sport is unsupported/);
  assert.doesNotMatch(JSON.stringify(policy), /userID|email_address|workoutTitle/);
});

test('malformed/unowned inventories and immutable-schema changes fail before writes', async () => {
  const collision = transport(false, true);
  await assert.rejects(applyActivityDeliveryMonitoring(bundle(), collision.request), /unowned/);
  assert.ok(collision.calls.every(call => call.method === 'GET'));

  for (const key of ['dashboards', 'alertPolicies', 'metrics']) {
    const source = transport(true); await assert.rejects(applyActivityDeliveryMonitoring(bundle(), async (method, url, body) => {
      const result = await source.request(method, url, body);

      return method === 'GET' && url.endsWith(`/${key}`) ? { [key]: [{}] } : result;
    }), /Malformed monitoring inventory/);
    assert.ok(source.calls.every(call => call.method === 'GET'));
  }

  const source = transport(true); const config = bundle(); config.metrics[0].metricDescriptor.labels.push({ key: 'new', valueType: 'STRING' });
  await assert.rejects(applyActivityDeliveryMonitoring(config, source.request), /Immutable log metric schema changed/);
  assert.ok(source.calls.every(call => call.method === 'GET'));
});

test('retained failures have a distinct aged-review warning and bounded labels', () => {
  const config = bundle();
  const policy = config.policies.find(p => p.userLabels.policy_id === 'retained-review');
  assert.equal(policy.severity, 'WARNING');
  assert.deepEqual(policy.conditions[0].conditionThreshold.aggregations[0].groupByFields, ['metric.label.destination', 'metric.label.reviewKind']);
  const metric = config.metrics.find(m => m.name.endsWith('overdue_review_samples_v1'));
  assert.match(metric.filter, /ageLowerBoundMs>=86400000/);
  const age = config.metrics.find(m => m.name.endsWith('review_age_v1'));
  assert.ok(age.bucketOptions.explicitBuckets.bounds.includes(7 * 86400000));
  assert.equal(age.bucketOptions.explicitBuckets.bounds.at(-1), 90 * 86400000);
  assert.doesNotMatch(metric.filter, /event="committed"/);
  assert.match(config.metrics.find(m => m.name.endsWith('probe_failures_v1')).filter, /review_sample_unavailable/);
  assert.match(config.metrics.find(m => m.name.endsWith('probe_failures_v1')).filter, /review_sample" jsonPayload.truncated=true/);
});
