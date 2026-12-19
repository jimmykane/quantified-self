import { createParsingOptions } from '../../../shared/parsing-options';
import { ActivityTypes, ActivityTypesHelper, EventImporterTCX } from '@sports-alliance/sports-lib';
import { prepareGoogleHealthTcx } from '../../../shared/tcx-import';
import { XmlDOMParser } from '../shared/xml-parser';
import { GoogleHealthError } from './client';

const channels = ['Altitude', 'Heart Rate', 'Cadence', 'Power', 'Speed', 'Distance'] as const;

export class InvalidGoogleRecording extends Error {
  constructor() { super('Invalid Google Health recording.'); }
}

/** Count usable retained samples. A lap summary or elapsed time alone is not a recording. */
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

  return Object.keys(samples).length ? { bytes, event, samples, originalTcxSport } : null;
}

export async function downloadGoogleRecording(hasGps: boolean | undefined, download: (partial: boolean) => Promise<Buffer>, exerciseType?: string) {
  // For known non-GPS workouts ask Google to include samples without positions on the first request.
  if (hasGps !== false) {
    try {
      const recording = await parseGoogleRecording(await download(false), exerciseType);

      if (recording) return recording;
    } catch (error) {
      if (!(error instanceof GoogleHealthError) || error.code !== 'unavailable') throw error;
    }
  }

  return parseGoogleRecording(await download(true), exerciseType);
}
