import { ServiceNames } from '@sports-alliance/sports-lib';
import * as admin from 'firebase-admin';
import type { retainedSourceReferences } from './retained-activity-source';
import { z } from 'zod';

const identityFields = new Map<string, readonly string[]>([
  [ServiceNames.SuuntoApp, ['serviceUserName', 'serviceWorkoutID']],
  [ServiceNames.COROSAPI, ['serviceOpenId', 'serviceWorkoutID']],
  [ServiceNames.GarminAPI, ['serviceUserID', 'serviceActivityFileID', 'serviceActivityFileType']],
  [ServiceNames.GoogleHealthAPI, ['serviceUserID', 'serviceWorkoutID']],
  [ServiceNames.WahooAPI, ['serviceUserID', 'serviceWorkoutID']],
]);

const part = (value: unknown): string | null => (typeof value === 'string' || typeof value === 'number')
  && `${value}`.trim() ? `${value}`.trim() : null;

/** Only persisted owner/account/provider identities authorize a recording revision. */
export function isSameProviderRecording(saved: Record<string, unknown> | undefined, incoming: Record<string, unknown>): boolean {
  const service = part(incoming.serviceName);
  const fields = service ? identityFields.get(service) : undefined;

  if (!saved || !fields || part(saved.serviceName) !== service) return false;
  if (!fields.every(field => part(saved[field]) !== null && part(saved[field]) === part(incoming[field]))) return false;
  if (service === ServiceNames.COROSAPI) {
    // Multipart workout exports must never borrow another component's activity IDs.
    for (const field of ['serviceWorkoutComponentKey', 'serviceWorkoutComponentIndex']) {
      if ((part(saved[field]) !== null || part(incoming[field]) !== null) && part(saved[field]) !== part(incoming[field])) return false;
    }
  }
  return true;
}

export function providerRecordingService(metadata: Record<string, unknown>): string | null {
  const service = part(metadata.serviceName);

  return service && identityFields.has(service) ? service : null;
}

const MAX_RECORDING_BYTES = 8 * 1024 * 1024;

const device = z.object({ manufacturer: z.union([z.string(), z.number()]).optional(), product: z.number().optional(),
  serial_number: z.number().optional() });

const sample = z.object({ timestamp: z.date(), position_lat: z.number().min(-90).max(90).optional(),
  position_long: z.number().min(-180).max(180).optional(), heart_rate: z.number().optional(),
  cadence: z.number().optional(), power: z.number().optional() });

const recording = z.object({ file_ids: z.array(device.extend({ type: z.union([z.string(), z.number()]).optional() })).max(1),
  device_infos: z.array(device.extend({ device_index: z.union([z.string(), z.number()]).optional() })).optional(),
  sessions: z.array(z.object({ start_time: z.date(), timestamp: z.date() })).max(1), records: z.array(sample).max(100_000) });

type FITRecording = z.infer<typeof recording>;

type FITSample = z.infer<typeof sample>;

/** Read only a single immutable original within the selected owner's event. */
export async function readPinnedRecordingFIT(prefix: string, original: ReturnType<typeof retainedSourceReferences>[number],
  incoming: Buffer): Promise<Buffer | null> {
  const generation = z.string().regex(/^\d+$/).safeParse(original.generation);

  if (!Buffer.isBuffer(incoming) || !incoming.length || incoming.length > MAX_RECORDING_BYTES
    || !original.path.startsWith(prefix) || !/\.fit$/i.test(original.path)
    || !generation.success) return null;
  const bucket = admin.storage().bucket();

  if (original.bucket && original.bucket !== bucket.name) return null;
  const chunks: Buffer[] = [];
  let size = 0;

  try {
    for await (const chunk of bucket.file(original.path, { generation: generation.data })
      .createReadStream({ start: 0, end: MAX_RECORDING_BYTES })) {
      size += chunk.length;

      if (size > MAX_RECORDING_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (z.object({ code: z.literal(404) }).safeParse(error).success) return null;
    throw new Error('Could not read the retained FIT for recording verification.');
  }

  return Buffer.concat(chunks);
}

const validProduct = (value: number | undefined): value is number => value !== undefined
  && Number.isInteger(value) && value > 0 && value < 65535;

const validSerial = (value: number | undefined): value is number => value !== undefined
  && Number.isInteger(value) && value > 0 && value < 4294967295;

const timestamp = (value: Date | undefined): number => value ? +value : NaN;

function creatorIdentity(file: FITRecording) {
  const identity = file.file_ids?.[0];

  if (file.file_ids?.length !== 1 || identity?.type !== 'activity'
    || (identity.manufacturer !== 'garmin' && identity.manufacturer !== 'suunto')
    || !validProduct(identity.product)) return undefined;

  // Only the file owner and explicit creator-index messages identify the recorder.
  // Secondary sensors, product names and application/transport identifiers cannot do so.
  const creators = (file.device_infos ?? []).filter(device => device.device_index === 0 || device.device_index === 'creator');
  let serial = validSerial(identity.serial_number) ? identity.serial_number : undefined;

  for (const creator of creators) {
    if (creator.manufacturer !== undefined && creator.manufacturer !== identity.manufacturer
      || validProduct(creator.product) && creator.product !== identity.product
      || serial !== undefined && validSerial(creator.serial_number) && serial !== creator.serial_number) return null;

    if (validSerial(creator.serial_number)) serial = creator.serial_number;
  }

  return { manufacturer: identity.manufacturer, product: identity.product, serial };
}

function samplesByTime(file: FITRecording, start: number): Map<number, FITSample> | null {
  const session = file.sessions?.[0];
  const end = timestamp(session?.timestamp);

  if (file.sessions?.length !== 1 || timestamp(session?.start_time) !== start || !(end > start)
    || !file.records?.length || file.records.length > 100_000) return null;
  const result = new Map<number, FITSample>();

  for (const sample of file.records) {
    const time = timestamp(sample.timestamp);

    if (!Number.isFinite(time) || time < start || time > end || result.has(time)) return null;
    result.set(time, sample);
  }

  return result;
}

/** Distinct native recording devices plus different measured samples at two shared instants. */
export async function compareRecordingFITs(retained: Buffer, incoming: Buffer, retainedStart: number,
  incomingStart: number): Promise<'independent' | 'ambiguous' | 'inconclusive'> {
  if (!retained.length || !incoming.length || retained.length > MAX_RECORDING_BYTES || incoming.length > MAX_RECORDING_BYTES) return 'inconclusive';
  let first: FITRecording, second: FITRecording;

  try {
    const { default: FitParser } = await import('fit-file-parser');
    const parser = () => new FitParser({ force: false, strict: true, mode: 'list' });
    const [left, right] = await Promise.all([parser().parseAsync(Buffer.from(retained)), parser().parseAsync(Buffer.from(incoming))]);
    const a = recording.safeParse(left), b = recording.safeParse(right);

    if (!a.success || !b.success) return 'inconclusive';
    first = a.data;
    second = b.data;
  } catch { return 'inconclusive'; }

  const a = creatorIdentity(first), b = creatorIdentity(second);

  if (a === null || b === null) return 'ambiguous';

  if (!a || !b) return 'inconclusive';

  const distinct = a.manufacturer !== b.manufacturer
    || a.serial !== undefined && b.serial !== undefined && a.serial !== b.serial;

  if (!distinct) return 'inconclusive';
  const original = samplesByTime(first, retainedStart), next = samplesByTime(second, incomingStart);

  if (!original || !next) return 'ambiguous';
  let differing = 0;

  for (const [time, sample] of original) {
    const copy = next.get(time);

    if (!copy) continue;

    const differences = (field: keyof Omit<FITSample, 'timestamp'>, minimum: number) => {
      const x = sample[field], y = copy[field];

      return x !== undefined && y !== undefined && Math.abs(x - y) >= minimum;
    };

    if (differences('position_lat', 0.00001) || differences('position_long', 0.00001)
      || differences('heart_rate', 2) || differences('cadence', 2) || differences('power', 5)) differing++;

    if (differing >= 2) return 'independent';
  }

  return 'ambiguous';
}
