import { GeoLibAdapter, type DataPositionInterface } from '@sports-alliance/sports-lib';
import { XmlDOMParser } from './xml-parser';

const MIN_TRACK_POINTS = 120;
const MAX_TRACK_POINTS = 100_000;
const MAX_END_DRIFT_MS = 1_000;
const MAX_DISTANCE_DRIFT = 0.02;
const CLOSE_POSITION_METERS = 0.1;
const MAX_POSITION_DRIFT_METERS = 20;

type RecordingWindow = { startMs: number; endMs: number };

function onlyElement(parent: Element, tag: string): Element | undefined {
  const elements = Array.from(parent.childNodes).filter((node): node is Element =>
    node.nodeType === 1 && (node as Element).localName === tag && (node as Element).namespaceURI === parent.namespaceURI);
  return elements.length === 1 ? elements[0] : undefined;
}

function scalar(parent: Element, tag: string): number {
  const text = onlyElement(parent, tag)?.textContent?.trim();
  return text ? Number(text) : NaN;
}

function position(latitudeDegrees: unknown, longitudeDegrees: unknown): DataPositionInterface | null {
  return typeof latitudeDegrees === 'number' && Math.abs(latitudeDegrees) <= 90
    && typeof longitudeDegrees === 'number' && Math.abs(longitudeDegrees) <= 180
    ? { latitudeDegrees, longitudeDegrees } : null;
}

/** Only the evidenced Garmin Running export of one Suunto outdoor Walking session. */
export function readGarminRunningTCX(tcx: string) {
  try {
    if (/<!DOCTYPE|<!ENTITY/i.test(tcx)) return null;
    const doc = new XmlDOMParser().parseFromString(tcx);
    const root = doc.documentElement;
    const activities = root && onlyElement(root, 'Activities');
    const activity = activities && onlyElement(activities, 'Activity');
    const lap = activity && onlyElement(activity, 'Lap');
    if (root?.localName !== 'TrainingCenterDatabase' || activity?.getAttribute('Sport') !== 'Running' || !lap) return null;
    const trackPoints = Array.from(lap.getElementsByTagName('Trackpoint'));
    const startMs = Date.parse(lap.getAttribute('StartTime') ?? '');
    const timer = scalar(lap, 'TotalTimeSeconds');
    const distance = scalar(lap, 'DistanceMeters');
    if (trackPoints.length < MIN_TRACK_POINTS || trackPoints.length > MAX_TRACK_POINTS
      || !Number.isFinite(startMs) || !Number.isFinite(timer) || timer <= 0 || !Number.isFinite(distance) || distance <= 0) return null;
    return { startMs, timer, distance, trackPoints };
  } catch {
    return null;
  }
}

/** Require the complete shared timeline, varying identical heart rate and tightly aligned GPS. */
export async function isRetainedSuuntoWalkTCXCopy(retained: Buffer, incoming: NonNullable<ReturnType<typeof readGarminRunningTCX>>,
  expected: RecordingWindow): Promise<boolean> {
  let fit;
  try {
    const { default: FitParser } = await import('fit-file-parser');
    fit = await new FitParser({ force: false, strict: true, mode: 'list' }).parseAsync(Buffer.from(retained));
  } catch {
    return false;
  }
  const session = fit.sessions?.[0];
  const records = fit.records;
  if (fit.sessions?.length !== 1 || session?.sport !== 'walking' || Number(session.start_time) !== expected.startMs
    || Number(session.timestamp) !== expected.endMs || incoming.startMs !== expected.startMs
    || !records?.length || records.length !== incoming.trackPoints.length) return false;
  const { total_timer_time: timer, total_distance: distance } = session;
  if (typeof timer !== 'number' || !Number.isFinite(timer) || timer <= 0 || Math.abs(timer - incoming.timer) > 1
    || typeof distance !== 'number' || !Number.isFinite(distance) || distance <= 0
    || Math.abs(distance - incoming.distance) > Math.max(distance, incoming.distance) * MAX_DISTANCE_DRIFT) return false;

  const geo = new GeoLibAdapter();
  let previousTime = -Infinity;
  let closePositions = 0;
  const heartRates = new Set<number>();
  let firstPosition: DataPositionInterface | undefined;
  let hasChangedPosition = false;
  for (const [index, record] of records.entries()) {
    const point = incoming.trackPoints[index];
    const timestamp = Number(record.timestamp);
    const rawTime = onlyElement(point, 'Time')?.textContent;
    const fitPosition = position(record.position_lat, record.position_long);
    const tcxPosition = onlyElement(point, 'Position');
    const trackPosition = tcxPosition && position(scalar(tcxPosition, 'LatitudeDegrees'), scalar(tcxPosition, 'LongitudeDegrees'));
    const trackHeartRate = onlyElement(point, 'HeartRateBpm');
    const heartRate = record.heart_rate;
    if (!rawTime || timestamp !== Date.parse(rawTime) || timestamp <= previousTime || timestamp < expected.startMs
      || timestamp > expected.endMs || !fitPosition || !trackPosition || !trackHeartRate
      || typeof heartRate !== 'number' || !Number.isInteger(heartRate) || heartRate < 25 || heartRate > 240
      || heartRate !== scalar(trackHeartRate, 'Value')) return false;
    const drift = geo.getDistance([fitPosition, trackPosition], false, 0);
    if (drift > MAX_POSITION_DRIFT_METERS) return false;
    if (drift <= CLOSE_POSITION_METERS) closePositions++;
    previousTime = timestamp;
    heartRates.add(heartRate);
    firstPosition ??= fitPosition;
    hasChangedPosition ||= geo.getDistance([firstPosition, fitPosition], false, 0) > MAX_POSITION_DRIFT_METERS;
  }
  return Number(records[0]?.timestamp) === expected.startMs && expected.endMs - previousTime <= MAX_END_DRIFT_MS
    && closePositions * 2 >= records.length && heartRates.size > 1 && hasChangedPosition;
}
