import { createParsingOptions } from '../../../shared/parsing-options';
import { ActivityTypes, ActivityTypesHelper, DataDistance, DataEnergy, DataHeartRateAvg, DataHeartRateMax,
  EventImporterTCX, type ActivityInterface, type EventInterface } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { prepareGoogleHealthTcx } from '../../../shared/tcx-import';
import { XmlDOMParser } from '../shared/xml-parser';
import { GoogleHealthError } from './client';

const channels = ['Altitude', 'Heart Rate', 'Cadence', 'Power', 'Speed', 'Distance'] as const;
const sourceTime = z.iso.datetime({ offset: true });
const summaryScalars = [DataDistance.type, DataEnergy.type, DataHeartRateAvg.type, DataHeartRateMax.type];
const summaryScalar = z.number().nonnegative();

export class InvalidGoogleRecording extends Error {
  constructor() { super('Invalid Google Health recording.'); }
}

function hasTimedLapSummary(lap: Element): boolean {
  let source = lap;

  // Sports Lib removes unowned laps before reading any descendant timing or summary fields.
  if (lap.getElementsByTagNameNS('*', 'Lap').length) {
    // SAFETY: cloning the existing Element preserves its node type.
    source = lap.cloneNode(true) as Element;

    for (const nested of Array.from(source.getElementsByTagNameNS('*', 'Lap'))) nested.parentNode?.removeChild(nested);
  }

  const timer = Number(source.getElementsByTagName('TotalTimeSeconds').item(0)?.textContent ?? 0);

  if (!Number.isFinite(timer) || timer < 0) throw new InvalidGoogleRecording();

  // Match the timestamps Sports Lib uses to determine each lap's explicit start and track bounds.
  const sourceTimes = [source.getAttribute('StartTime'), ...Array.from(source.getElementsByTagName('Track')).flatMap(track =>
    Array.from(track.getElementsByTagName('Trackpoint'), point => point.getElementsByTagName('Time').item(0)?.textContent))];

  let hasTime = false;

  for (const time of sourceTimes) {
    if (!time) continue;

    // Report supplied malformed timestamps consistently even if the native parser happened to accept them.
    if (!sourceTime.safeParse(time).success || !Number.isFinite(Date.parse(time))) throw new InvalidGoogleRecording();
    hasTime = true;
  }

  return hasTime;
}

function assertValidSummaryScalars(activity: ActivityInterface): void {
  // Inspect retained lap stats as well as the activity totals. Aggregation can omit an invalid lap scalar.
  for (const segment of [activity, ...activity.getLaps()]) {
    for (const type of summaryScalars) {
      const stat = segment.getStat(type);

      if (!stat) continue;

      if (!summaryScalar.safeParse(stat.getValue()).success) throw new InvalidGoogleRecording();
    }
  }
}

function hasTimedSummary(document: Document, event: EventInterface): boolean {
  // Match Sports Lib's direct, same-namespace source laps. Every lap needs a source timestamp;
  // otherwise its bounds may be inferred from the epoch or a timezone-dependent date.
  const root = document.getElementsByTagName('TrainingCenterDatabase').item(0);

  const laps = Array.from(root?.getElementsByTagName('Activity') ?? []).flatMap(activity =>
    Array.from(activity.getElementsByTagNameNS('*', 'Lap')).filter(lap =>
      lap.parentNode === activity && (activity.namespaceURI || '') === (lap.namespaceURI || '')));

  let allTimed = laps.length > 0;

  for (const lap of laps) {
    if (!hasTimedLapSummary(lap)) allTimed = false;
  }

  if (!allTimed) return false;

  const activities = event.getActivities();

  return activities.length > 0 && activities.every(activity => {
    assertValidSummaryScalars(activity);
    const start = +activity.startDate;
    const end = +activity.endDate;
    const duration = activity.getDuration()?.getValue() ?? NaN;

    return Number.isFinite(start) && Number.isFinite(end) && end > start
      && Number.isFinite(duration) && duration > 0;
  });
}

/** Count usable retained samples and accept valid timed summaries with an empty sample map. */
export async function parseGoogleRecording(bytes: Buffer, exerciseType?: string) {
  let document: Document;
  let originalTcxSport: ActivityTypes | undefined;

  try {
    document = new XmlDOMParser().parseFromString(bytes.toString('utf8'));
    const activities = document.getElementsByTagNameNS('*', 'Activity');

    if (activities.length === 1) {
      // Use the TCX importer's sport lookup before Google refines the DOM for metrics.
      originalTcxSport = ActivityTypesHelper.resolveActivityType(activities.item(0)?.getAttribute('Sport')) ?? ActivityTypes.unknown;
    }

    prepareGoogleHealthTcx(document, exerciseType);
  } catch {
    throw new InvalidGoogleRecording();
  }

  const event = await EventImporterTCX.getFromXML(document, createParsingOptions({ tcx: { inferIndoorWithoutPosition: false } }))
    .catch((error: Error) => {
      // Google can return a single stamped Activity containing only notes or creator metadata.
      // An empty document, mixed recording or failed XML parse remains a real failure.
      if ('code' in error && error.code === 'EVENT_EMPTY_ERROR') {
        const activities = document.getElementsByTagNameNS('*', 'Activity');
        const id = activities.item(0)?.getElementsByTagNameNS('*', 'Id').item(0)?.textContent;

        if (document.documentElement.localName === 'TrainingCenterDatabase' && activities.length === 1
          && id && Number.isFinite(Date.parse(id)) && !document.getElementsByTagNameNS('*', 'Lap').length
          && !document.getElementsByTagNameNS('*', 'Trackpoint').length) return null;
      }

      throw new InvalidGoogleRecording();
    });

  if (!event) return null;

  const samples: Record<string, number> = {};

  for (const activity of event.getActivities()) {
    if (activity.hasPositionData()) {
      // Both streams use the same timeline within a single activity. Preserve the
      // existing channel keys for the reimport check, counting only complete pairs.
      const longitude = activity.getStreamData('Longitude');

      const pairs = activity.getStreamData('Latitude').reduce<number>((count, lat, index) =>
        count + Number(Number.isFinite(lat) && Number.isFinite(longitude[index])), 0);

      if (pairs) {
        samples.Latitude = (samples.Latitude ?? 0) + pairs;
        samples.Longitude = samples.Latitude;
      }
    }

    for (const type of channels) {
      if (!activity.hasStreamData(type)) continue;
      const count = activity.getStreamData(type).reduce<number>((n, value) => n + Number(Number.isFinite(value)), 0);

      if (count) samples[type] = (samples[type] ?? 0) + count;
    }
  }

  if (!Object.keys(samples).length && !hasTimedSummary(document, event)) return null;

  return { bytes, event, samples, originalTcxSport };
}

export async function downloadGoogleRecording(hasGps: boolean | undefined, download: (partial: boolean) => Promise<Buffer>, exerciseType?: string) {
  let standard: Awaited<ReturnType<typeof parseGoogleRecording>> = null;
  // For known non-GPS workouts ask Google to include samples without positions on the first request.
  if (hasGps !== false) {
    try {
      standard = await parseGoogleRecording(await download(false), exerciseType);

      if (standard && Object.keys(standard.samples).length) return standard;
    } catch (error) {
      if (!(error instanceof GoogleHealthError) || error.code !== 'unavailable') throw error;
    }
  }

  try {
    const partial = await parseGoogleRecording(await download(true), exerciseType);

    if (partial && Object.keys(partial.samples).length) return partial;

    return standard ?? partial;
  } catch (error) {
    if (standard && error instanceof GoogleHealthError && error.code === 'unavailable') return standard;
    throw error;
  }
}
