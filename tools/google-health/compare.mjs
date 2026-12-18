import { parseActivityFilePayload } from '../../functions/lib/functions/src/shared/activity-file-parser.js';
import { getActivityParserDiagnostics } from '../../functions/lib/functions/src/shared/activity-parser-diagnostics.js';
import { XmlDOMParser } from '../../functions/lib/functions/src/shared/xml-parser.js';
import { createParsingOptions } from '../../functions/lib/shared/parsing-options.js';

const fields = {
  Latitude: 'LatitudeDegrees', Longitude: 'LongitudeDegrees', Altitude: 'AltitudeMeters',
  'Heart Rate': 'HeartRateBpm', Cadence: 'Cadence', Speed: 'Speed', Power: 'Watts', Distance: 'DistanceMeters',
};

const nodes = (root, tag) => Array.from(root.getElementsByTagNameNS('*', tag));
const value = (root, tag) => nodes(root, tag)[0]?.textContent?.trim();
const numeric = input => input !== '' && input != null && Number.isFinite(Number(input)) ? Number(input) : NaN;
const offset = text => /([+-]\d\d:\d\d|Z)$/.exec(text ?? '')?.[0];

function agreement(source, output, tolerance = 0.001) {
  if (!Number.isFinite(source)) return 'no_source';

  if (!Number.isFinite(output)) return 'missing';

  return Math.abs(source - output) <= tolerance ? 'match' : 'different';
}

function lapTotal(laps, tag) {
  if (!laps.length) return NaN;

  return laps.reduce((sum, lap) => {
    const field = Array.from(lap.childNodes).find(node => node.localName === tag);

    return sum + numeric(field?.textContent?.trim());
  }, 0);
}

function reading(point, type) {
  const raw = value(point, fields[type]) ?? (type === 'Cadence' ? value(point, 'RunCadence') : undefined);
  const number = numeric(raw);

  if (type === 'Latitude' && Math.abs(number) > 90) return NaN;

  if (type === 'Longitude' && Math.abs(number) > 180) return NaN;

  return number;
}

// A GPS sample needs both coordinates at the same trackpoint and in the same QS second.
function compareStreams(track, activity) {
  const streams = {};
  const times = track.map(p => Date.parse(value(p, 'Time')));
  const types = Object.keys(fields);
  const data = Object.fromEntries(types.map(type => [type, activity?.hasStreamData(type) ? activity.getStreamData(type) : []]));

  for (const type of [...types, 'GPS']) {
    const keys = type === 'GPS' ? ['Latitude', 'Longitude'] : [type];
    const tolerance = ['Latitude', 'Longitude', 'GPS'].includes(type) ? 1e-7 : 0.001;
    const slots = new Set();
    let raw = 0, matched = 0, collisions = 0, unplaced = 0, gaps = 0, last;

    for (const [i, point] of track.entries()) {
      const readings = keys.map(key => reading(point, key));

      if (!readings.every(Number.isFinite)) continue;
      raw++;

      if (Number.isFinite(times[i]) && times[i] - last > 1000) gaps++;
      last = times[i];

      if (!activity || !Number.isFinite(last)) { unplaced++; continue; }

      const second = activity.getDateIndex(new Date(last));

      if (!Number.isInteger(second) || second < 0) { unplaced++; continue; }

      if (slots.has(second)) { collisions++; continue; }

      slots.add(second);

      if (keys.every((key, j) => agreement(readings[j], data[key][second], tolerance) === 'match')) matched++;
    }

    let parsed = 0, additional = 0;
    data[keys[0]].forEach((_, i) => {
      if (!keys.every(key => Number.isFinite(data[key][i]))) return;
      parsed++;

      if (!slots.has(i)) additional++;
    });

    if (raw || parsed) streams[type] = { raw, parsed, matched, gaps, unplaced, collisions, additional };
  }

  return streams;
}

function compareCoverage({ default: standard, preserveSport }, hasGps) {
  const trackpoints = standard.legs.reduce((count, leg) => count + leg.trackpoints, 0);

  function channel(type) {
    const total = (mode, key) => mode.legs.reduce((count, leg) => count + (leg.streams[type]?.[key] ?? 0), 0);
    const samples = total(standard, 'raw');

    function original() {
      if (!trackpoints) return 'no_trackpoints';

      if (!samples && type === 'GPS') {
        if (standard.legs.some(({ streams }) => streams.Latitude?.raw || streams.Longitude?.raw)) return 'incomplete';

        if (hasGps === false) return 'not_expected';
      }

      if (!samples) return 'missing';

      return samples < trackpoints ? 'incomplete' : 'present';
    }

    function retained(mode) {
      if (mode.outcome === 'activity_count_changed') return { status: 'inconclusive' };

      if (mode.outcome !== 'parsed') return { status: 'unavailable' };
      const parsed = total(mode, 'parsed');

      if (!samples) return { status: 'no_source', parsed };
      const matched = total(mode, 'matched');

      if (total(mode, 'collisions') || total(mode, 'unplaced')) return { status: 'inconclusive', parsed, matched };

      if (!parsed) return { status: 'missing', parsed, matched };

      if (!matched) return { status: 'no_match', parsed, matched };

      return { status: matched === samples ? 'retained' : 'incomplete', parsed, matched };
    }

    return { tcx: { status: original(), samples }, default: retained(standard), preserveSport: retained(preserveSport) };
  }

  return { trackpoints, gps: channel('GPS'), heartRate: channel('Heart Rate') };
}

export function sportGroup(type) {
  if (!type) return 'other';

  if (/run|treadmill/i.test(type)) return 'run';

  if (/cycling|bike|biking|bicycl|spinning/i.test(type)) return 'ride';

  if (/swim/i.test(type)) return 'swim';

  if (/weight|strength|resistance/i.test(type)) return 'strength';

  if (/walk|hik/i.test(type)) return 'walk';

  return 'other';
}

function compareSummary(exercise, activity) {
  const { interval = {}, metricsSummary: summary = {} } = exercise;
  const start = Date.parse(interval.startTime);
  const end = Date.parse(interval.endTime);
  const active = /^(\d+(?:\.\d+)?)s$/.exec(exercise.activeDuration)?.[1];
  const stat = key => activity.getStat(key)?.getValue();
  const group = sportGroup(exercise.exerciseType);

  return {
    sportFamily: group === 'other' ? 'unknown' : group === sportGroup(activity.type) ? 'match' : 'different',
    start: agreement(start, +activity.startDate, 1000), end: agreement(end, +activity.endDate, 1000),
    elapsed: agreement(end - start, activity.endDate - activity.startDate, 1000),
    active: agreement(numeric(active), activity.getDuration()?.getValue(), 1),
    distance: agreement(numeric(summary.distanceMillimeters) / 1000, activity.getDistance()?.getValue(), 1),
    calories: agreement(numeric(summary.caloriesKcal), stat('Energy'), 1),
    avgHeartRate: agreement(numeric(summary.averageHeartRateBeatsPerMinute), stat('Average Heart Rate'), 1),
    avgSpeed: agreement(numeric(summary.averageSpeedMillimetersPerSecond) / 1000, stat('Average Speed'), 0.01),
    ascent: agreement(numeric(summary.elevationGainMillimeters) / 1000, stat('Ascent'), 1),
    avgCadence: agreement(numeric(summary.mobilityMetrics?.avgCadenceStepsPerMinute), stat('Average Cadence'), 1),
    gpsFlag: exercise.exerciseMetadata?.hasGps != null
      ? exercise.exerciseMetadata.hasGps === activity.hasPositionData() ? 'match' : 'different' : 'no_source',
    offsetProvided: interval.startUtcOffset != null,
    splitCount: Array.isArray(exercise.splitSummaries) ? exercise.splitSummaries.length : null,
  };
}

function compareLeg(xml, activity) {
  const laps = nodes(xml, 'Lap');
  const track = nodes(xml, 'Trackpoint');
  const parsedLaps = activity?.getLaps() ?? [];
  const starts = laps.map(lap => lap.getAttribute('StartTime'));
  const energy = activity?.getStat('Energy')?.getValue();

  return {
    tcxSport: sportGroup(xml.getAttribute('Sport')), qsSport: sportGroup(activity?.type),
    indoor: activity ? /indoor|treadmill/i.test(activity.type) : null,
    rawLaps: laps.length, parsedLaps: parsedLaps.length, trackpoints: track.length,
    lapStartMatches: starts.filter((time, i) => agreement(Date.parse(time), +parsedLaps[i]?.startDate, 1000) === 'match').length,
    explicitOffset: !!offset(starts[0]), creatorInTcx: !!nodes(xml, 'Creator')[0]?.getElementsByTagNameNS('*', 'Name')[0]?.textContent?.trim(),
    creatorInQs: !!activity?.creator?.name && activity.creator.name !== 'Unknown Device',
    active: agreement(lapTotal(laps, 'TotalTimeSeconds'), activity?.getDuration()?.getValue(), 1),
    distance: agreement(lapTotal(laps, 'DistanceMeters'), activity?.getDistance()?.getValue(), 1),
    calories: agreement(lapTotal(laps, 'Calories'), energy, 1),
    streams: compareStreams(track, activity),
  };
}

export async function inspectExport(bytes, exercise) {
  let sources;

  try {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error();
    const root = new XmlDOMParser().parseFromString(xml).documentElement;

    if (root.localName !== 'TrainingCenterDatabase' || root.namespaceURI !== 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2') {
      throw new Error();
    }

    sources = nodes(root, 'Activity');

    if (!sources.length) throw new Error();
  } catch {
    return { outcome: 'invalid_xml' };
  }

  const result = {};

  for (const mode of ['default', 'preserveSport']) {
    const options = createParsingOptions(mode === 'default' ? {} : { tcx: { inferIndoorWithoutPosition: false } });
    let event;

    try {
      event = await parseActivityFilePayload(bytes, 'tcx', options);
    } catch (error) {
      const { errorCode } = getActivityParserDiagnostics(error, bytes, 'tcx');
      result[mode] = { outcome: errorCode ?? 'parser_failed', legs: sources.map(xml => compareLeg(xml)) };
      continue;
    }

    const activities = event.getActivities();
    result[mode] = {
      outcome: activities.length === sources.length ? 'parsed' : 'activity_count_changed',
      legs: sources.map((xml, i) => compareLeg(xml, activities[i])),
      summary: activities.length === 1 && sources.length === 1 ? compareSummary(exercise, activities[0]) : undefined,
    };
  }

  return { ...result, coverage: compareCoverage(result, exercise.exerciseMetadata?.hasGps) };
}
