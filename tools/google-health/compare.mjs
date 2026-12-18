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

// A raw reading is retained only when the corresponding QS second contains that value.
// Separate collisions and unpaired samples from readings introduced during processing.
function compareStreams(track, activity) {
  const streams = {};
  const times = track.map(p => Date.parse(value(p, 'Time')));

  for (const [type, tag] of Object.entries(fields)) {
    const data = activity?.hasStreamData(type) ? activity.getStreamData(type) : [];
    const slots = new Set();
    let raw = 0, matched = 0, collisions = 0, unplaced = 0, gaps = 0, last;

    for (const [i, point] of track.entries()) {
      const reading = numeric(value(point, tag) ?? (type === 'Cadence' ? value(point, 'RunCadence') : undefined));

      if (!Number.isFinite(reading)) continue;
      raw++;

      if (Number.isFinite(times[i]) && times[i] - last > 1000) gaps++;
      last = times[i];

      if (!activity || !Number.isFinite(last)) { unplaced++; continue; }

      const second = activity.getDateIndex(new Date(last));

      if (slots.has(second)) { collisions++; continue; }

      slots.add(second);

      if (agreement(reading, data[second], type === 'Latitude' || type === 'Longitude' ? 1e-7 : 0.001) === 'match') matched++;
    }

    let parsed = 0, additional = 0;
    data.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      parsed++;

      if (!slots.has(i)) additional++;
    });

    if (raw || parsed) streams[type] = { raw, parsed, matched, gaps, unplaced, collisions, additional };
  }

  return streams;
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

  return result;
}
