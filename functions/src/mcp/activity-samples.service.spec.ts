import { ActivityTypes, DynamicDataLoader, DataHeartRate, DataPower, DataCadence, DataAltitude, DataLatitudeDegrees, EventImporterJSON, FileType, Privacy } from '@sports-alliance/sports-lib';
import { FitBaseType, FitEncoder, type FitEncoderField } from 'fit-file-parser/encoder';
import { getActivityChartDataFromSources, type ActivityChartSourceContext } from './activity-chart.service';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivitySampleCache, ACTIVITY_SAMPLE_CACHE_LIMITS } from './activity-sample-cache';
import { activitySampleResultBytes, ActivitySamplesCodec, ActivitySamplesDependencies, ActivitySamplesInput, buildActivitySampleDataset, MCP_ACTIVITY_SAMPLES_LIMITS, queryActivitySamples } from './activity-samples.service';

const caches: ActivitySampleCache[] = [];

afterEach(() => { caches.splice(0).forEach(cache => cache.clear()); });

function fixture(streams: Record<string, (number | null)[]> = { [DataHeartRate.type]: [100, null, 0, 140, 150] }) {
  let now = 1000000;
  const start = 1700000000000;
  const length = Math.max(1, ...Object.values(streams).map(values => values.length));
  const cache = new ActivitySampleCache(() => now);
  caches.push(cache);

  const deps: ActivitySamplesDependencies = {
    now: () => now, cache, activeOwner: vi.fn().mockResolvedValue(true),
    context: vi.fn().mockResolvedValue({identityFingerprint: 'identity', sourceFiles: [{path: 'private.fit', startDate: new Date(0)}],
      existingActivities: [{startDate: start, endDate: start + (length - 1) * 1000, type: ActivityTypes.Running, getStat: () => null}], targetExistingIndex: 0}),
    sourceVersions: vi.fn(async (_uid, _event, files) => files.map(file => ({...file, generation: '123'}))),
    loadSource: vi.fn().mockResolvedValue(Buffer.from('private original')), consumeParse: vi.fn().mockResolvedValue(undefined),
    parseSource: vi.fn(async () => EventImporterJSON.getEventFromJSON({
      name: 'Private title', srcFileType: FileType.FIT, description: 'private description', privacy: Privacy.Private,
      isMerge: false, startDate: start, endDate: start + (length - 1) * 1000, stats: {}, activities: [{
        name: 'Private child activity', startDate: start, endDate: start + (length - 1) * 1000, type: ActivityTypes.Running,
        powerMeter: false, trainer: false, stats: {}, streams, laps: [],
        creator: {name: 'Private device', serialNumber: 'serial', devices: []}, intensityZones: [], events: [],
      }],
    })),
  };

  const codec: ActivitySamplesCodec = {
    reference: (value, uid, connection) => {
      if (value !== 'ref' || uid !== 'u' || connection !== 'c') throw new Error('Invalid reference');

      return {activityId: 'a', eventId: 'e'};
    },
    encode: (value, uid, connection) => Buffer.from(JSON.stringify([uid, connection, value])).toString('base64url'),
    decode: (value, uid, connection) => {
      const [u, c, result] = JSON.parse(Buffer.from(value, 'base64url').toString());

      if (u !== uid || c !== connection) throw new Error('Invalid cursor');

      return result;
    },
  };

  const input: ActivitySamplesInput = {uid: 'u', connectionId: 'c', scopes: ['activity-details:read'], activityRef: 'ref', metrics: ['heart_rate'], limit: 2};

  return {deps, codec, input, advance: (ms: number) => { now += ms; }, run: (overrides: Partial<ActivitySamplesInput> = {}) => queryActivitySamples({...input, ...overrides}, deps, codec)};
}

const STREAM_FIXTURE_START = new Date('2026-07-01T08:00:00Z');

function originalStreamContext(path: string, type: ActivityTypes, durationSeconds: number): ActivityChartSourceContext {
  const startDate = STREAM_FIXTURE_START.getTime();

  return {
    sourceFiles: [{path, startDate: STREAM_FIXTURE_START}],
    targetExistingIndex: 0,
    existingActivities: [{startDate, endDate: startDate + durationSeconds * 1000, type, getStat: () => null}],
  };
}

function activityFit(sport: number, subSport: number, records: FitEncoderField[][]): Buffer {
  const fit = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(STREAM_FIXTURE_START);
  const end = start + records.length - 1;
  fit.writeMessage(0, [{number: 0, size: 1, baseType: FitBaseType.Enum, value: 4}]);
  records.forEach((fields, second) => fit.writeMessage(20, [
    {number: 253, size: 4, baseType: FitBaseType.Uint32, value: start + second},
    ...fields,
  ], 1));
  fit.writeMessage(18, [
    {number: 253, size: 4, baseType: FitBaseType.Uint32, value: end},
    {number: 2, size: 4, baseType: FitBaseType.Uint32, value: start},
    {number: 5, size: 1, baseType: FitBaseType.Enum, value: sport},
    {number: 6, size: 1, baseType: FitBaseType.Enum, value: subSport},
    {number: 7, size: 4, baseType: FitBaseType.Uint32, value: (end - start) * 1000},
    {number: 8, size: 4, baseType: FitBaseType.Uint32, value: (end - start) * 1000},
  ], 2);

  return Buffer.from(fit.close());
}

describe('v3 streams from original activity files', () => {
  it('uses the pinned FIT parser for signed vertical speed, running dynamics and temperature', async () => {
    const fit = activityFit(1, 0, [-500, 0, 1000].map((speed, index) => [
      {number: 13, size: 1, baseType: FitBaseType.Sint8, value: [-3, 0, 2][index]}, // °C
      {number: 32, size: 2, baseType: FitBaseType.Sint16, value: speed}, // m/s × 1000
      {number: 39, size: 2, baseType: FitBaseType.Uint16, value: 800 + index * 10}, // mm × 10
      {number: 41, size: 2, baseType: FitBaseType.Uint16, value: 2500 - index * 10}, // ms × 10
    ]));

    const result = await buildActivitySampleDataset(originalStreamContext('run.fit', ActivityTypes.Running, 2),
      ['temperature', 'vertical_speed', 'ground_contact_time', 'vertical_oscillation'], {loadSource: async () => fit});

    expect(result.series).toEqual([
      {metric: 'temperature', canonicalUnit: 'celsius', values: [-3, 0, 2]},
      {metric: 'vertical_speed', canonicalUnit: 'meters_per_second', values: [-0.5, 0, 1]},
      {metric: 'ground_contact_time', canonicalUnit: 'milliseconds', values: [250, 249, 248]},
      {metric: 'vertical_oscillation', canonicalUnit: 'millimeters', values: [80, 81, 82]},
    ]);
  });

  it('uses the FIT parser side flag for balance and preserves unscaled Grit and Flow scores', async () => {
    const fit = activityFit(2, 8, [0, 128, 255].map((balance, index) => [
      {number: 30, size: 1, baseType: FitBaseType.Uint8, value: balance}, // left 0%, right 0%, invalid
      {number: 114, size: 4, baseType: FitBaseType.Float32, value: [0, 20.25, 16][index]},
      {number: 115, size: 4, baseType: FitBaseType.Float32, value: [2.5, 3.25, 0][index]},
    ]));

    const result = await buildActivitySampleDataset(originalStreamContext('ride.fit', ActivityTypes.MountainBiking, 2),
      ['power_balance_left', 'power_balance_right', 'grit', 'flow'], {loadSource: async () => fit});

    expect(result.series).toEqual([
      {metric: 'power_balance_left', canonicalUnit: 'percent', values: [0, 100, null]},
      {metric: 'power_balance_right', canonicalUnit: 'percent', values: [100, 0, null]},
      {metric: 'grit', canonicalUnit: 'unitless', values: [0, 20.25, 16]},
      {metric: 'flow', canonicalUnit: 'unitless', values: [2.5, 3.25, 0]},
    ]);
  });

  it('selects FIT cadence only as a dependency for the swim stroke-rate stream', async () => {
    const fit = activityFit(5, 18, [30, 0, 33].map(value => [
      {number: 4, size: 1, baseType: FitBaseType.Uint8, value},
    ]));

    const parseSource = vi.fn(parseActivityFilePayload);

    const result = await buildActivitySampleDataset(originalStreamContext('swim.fit', ActivityTypes.OpenWaterSwimming, 2),
      ['stroke_rate'], {loadSource: async () => fit, parseSource});

    expect(result.series).toEqual([{metric: 'stroke_rate', canonicalUnit: 'strokes_per_minute', values: [30, 0, 33]}]);
    expect(parseSource.mock.calls[0][2]?.streams.includeTypes).toEqual(['Stroke Rate', 'Cadence']);
  });

  it('charts paired depth and Celsius from Suunto JSON across the full recording', async () => {
    const params = [
      {Depth: 0, Temperature: 278.15},
      {Depth: 3, Temperature: 277.15},
      {Depth: 6},
      {Depth: 9, Temperature: 276.15},
      {Depth: 6, Temperature: 277.15},
      {Depth: 3, Temperature: 278.15},
      {Depth: 0, Temperature: 278.15},
    ];

    const duration = params.length - 1;

    const source = Buffer.from(JSON.stringify({DeviceLog: {
      Device: {Name: 'Synthetic dive watch', SerialNumber: 'private-fixture', Info: {HW: '1', SW: '1'}},
      Header: {DateTime: STREAM_FIXTURE_START.toISOString(), Duration: duration},
      Samples: params.map((sample, second) => ({
        ...sample, TimeISO8601: new Date(STREAM_FIXTURE_START.getTime() + second * 1000).toISOString(),
        ...(second === 0 ? {Events: [{Activity: {ActivityType: 53}}]} : {}),
        ...(second === duration ? {Events: [{Lap: {Type: 'Stop'}}]} : {}),
      })),
    }}));

    const context = originalStreamContext('snorkel.json', ActivityTypes.Snorkeling, duration);
    const dependencies = {loadSource: async () => source};
    const samples = await buildActivitySampleDataset(context, ['depth', 'temperature'], dependencies);
    expect(samples.series).toEqual([
      {metric: 'depth', canonicalUnit: 'meters', values: [0, 3, 6, 9, 6, 3, 0]},
      {metric: 'temperature', canonicalUnit: 'celsius', values: [5, 4, null, 3, 4, 5, 5]},
    ]);

    const chart = await getActivityChartDataFromSources(context, {
      metrics: ['depth', 'temperature'], xAxis: 'elapsed_time', maxPoints: 4,
    }, dependencies);

    expect(chart.series).toMatchObject([
      {metric: 'depth', xValues: [0, 1, 3, 6], values: [0, 3, 9, 0]},
      {metric: 'temperature', xValues: [0, 3, 5, 6], values: [5, 3, 5, 5], missingSampleCount: 1},
    ]);
    expect(JSON.stringify(chart)).not.toContain('private-fixture');
  });

  it('leaves vertical speed missing when FIT records contain only altitude', async () => {
    const fit = activityFit(1, 0, [3200, 3210, 3200].map(value => [
      {number: 2, size: 2, baseType: FitBaseType.Uint16, value},
    ]));

    const result = await buildActivitySampleDataset(originalStreamContext('altitude.fit', ActivityTypes.Running, 2),
      ['altitude', 'vertical_speed'], {loadSource: async () => fit});

    expect(result.series[0]).toMatchObject({metric: 'altitude', values: [140, 142, 140]});
    expect(result.series[1]).toMatchObject({metric: 'vertical_speed', values: []});
  });
});

describe('activity samples', () => {
  it('reads EnergySense from the original JSON with canonical units, null gaps, zero and rebound across pages', async () => {
    try { DynamicDataLoader.getDataClassFromDataType('Estimated Sustainable Distance'); } catch { return; }

    const start = 1700000000000;
    const iso = (second: number) => new Date(start + second * 1000).toISOString();
    const f = fixture({Stamina: [80, null, 0, 90]});
    delete f.deps.parseSource;
    vi.mocked(f.deps.context).mockResolvedValue({identityFingerprint: 'identity', sourceFiles: [{path: 'private.json'}],
      existingActivities: [{startDate: start, endDate: start + 3000, type: ActivityTypes.Running, getStat: () => null}], targetExistingIndex: 0});
    vi.mocked(f.deps.loadSource).mockResolvedValue(Buffer.from(JSON.stringify({DeviceLog: {
      Device: {Name: 'private-device', SerialNumber: 'private-serial', Info: {HW: '1', SW: '1'}},
      Header: {DateTime: iso(0), Duration: 3, EnduranceValid: 0},
      Windows: [{Window: {Type: 'Activity', Duration: 3, EnduranceDistance: {Cur: 8200, Min: 0}}}],
      Samples: [{TimeISO8601: iso(0), Events: [{Activity: {ActivityType: 3}}], Endurance: 80, EnduranceDistance: 8000},
        {TimeISO8601: iso(1), Endurance: null, EnduranceDistance: null},
        {TimeISO8601: iso(2), Endurance: 0, EnduranceDistance: 0},
        {TimeISO8601: iso(3), Events: [{Lap: {Type: 'Stop'}}], Endurance: 90, EnduranceDistance: 9000}],
    }})));
    const metrics = ['EnergySense endurance', 'EnergySense sustainable distance'];
    const first = await f.run({metrics});
    const second = await f.run({metrics, cursor: first.nextCursor!});
    expect(first.series.map(series => [series.metric, series.canonicalUnit, series.values])).toEqual([
      ['estimated_sustainable_distance', 'meters', [8000, null]], ['stamina', 'percent', [80, null]],
    ]);
    expect(second.series.map(series => series.values)).toEqual([[0, 9000], [0, 90]]);
    expect(second.nextCursor).toBeNull();
    expect(f.deps.loadSource).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([first, second])).not.toMatch(/private|EnduranceValid|EnduranceDistance|8200/);
    await expect(f.run({metrics: ['EnergySense']})).rejects.toMatchObject({code: 'invalid_request'});
  });

  it('reconstructs three hours of aligned readings across pages, preserving zeros, gaps and the final second with one parse', async () => {
    const hr = Array.from({length: 10801}, (_, i) => i % 19 === 0 ? null : 90 + i % 90);
    const power = Array.from({length: 10799}, (_, i) => i % 50 ? 200 : 0);
    const f = fixture({[DataHeartRate.type]: hr, [DataPower.type]: power, [DataLatitudeDegrees.type]: Array(10801).fill(37)});
    const times: number[] = [], hearts: (number | null)[] = [], watts: (number | null)[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      const result = await f.run({metrics: ['hr', 'watts'], limit: 2000, cursor});
      expect(result.range).toEqual({startOffsetSeconds: 0, endOffsetSeconds: 10801, totalSampleCount: 10801});
      expect(result.page.returnedSampleCount).toBe(result.elapsedTimeSeconds.length);
      expect(result.series.every(series => series.values.length === result.page.returnedSampleCount)).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(/Private|private|serial|Latitude|sourceActivityKey|bucket/);
      times.push(...result.elapsedTimeSeconds); hearts.push(...result.series[0].values); watts.push(...result.series[1].values);
      cursor = result.nextCursor ?? undefined;
      pages++;
    } while (cursor);

    expect(pages).toBe(6);
    expect(times).toEqual(Array.from({length: 10801}, (_, i) => i));
    expect(hearts).toEqual(hr); expect(watts).toEqual([...power, null, null]);
    expect(f.deps.loadSource).toHaveBeenCalledTimes(1); expect(f.deps.consumeParse).toHaveBeenCalledTimes(1);
    expect(f.deps.parseSource).toHaveBeenCalledTimes(1); expect(f.deps.context).toHaveBeenCalledTimes(12);
    // The negative output check must cover names actually retained by JSON hydration.
    const parsed = await vi.mocked(f.deps.parseSource).mock.results[0].value;
    expect(parsed.getFirstActivity().name).toBe('Private child activity');
    expect(parsed.getFirstActivity().creator.name).toBe('Private device');
  });

  it('uses inclusive start/exclusive end, deduplicates aliases, and pads absent metrics with null', async () => {
    const f = fixture();
    const page = await f.run({metrics: ['hr', 'heart rate', 'power'], startOffsetSeconds: 1, endOffsetSeconds: 4, limit: 10});
    expect(page.elapsedTimeSeconds).toEqual([1, 2, 3]);
    expect(page.series).toEqual([
      {metric: 'heart_rate', canonicalUnit: 'beats_per_minute', sourceSampleCount: 5, missingSampleCount: 1, values: [null, 0, 140]},
      {metric: 'power', canonicalUnit: 'watts', sourceSampleCount: 0, missingSampleCount: 3, values: [null, null, null]},
    ]);
    expect(page.nextCursor).toBeNull();
    expect((await f.run({startOffsetSeconds: 20})).page).toEqual({startOffsetSeconds: 5, endOffsetSeconds: 5, returnedSampleCount: 0});
    expect((await f.run({metrics: ['power']})).range.totalSampleCount).toBe(0);
  });

  it('preserves non-finite and missing values as null and clamps ranges to available data', async () => {
    const f = fixture({[DataHeartRate.type]: [NaN, Infinity, -Infinity, 0]});
    expect((await f.run({endOffsetSeconds: 100, limit: 100})).series[0].values).toEqual([null, null, null, 0]);
  });

  it.each([
    {scopes: []}, {metrics: []}, {metrics: ['latitude']}, {metrics: ['hr', 'power', 'speed', 'distance', 'cadence']},
    {limit: 0}, {limit: 10001}, {startOffsetSeconds: -1}, {endOffsetSeconds: 0}, {startOffsetSeconds: 2, endOffsetSeconds: 1}, {cursor: 'x'.repeat(513)},
  ])('rejects invalid input before reads: %j', async invalid => {
    const f = fixture(); await expect(f.run(invalid)).rejects.toMatchObject({code: 'invalid_request'});
    expect(f.deps.context).not.toHaveBeenCalled(); expect(f.deps.loadSource).not.toHaveBeenCalled();
  });

  it.each([{metrics: ['power']}, {limit: 3}, {startOffsetSeconds: 1}, {endOffsetSeconds: 4}])('binds continuation to the complete query: %j', async changes => {
    const f = fixture(); const first = await f.run();
    await expect(f.run({...changes, cursor: first.nextCursor!})).rejects.toMatchObject({code: 'invalid_request'});
    expect(f.deps.loadSource).toHaveBeenCalledTimes(1);
  });

  it('expires cursors but permits a cold cache to reparse and safely continue', async () => {
    const f = fixture(); const first = await f.run();
    f.deps.cache.clear();
    const second = await f.run({cursor: first.nextCursor!});
    expect(second.elapsedTimeSeconds).toEqual([2, 3]); expect(f.deps.consumeParse).toHaveBeenCalledTimes(2);
    f.advance(MCP_ACTIVITY_SAMPLES_LIMITS.cursorTtlMs);
    await expect(f.run({cursor: second.nextCursor!})).rejects.toMatchObject({code: 'invalid_request'});
  });

  it('rejects changed parser output when continuing on a cold instance', async () => {
    const hr = [1, 2, 3, 4, 5]; const f = fixture({[DataHeartRate.type]: hr}); const first = await f.run();
    f.deps.cache.clear(); hr[0] = 999;
    await expect(f.run({cursor: first.nextCursor!})).rejects.toThrow('sample data changed');
  });

  it('checks ownership, object existence and source revisions even for warm cached pages', async () => {
    const f = fixture(); const first = await f.run();
    vi.mocked(f.deps.activeOwner).mockResolvedValueOnce(false);
    await expect(f.run({cursor: first.nextCursor!})).rejects.toMatchObject({code: 'detail_not_available'});
    vi.mocked(f.deps.sourceVersions).mockRejectedValueOnce(new Error('deleted'));
    await expect(f.run({cursor: first.nextCursor!})).rejects.toThrow('deleted');
    vi.mocked(f.deps.sourceVersions).mockImplementation(async (_u, _e, files) => files.map(file => ({...file, generation: '456'})));
    await expect(f.run({cursor: first.nextCursor!})).rejects.toThrow('source changed');
    expect(f.deps.loadSource).toHaveBeenCalledTimes(1);
  });

  it('rejects a source changed or owner deleted during the read', async () => {
    const f = fixture();
    vi.mocked(f.deps.sourceVersions).mockResolvedValueOnce([{path: 'private.fit', startDate: new Date(0), generation: '123'}])
      .mockResolvedValueOnce([{path: 'private.fit', startDate: new Date(0), generation: '456'}]);
    await expect(f.run()).rejects.toThrow('source changed during');
    vi.mocked(f.deps.activeOwner).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(f.run()).rejects.toMatchObject({code: 'detail_not_available'});
  });

  it('automatically reduces expensive pages to fit the byte bound without losing rows', async () => {
    const values = Array.from({length: 10001}, (_, i) => (i + 1) * (Math.PI * 1e100));
    const f = fixture({[DataHeartRate.type]: values, [DataPower.type]: values, [DataCadence.type]: values, [DataAltitude.type]: values});
    let cursor: string | undefined; const times: number[] = [];

    do {
      const result = await f.run({metrics: ['hr', 'power', 'cadence', 'altitude'], limit: 10000, cursor});
      expect(activitySampleResultBytes(result)).toBeLessThanOrEqual(MCP_ACTIVITY_SAMPLES_LIMITS.responseBytes);
      expect(result.page.returnedSampleCount).toBeLessThan(10000);
      times.push(...result.elapsedTimeSeconds); cursor = result.nextCursor ?? undefined;
    } while (cursor);

    expect(times).toEqual(Array.from({length: 10001}, (_, i) => i));
  });

  it('retains the shared parser selected-sample bound', async () => {
    const f = fixture({[DataHeartRate.type]: Array(250001).fill(100)});
    await expect(f.run()).rejects.toMatchObject({code: 'query_too_large'});
  });

  it('parses a real GPX source using the production parser', async () => {
    const start = Date.parse('2026-07-01T08:00:00Z');
    const context = {sourceFiles: [{path: 'original.gpx', startDate: new Date(start)}], existingActivities: [{startDate: start, endDate: start + 2000, type: ActivityTypes.Running, getStat: () => null}], targetExistingIndex: 0};
    const gpx = '<?xml version="1.0"?><gpx version="1.1" creator="fixture" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><type>Running</type><trkseg>' + [100, 120, 140].map((hr, i) => `<trkpt lat="60.1" lon="24.${1000 + i}"><time>2026-07-01T08:00:0${i}Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${hr}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>`).join('') + '</trkseg></trk></gpx>';
    const result = await buildActivitySampleDataset(context, ['heart_rate'], {loadSource: async () => Buffer.from(gpx)});
    expect(result.series[0].values).toEqual([100, 120, 140]);
  });
});

describe('activity sample cache', () => {
  const data = {activityType: 'Running', length: 1, digest: 'hash', series: [{metric: 'hr', canonicalUnit: 'bpm', values: [1]}]};
  it('coalesces concurrent identical parses and bounds concurrent different parses', async () => {
    const f = fixture(); let release!: () => void;

    const build = vi.fn(async () => {
      await new Promise<void>(resolve => { release = resolve; });

      return data;
    });

    const a = f.deps.cache.load('a', build), same = f.deps.cache.load('a', build);
    const b = f.deps.cache.load('b', async () => data);
    await expect(f.deps.cache.load('c', async () => data)).rejects.toThrow('busy');
    release(); expect(await a).toBe(await same); await b; expect(build).toHaveBeenCalledTimes(1);
  });
  it('does not repopulate after clear while a build is pending', async () => {
    const f = fixture(); let release!: (value: typeof data) => void;
    const pending = f.deps.cache.load('a', () => new Promise(resolve => { release = resolve; }));
    await Promise.resolve(); f.deps.cache.clear(); release(data); await pending;
    const build = vi.fn(async () => data); await f.deps.cache.load('a', build);
    expect(build).toHaveBeenCalledTimes(1);
  });
  it('expires private arrays even without another request and enforces the aggregate memory bound', async () => {
    const f = fixture(); const cache = f.deps.cache;
    const large = {...data, series: [{...data.series[0], values: Array(250000).fill(Math.PI)}]};
    const build = vi.fn(async () => large);
    // Each item fits the per-entry bound; three exceed the aggregate bound.
    await cache.load('a', build); await cache.load('b', build); await cache.load('c', build);
    await cache.load('a', build); expect(build).toHaveBeenCalledTimes(4);
    cache.clear(); vi.useFakeTimers();

    try {
      await cache.load('small', async () => data);
      vi.advanceTimersByTime(ACTIVITY_SAMPLE_CACHE_LIMITS.ttlMs);
      const again = vi.fn(async () => data); await cache.load('small', again); expect(again).toHaveBeenCalledTimes(1);
    } finally { cache.clear(); vi.useRealTimers(); }
  });
  it('expires entries, evicts least recently used entries, and never caches failures or oversized datasets', async () => {
    const f = fixture(); const build = vi.fn(async () => data);
    await expect(f.deps.cache.load('a', async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    await f.deps.cache.load('a', build); await f.deps.cache.load('a', build); expect(build).toHaveBeenCalledTimes(1);
    f.advance(ACTIVITY_SAMPLE_CACHE_LIMITS.ttlMs); await f.deps.cache.load('a', build); expect(build).toHaveBeenCalledTimes(2);

    for (let i = 0; i < 8; i++) await f.deps.cache.load(String(i), build);
    await f.deps.cache.load('a', build); expect(build).toHaveBeenCalledTimes(11);
    const large = vi.fn(async () => ({...data, series: [{...data.series[0], values: Array(600000).fill(1)}]}));
    await f.deps.cache.load('large', large); await f.deps.cache.load('large', large); expect(large).toHaveBeenCalledTimes(2);
  });
});
