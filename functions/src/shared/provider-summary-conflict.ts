import { fitTimestampToUnixMilliseconds, readFitMessages, readFitUnsignedField, type FitRawMessage } from 'fit-file-parser/raw';
import { getFitSportName, getFitSubSportName } from 'fit-file-parser/profile';
import { XmlDOMParser } from './xml-parser';

export interface ProviderWorkoutConflictSource {
  bytes: Buffer;
  format: 'fit' | 'tcx' | 'gpx';
}

// Bound the extra inspection on conflicts. Larger files keep the ordinary review outcome.
const MAX_SUMMARY_BYTES = 1024 * 1024;
const FIT_SUMMARY_MESSAGES = new Set([0, 12, 18, 19, 21, 23, 34, 49]);
const TCX_NS = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';

const TCX_LAP_SUMMARY = new Set(['TotalTimeSeconds', 'DistanceMeters', 'MaximumSpeed', 'Calories',
  'AverageHeartRateBpm', 'MaximumHeartRateBpm', 'Intensity', 'Cadence', 'TriggerMethod', 'Track']);

function fitField(message: FitRawMessage, number: number, baseType: number, size: 1 | 2 | 4): number | undefined {
  return readFitUnsignedField(message.fields.find(field => field.fieldNumber === number), baseType, size, message.littleEndian);
}

function fitSummaryStart(bytes: Buffer): number | undefined {
  const { messages, issues } = readFitMessages(bytes, { maxInputBytes: MAX_SUMMARY_BYTES });

  if (issues.length || messages.some(message => !FIT_SUMMARY_MESSAGES.has(message.globalMessageNumber)
    || message.developerFields.length
    || (message.globalMessageNumber === 21 && fitField(message, 0, 0, 1) !== 0))) return;
  const fileIds = messages.filter(message => message.globalMessageNumber === 0);
  const sessions = messages.filter(message => message.globalMessageNumber === 18);
  const activities = messages.filter(message => message.globalMessageNumber === 34);

  if (fileIds.length !== 1 || fitField(fileIds[0], 0, 0, 1) !== 4
    || sessions.length !== 1 || activities.length !== 1 || fitField(activities[0], 1, 4, 2) !== 1) return;
  const [session] = sessions;
  const start = fitField(session, 2, 6, 4);
  const sport = fitField(session, 5, 0, 1);
  const elapsed = fitField(session, 7, 6, 4);
  const timer = fitField(session, 8, 6, 4);
  const subSportField = session.fields.find(field => field.fieldNumber === 6);
  const subSport = readFitUnsignedField(subSportField, 0, 1, session.littleEndian);

  // Sport 18 is multisport and 254 is the all-sports sentinel.
  if (start === undefined || session.timestamp === undefined || session.timestamp <= start
    || elapsed === undefined || timer === undefined || timer <= 0 || timer > elapsed
    || !getFitSportName(sport) || sport === 18 || sport === 254
    || (subSportField && (!getFitSubSportName(subSport) || subSport === 254))) return;

  return fitTimestampToUnixMilliseconds(start);
}

function children(element: Element): Element[] {
  return Array.from(element.childNodes).flatMap(node => node.nodeType === 1 ? [node as Element] : []);
}

function tcxTimestamp(value: string | null): number {
  if (!value) return NaN;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);

  if (!match) return NaN;
  const [, localDateTime, fraction = ''] = match;
  const calendarTime = new Date(`${localDateTime}Z`);

  // Date.parse can roll invalid calendar dates forward and truncate fractions.
  if (!Number.isFinite(+calendarTime) || calendarTime.toISOString().slice(0, 19) !== localDateTime
    || /[1-9]/.test(fraction.slice(3))) return NaN;

  return Date.parse(value);
}

function tcxNumber(value: string | null | undefined): number {
  const text = value?.trim() ?? '';

  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

function tcxSummaryStart(bytes: Buffer): number | undefined {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

  if (/<!DOCTYPE/i.test(xml)) return;
  const root = new XmlDOMParser().parseFromString(xml).documentElement;

  if (root.localName !== 'TrainingCenterDatabase' || root.namespaceURI !== TCX_NS) return;
  const [container, ...otherRootElements] = children(root);

  if (container?.localName !== 'Activities' || otherRootElements.length) return;
  const [activity, ...otherActivities] = children(container);

  if (activity?.localName !== 'Activity' || otherActivities.length
    || !['Running', 'Biking', 'Other'].includes(activity.getAttribute('Sport') ?? '')) return;
  const activityElements = children(activity);
  const [id, ...laps] = activityElements;

  if (id?.localName !== 'Id' || children(id).length || !laps.length
    || laps.some(lap => lap.localName !== 'Lap')) return;
  const start = tcxTimestamp(laps[0].getAttribute('StartTime'));

  if (!Number.isFinite(start) || tcxTimestamp(id.textContent) !== start
    || [container, activity, ...Array.from(activity.getElementsByTagName('*'))]
      .some(element => element.namespaceURI !== TCX_NS)) return;
  let previous = -Infinity;

  for (const lap of laps) {
    const lapStart = tcxTimestamp(lap.getAttribute('StartTime'));

    if (!Number.isFinite(lapStart) || lapStart <= previous) return;
    previous = lapStart;
    const summary = children(lap);

    if (new Set(summary.map(element => element.localName)).size !== summary.length) return;

    if (summary.some(element => {
      if (!TCX_LAP_SUMMARY.has(element.localName)) return true;
      const nested = children(element);

      if (element.localName === 'Track') return nested.length > 0 || !!element.textContent?.trim();

      if (element.localName.endsWith('HeartRateBpm')) {
        return nested.length !== 1 || nested[0].localName !== 'Value' || children(nested[0]).length > 0
          || !Number.isFinite(tcxNumber(nested[0].textContent));
      }

      return nested.length > 0;
    })) return;
    const duration = tcxNumber(summary.find(element => element.localName === 'TotalTimeSeconds')?.textContent);
    const distance = tcxNumber(summary.find(element => element.localName === 'DistanceMeters')?.textContent);

    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(distance)) return;
  }

  return start;
}

export function readProviderSummaryStart(source: ProviderWorkoutConflictSource): number | undefined {
  if (!Buffer.isBuffer(source.bytes) || !source.bytes.length || source.bytes.length > MAX_SUMMARY_BYTES) return;

  try {
    if (source.format === 'fit') return fitSummaryStart(source.bytes);

    if (source.format === 'tcx') return tcxSummaryStart(source.bytes);
    // GPX workout import requires timed trackpoints. A point-free GPX cannot be a valid summary workout.
  } catch {
    // Invalid or unsupported evidence keeps the existing conflict. Never log the parser exception.
  }

  return undefined;
}
