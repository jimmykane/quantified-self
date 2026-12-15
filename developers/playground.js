const $ = (q) => document.querySelector(q),
  all = (q) => [...document.querySelectorAll(q)];

const root = document.documentElement;
const views = ['platform', 'playground', 'partners', 'catalog', 'docs'];
const read = 'activity-details:read';

const tools = {
  list: {
    label: 'Activities',
    name: 'list_activities',
    desc: 'Find completed workouts and select one to inspect its data.',
    scope: read,
  },
  chart: {
    label: 'Activity streams',
    name: 'get_activity_chart_data',
    desc: 'Read time series for a single activity.',
    scope: read,
  },
  laps: {
    label: 'Laps',
    name: 'list_activity_laps',
    desc: 'Compare laps in a workout and inspect readings from any lap.',
    scope: read,
  },
  samples: {
    label: 'Samples',
    name: 'get_activity_samples',
    desc: 'Inspect one-second readings for a selected interval.',
    scope: read,
  },
  metric: {
    label: 'Distance trends',
    name: 'query_metric',
    desc: 'Compare daily distances by sport and open the workouts behind a total.',
    scope: 'metrics:read',
  },
  sleep: {
    label: 'Sleep summary',
    name: 'query_sleep_summary',
    desc: 'Review daily sleep duration and scores for a selected period.',
    scope: 'sleep:read',
  },
};

const settings = { [read]: true, 'metrics:read': true, 'sleep:read': true };
const symbol = (name) => '<i aria-hidden="true">' + name + '</i>';

const highlight = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(
      /"([^"]*)"(\s*:)?|\b\d+(\.\d+)?\b/g,
      (a, b, c) => '<span class="' + (c ? 'key' : b ? 'val' : 'num') + '">' + a + '</span>',
    );

const codeBlock = (obj) => highlight(JSON.stringify(obj, null, 2));
const link = (text, attr) => '<button class="link" ' + attr + '>' + text + '</button>';

const start = Date.parse('2026-11-30T00:00:00Z'),
  day = (i) => start + i * 86400000;

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const date = (i) => dateFormat.format(day(i));
const iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z');
const elapsed = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
const range = (n) => Array.from({ length: n }, (_, i) => i);
const avg = (a) => Math.round(a.reduce((s, v) => s + v, 0) / a.length);

const list = data.activities.map((a, id) => ({
  ...a,
  id,
  ref: 'sample_activity_' + String(id + 1).padStart(2, '0'),
  start: day(a.i) + (a.sport === 'Running' ? 7 : 15) * 3600000,
}));

const defaults = (key) => ({
  id: 0,
  hr: true,
  power: true,
  points: 240,
  period: 14,
  sport: key === 'list' ? 'All' : 'Running',
  lap: 0,
  limit: 10,
});

const metrics = {
  heart_rate: {
    label: 'Heart rate',
    canonical: 'beats_per_minute',
    statSuffix: 'HeartRateBpm',
    unit: data.hr.unit,
    display: data.hrDisplay,
  },
  power: {
    label: 'Power',
    canonical: 'watts',
    statSuffix: 'PowerWatts',
    unit: data.w.unit,
    display: data.powerDisplay,
  },
};

let concept = 'platform',
  theme = null,
  chart,
  tool = 'chart',
  params = defaults('chart'),
  draft = false,
  input = 'form',
  format = 'chart',
  page = 0,
  response = null,
  historyItems = [],
  timer;

const css = (k) =>
  getComputedStyle(root)
    .getPropertyValue('--' + k)
    .trim();

const dark = () => root.classList.contains('dark-theme');
const color = (k) => (k === 'heart_rate' ? css('ink') : css('series'));

function traceAt(a, t, m) {
  const z = (t * 240) / a.seconds,
    i = Math.floor(z),
    raw = data[m === 'power' ? 'power' : 'heart'];

  const f = raw[i] + (raw[Math.min(i + 1, 240)] - raw[i]) * (z - i);

  if (!a.id) return Math.round(f);
  const phase = t / a.seconds;

  if (a.sport === 'Running') {
    const climb = Math.min(1, phase * 9) * Math.min(1, (1 - phase) * 12);

    return Math.round(
      m === 'heart_rate'
        ? 100 +
            climb * (39 + (a.id % 5) + phase * 17 + 5 * Math.sin(phase * 26) + 2 * Math.cos(t / 14)) +
            Math.sin(t / 3)
        : 130 + climb * (128 + 17 * Math.sin(phase * 26) + 10 * Math.sin(t / 4) + 13 * Math.cos(t / 3)),
    );
  }

  return Math.round(f * (1 - a.id * 0.01) + 4 * Math.sin(t / 50));
}

function lapsFor(a) {
  const length = a.id === 0 ? 300 : Math.ceil(a.seconds / 360) * 60;

  return range(Math.ceil(a.seconds / length)).map((i) => [i * length, Math.min((i + 1) * length, a.seconds)]);
}

const selected = (p) => [...(p.hr ? ['heart_rate'] : []), ...(p.power ? ['power'] : [])];

function request(k, p) {
  const a = list[p.id];
  const onDay = Number.isInteger(p.day);

  const bounds = {
    start: iso(day(onDay ? p.day : 14 - p.period)),
    end: iso(day(onDay ? p.day + 1 : 14) - 1000),
  };

  const args = { activityRef: a.ref };
  const name = tools[k].name;

  if (k === 'chart')
    return { name, arguments: { ...args, metrics: selected(p), xAxis: 'elapsed_time', maxPoints: p.points } };

  if (k === 'laps') return { name, arguments: args };

  if (k === 'samples') {
    const [startOffsetSeconds, endOffsetSeconds] = lapsFor(a)[p.lap];

    return { name, arguments: { ...args, metrics: selected(p), startOffsetSeconds, endOffsetSeconds } };
  }

  if (k === 'list') {
    const filters = { ...bounds, limit: p.limit };

    if (p.sport !== 'All') filters.activityTypes = [p.sport];

    return { name, arguments: filters };
  }

  if (k === 'metric')
    return {
      name,
      arguments: {
        metric: 'Distance',
        aggregation: 'total',
        activityTypes: [p.sport],
        interval: 'daily',
        ...bounds,
        timeZone: 'UTC',
      },
    };

  return { name, arguments: { ...bounds, groupBy: 'day', timeZone: 'UTC' } };
}

// Keep missing readings null. An elapsed second in the chart maps to the
// same synthetic stream used by lap statistics and sample inspection.
function activityStats(a, from = 0, to = a.seconds) {
  const seconds = to - from;

  const stats = {
    durationSeconds: seconds,
    distanceMeters: Math.round((a.meters * seconds) / a.seconds),
    averageSpeedMetersPerSecond: a.meters / a.seconds,
    maximumSpeedMetersPerSecond: null,
    averageCadenceRpm: null,
    maximumCadenceRpm: null,
    ascentMeters: null,
    descentMeters: null,
    energyKilocalories: null,
  };

  for (const [metric, { statSuffix: field }] of Object.entries(metrics)) {
    const readings = range(seconds).map((t) => traceAt(a, from + t, metric));
    stats['average' + field] = avg(readings);
    stats['maximum' + field] = Math.max(...readings);
  }

  return stats;
}

function execute(k, p) {
  const a = list[p.id],
    ms = selected(p),
    meta = tools[k];

  const ret = { rows: [], stats: [], name: meta.name, drills: [], chart: true };
  const drill = (label, key) => link(label, 'data-drill="' + key + '"');

  if (!settings[meta.scope])
    return {
      denied: true,
      chart: false,
      rows: [],
      json: { isError: true, content: [{ type: 'text', text: 'Missing permission ' + meta.scope }] },
    };

  if (k === 'chart' || k === 'samples') {
    const whole = k === 'chart';
    const [from, end] = whole ? [0, a.seconds] : lapsFor(a)[p.lap];

    const seconds = whole
      ? range(p.points).map((i) => Math.round((i * a.seconds) / (p.points - 1)))
      : range(end - from).map((i) => from + i);

    const series = ms.map((metric) => {
      const stream = {
        metric,
        canonicalUnit: metrics[metric].canonical,
        sourceSampleCount: a.seconds + 1,
        missingSampleCount: 0,
        values: seconds.map((t) => traceAt(a, t, metric)),
      };

      if (whole) {
        stream.returnedSampleCount = seconds.length;
        stream.xValues = seconds;
      }

      return stream;
    });

    ret.json = whole
      ? { activityType: a.sport, xAxis: 'elapsed_time', xAxisUnit: 'seconds', series }
      : {
          activityType: a.sport,
          sampling: 'all_available',
          timeUnit: 'seconds',
          sampleIntervalSeconds: 1,
          range: { startOffsetSeconds: from, endOffsetSeconds: end, totalSampleCount: seconds.length },
          page: { startOffsetSeconds: from, endOffsetSeconds: end, returnedSampleCount: seconds.length },
          elapsedTimeSeconds: seconds,
          series,
          nextCursor: null,
        };
    ret.series = series.map((s) => ({ id: s.metric, values: s.values }));
    ret.times = seconds;
    ret.head = ['Elapsed', ...ms.map((m) => metrics[m].label)];
    ret.rows = seconds.map((t, i) => [
      elapsed(t),
      ...series.map((s) => metrics[s.metric].display[s.values[i]] + ' ' + metrics[s.metric].unit),
    ]);
    // Chart resolution affects the plotted points only. Interval samples are full resolution.
    const workout = whole ? activityStats(a) : null;
    ret.stats = series.map(({ metric, values }) => {
      const { label, statSuffix, display, unit } = metrics[metric];
      const average = workout ? workout['average' + statSuffix] : avg(values);

      return ['Avg. ' + label.toLowerCase(), display[average], unit, metric];
    });
    ret.stats.push([
      'Duration',
      whole ? a.duration.value : data.durations[Math.round((end - from) / 60)].value,
    ]);
    ret.note = seconds.length + (whole ? ' points per stream' : ' samples per stream');
    ret.drills = whole
      ? [drill('View laps', 'laps'), drill('Inspect samples', 'samples')]
      : [drill('Full workout', 'chart'), drill('View laps', 'laps')];
  } else if (k === 'laps') {
    let items = lapsFor(a).map(([from, to], index) => {
      return {
        index,
        lapNumber: index + 1,
        startTimeMs: a.start + from * 1000,
        endTimeMs: a.start + to * 1000,
        type: null,
        startSampleIndex: from,
        endSampleIndex: to - 1,
        stats: activityStats(a, from, to),
      };
    });

    ret.json = { items, nextCursor: null };
    ret.head = ['Lap', 'Time', 'Avg. HR', 'Avg. power', ''];
    ret.rows = items.map((v, i) => [
      i + 1,
      elapsed(v.stats.durationSeconds),
      data.hrDisplay[v.stats.averageHeartRateBpm] + ' ' + data.hr.unit,
      data.powerDisplay[v.stats.averagePowerWatts] + ' ' + data.w.unit,
      link('Samples', 'data-lap="' + i + '"'),
    ]);
    ret.labels = items.map((v, i) => 'L' + (i + 1));
    ret.series = [
      { id: 'power', values: items.map((v) => v.stats.averagePowerWatts) },
      { id: 'heart_rate', values: items.map((v) => v.stats.averageHeartRateBpm) },
    ];
    ret.stats = [
      ['Workout', a.sport],
      ['Laps', items.length],
      ['Duration', a.duration.value],
    ];
    ret.note = items.length + ' laps';
    ret.drills = [drill('Full workout', 'chart'), drill('Inspect samples', 'samples')];
  } else if (k === 'list') {
    const matches = list.filter(
      (a) =>
        (p.sport === 'All' || p.sport === a.sport) &&
        (p.day === undefined ? a.i >= 14 - p.period : a.i === p.day),
    );

    const shown = matches.slice(0, p.limit);
    ret.json = {
      activities: shown.map((v) => ({
        activityRef: v.ref,
        activityType: v.sport,
        startTimeMs: v.start,
        endTimeMs: v.start + v.seconds * 1000,
        locationRedacted: true,
        appUrl: 'https://example.com/activities/' + v.ref,
        powerMeter: v.sport === 'Cycling',
        trainer: false,
        jumpCount: null,
        supportedDetailKinds: ['laps'],
        stats: activityStats(v),
      })),
      scannedActivityCount: shown.length,
      skippedActivityCount: 0,
      nextCursor: shown.length < matches.length ? 'sample_page_' + shown.length : null,
      scanComplete: matches.length === shown.length,
    };
    ret.head = ['Date', 'Sport', 'Distance', 'Duration', ''];
    ret.rows = shown.map((v) => [
      date(v.i),
      v.sport,
      v.distance.text,
      elapsed(v.seconds),
      link('Open', 'data-activity="' + v.id + '"'),
    ]);
    ret.chart = false;
    ret.note = shown.length + ' of ' + matches.length + ' activities';
    ret.drills = [drill('Distance trends', 'metric')];
  } else {
    const idx = range(p.period).map((i) => i + 14 - p.period),
      sleep = k === 'sleep',
      days = idx.map((i) => list.find((a) => a.i === i && a.sport === p.sport));

    ret.labels = idx.map(date);

    if (sleep) {
      ret.json = {
        timeZone: 'UTC',
        groupBy: 'day',
        matchedSessionCount: p.period,
        buckets: idx.map((i) => ({
          bucketStartMs: day(i),
          sessionCount: 1,
          averageDurationSeconds: data.minutes[i] * 60,
          averageScore: data.scores[i],
          totalDurationSeconds: data.minutes[i] * 60,
          averageInBedDurationSeconds: null,
          averageVitals: {},
          providers: ['GarminAPI'],
          stageDurationsSeconds: { unknown: data.minutes[i] * 60 },
        })),
      };
      ret.rows = idx.map((i) => [date(i), data.slept[i], data.scores[i]]);
      ret.head = ['Date', 'Sleep duration', 'Sleep score'];
      ret.series = [{ id: 'sleep', values: idx.map((i) => data.minutes[i]) }];
      ret.stats = [
        ['Nights', idx.length],
        ['Avg. score', avg(idx.map((i) => data.scores[i]))],
      ];
      ret.drills = [drill('Activity trends', 'metric')];
      ret.note = idx.length + ' nights';
    } else {
      const total = data.totals[p.sport + p.period];
      ret.json = {
        matchedEventCount: days.filter(Boolean).length,
        metric: { type: 'Distance', displayType: 'Distance', unit: 'm', unitSystem: 'metric' },
        aggregation: {
          dataType: 'Distance',
          valueType: 'Total',
          categoryType: 'Date Type',
          resolvedTimeInterval: 2,
          buckets: days.filter(Boolean).map((a) => ({
            bucketKey: day(a.i),
            time: day(a.i),
            totalCount: 1,
            aggregateValue: a.meters,
            seriesValues: { [a.sport]: a.meters },
            seriesCounts: { [a.sport]: 1 },
          })),
        },
      };
      ret.head = ['Date', 'Distance', 'Activities', ''];
      ret.rows = idx.map((i, j) => [
        date(i),
        days[j]?.distance.text || '—',
        days[j] ? 1 : 0,
        days[j] ? link('Activities', 'data-day="' + i + '"') : '',
      ]);
      ret.stats = [
        ['Total distance', total.value, total.unit],
        ['Activities', days.filter(Boolean).length],
        ['Days', p.period],
      ];
      ret.series = [{ id: 'distance', values: days.map((a) => (a ? Number(a.distance.value) : null)) }];
      ret.note = idx.length + ' days';
      ret.drills = [drill('List activities', 'list')];
    }
  }

  return ret;
}
