import { createParsingOptions } from '../../../shared/parsing-options';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import { XmlDOMParser } from '../shared/xml-parser';
import { GoogleHealthError } from './client';

const channels = ['Latitude', 'Longitude', 'Altitude', 'Heart Rate', 'Cadence', 'Power', 'Speed', 'Distance'] as const;

export class InvalidGoogleRecording extends Error {
  constructor() { super('Invalid Google Health recording.'); }
}

/** Count usable retained samples. A lap summary or elapsed time alone is not a recording. */
export async function parseGoogleRecording(bytes: Buffer) {
  const event = await parseActivityFilePayload(bytes, 'tcx',
    createParsingOptions({ tcx: { inferIndoorWithoutPosition: false } }))
    .catch((error: Error) => {
      // Google can return a single stamped Activity containing only notes or creator metadata.
      // An empty document, mixed recording or failed XML parse remains a real failure.
      if ('code' in error && error.code === 'EVENT_EMPTY_ERROR') {
        const document = new XmlDOMParser().parseFromString(bytes.toString('utf8'));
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
    for (const type of channels) {
      if (!activity.hasStreamData(type)) continue;
      const count = activity.getStreamData(type).reduce<number>((n, value) => n + Number(Number.isFinite(value)), 0);

      if (count) samples[type] = (samples[type] ?? 0) + count;
    }
  }

  return Object.keys(samples).length ? { bytes, event, samples } : null;
}

export async function downloadGoogleRecording(hasGps: boolean | undefined, download: (partial: boolean) => Promise<Buffer>) {
  // For known non-GPS workouts ask Google to include samples without positions on the first request.
  if (hasGps !== false) {
    try {
      const recording = await parseGoogleRecording(await download(false));

      if (recording) return recording;
    } catch (error) {
      if (!(error instanceof GoogleHealthError) || error.code !== 'unavailable') throw error;
    }
  }

  return parseGoogleRecording(await download(true));
}
