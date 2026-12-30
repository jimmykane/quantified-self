import { validateTarget } from '../monitoring/target.mjs';

export const OWNER = 'qs-demo-account-monitoring-v1';
export const SERVICES = ['managedemoaccounts', 'processdemoaccount', 'recoverdemoaccounts'];
export const EVENTS = ['ready', 'removed', 'failed', 'dispatch_failed', 'overdue', 'observation_unknown', 'heartbeat'];
const runbook = 'https://github.com/jimmykane/quantified-self/blob/develop/docs/demo-accounts.md#monitoring';
const metricName = key => 'qs_demo_account_' + key + '_v1';

export function buildDemoAccountMonitoring(project, channel) {
  validateTarget(project, channel);
  const runtime = `resource.type="cloud_run_revision" resource.labels.project_id="${project}" resource.labels.location="europe-west3"`;
  const services = SERVICES.map(s => '"' + s + '"');
  const base = runtime + ' resource.labels.service_name=(' + services.join(' OR ') + ') jsonPayload.component="demo_account"';

  const metrics = EVENTS.map(event => ({
    name: metricName(event), description: '[' + OWNER + '] Demo account ' + event + ' observations without private labels.',
    filter: base + ' jsonPayload.outcome="' + event + '"' + (event === 'overdue' ? ' jsonPayload.age>=900' : ''),
    metricDescriptor: { metricKind: 'DELTA', valueType: 'INT64', unit: '1', labels: [] }, labelExtractors: {},
  }));

  const filter = key => `metric.type="logging.googleapis.com/user/${metricName(key)}" ${runtime}`;
  const aggregation = { alignmentPeriod: '900s', perSeriesAligner: 'ALIGN_SUM', crossSeriesReducer: 'REDUCE_SUM', groupByFields: [] };
  const runtimeErrors = `metric.type="run.googleapis.com/request_count" ${runtime} resource.labels.service_name=one_of(${services.join(', ')}) metric.labels.response_code_class="5xx"`;

  const alerts = [
    ['failed', 'Committed job failure', 0],
    ['dispatch_failed', 'Task enqueue failed', 0],
    ['overdue', 'Job idle for at least 15 minutes', 0],
    ['observation_unknown', 'Recovery sample incomplete', 1],
    ['heartbeat', 'Recovery heartbeat missing'],
    ['runtime', 'Handler HTTP failures', 2],
  ];

  const policies = alerts.map(([id, title, thresholdValue]) => {
    const condition = id === 'heartbeat'
      ? { conditionAbsent: { filter: filter(id), aggregations: [aggregation], duration: '1800s', trigger: { count: 1 } } }
      : { conditionThreshold: { filter: id === 'runtime' ? runtimeErrors : filter(id), aggregations: [aggregation],
        comparison: 'COMPARISON_GT', thresholdValue, duration: '0s', trigger: { count: 1 } } };

    return {
      displayName: 'QS Demo accounts · ' + title, enabled: true,
      severity: ['heartbeat', 'observation_unknown'].includes(id) ? 'WARNING' : 'ERROR',
      userLabels: { managed_by: OWNER, policy_id: id }, notificationChannels: channel ? [channel] : [], combiner: 'OR',
      alertStrategy: { autoClose: '7200s', notificationPrompts: ['OPENED', 'CLOSED'] },
      conditions: [{ displayName: title, ...condition }],
      documentation: { mimeType: 'text/markdown', content: '[Runbook](' + runbook + '). Check the last committed phase in Admin. Keep account identifiers and payloads out of alerts.' },
    };
  });

  const widgets = EVENTS.map(key => ({
    title: key === 'overdue' ? 'Overdue by 15 minutes or more' : key.replaceAll('_', ' '),
    xyChart: { dataSets: [{ plotType: 'LINE', timeSeriesQuery: { timeSeriesFilter: { filter: filter(key), aggregation } } }],
      yAxis: { label: 'observations', scale: 'LINEAR' } },
  }));

  return { project, metrics, policies, dashboard: { displayName: 'QS Demo accounts', labels: { [OWNER]: '' },
    mosaicLayout: { columns: 12, tiles: widgets.map((widget, i) => ({
      xPos: i % 2 * 6, yPos: Math.floor(i / 2) * 4, width: 6, height: 4, widget,
    })) } } };
}
