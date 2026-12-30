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

export const MAX_RECORDING_BYTES = 8 * 1024 * 1024;
export const MAX_RECORDING_SAMPLES = 100_000;

// List mode also retains non-record messages. Bound those allocations as well.
const MAX_RECORDING_DATA_MESSAGES = 2 * MAX_RECORDING_SAMPLES;

interface RecordingWireDefinition {
  globalMessageNumber: number;
  payloadBytes: number;
  compressedTimestampBytes: number;
}

/** Count record messages without decoding fields or retaining sample objects. A
 * count above the limit is returned immediately; null means framing or another
 * allocation bound failed. The strict semantic parser still validates CRC and fields. */
export function countRecordingFITRecords(input: Buffer): number | null {
  if (input.length < 14 || input.length > MAX_RECORDING_BYTES) return null;
  const headerSize = input[0];

  if ((headerSize !== 12 && headerSize !== 14) || input.readUInt32BE(8) !== 0x2e464954) return null;
  const dataEnd = headerSize + input.readUInt32LE(4);

  if (dataEnd + 2 !== input.length) return null;
  const definitions = new Map<number, RecordingWireDefinition>();
  let cursor = headerSize, records = 0, messages = 0;

  while (cursor < dataEnd) {
    const header = input[cursor++];
    const compressed = (header & 0x80) !== 0;
    const local = compressed ? (header >> 5) & 3 : header & 15;

    if (!compressed && (header & 0x10) !== 0) return null;

    if (!compressed && (header & 0x40) !== 0) {
      if (cursor + 5 > dataEnd || input[cursor] !== 0 || input[cursor + 1] > 1) return null;
      const globalMessageNumber = input[cursor + 1] === 0 ? input.readUInt16LE(cursor + 2) : input.readUInt16BE(cursor + 2);
      const fieldCount = input[cursor + 4];
      cursor += 5;

      if (cursor + fieldCount * 3 > dataEnd) return null;
      const compressedTimestampBytes = fieldCount > 0 && input[cursor] === 253 ? input[cursor + 1] : 0;
      let payloadBytes = 0;

      for (let index = 0; index < fieldCount; index++, cursor += 3) payloadBytes += input[cursor + 1];

      if ((header & 0x20) !== 0) {
        if (cursor >= dataEnd) return null;
        const developerCount = input[cursor++];

        if (cursor + developerCount * 3 > dataEnd) return null;

        for (let index = 0; index < developerCount; index++, cursor += 3) payloadBytes += input[cursor + 1];
      }

      definitions.set(local, { globalMessageNumber, payloadBytes, compressedTimestampBytes });
      continue;
    }

    const definition = definitions.get(local);

    if (!definition || (!compressed && (header & 0x20) !== 0)) return null;
    const payloadBytes = definition.payloadBytes - (compressed ? definition.compressedTimestampBytes : 0);

    if (cursor + payloadBytes > dataEnd || ++messages > MAX_RECORDING_DATA_MESSAGES) return null;

    if (definition.globalMessageNumber === 20 && ++records > MAX_RECORDING_SAMPLES) return records;
    cursor += payloadBytes;
  }

  return records;
}

export function withinRecordingFITBudget(input: Buffer): boolean {
  const records = countRecordingFITRecords(input);

  return records !== null && records <= MAX_RECORDING_SAMPLES;
}

const device = z.object({ manufacturer: z.union([z.string(), z.number()]).optional(), product: z.number().optional(),
  serial_number: z.number().optional() });

const sample = z.object({ timestamp: z.date(), position_lat: z.number().min(-90).max(90).optional(),
  position_long: z.number().min(-180).max(180).optional(), heart_rate: z.number().optional(),
  cadence: z.number().optional(), power: z.number().optional() });

const recording = z.object({ file_ids: z.array(device.extend({ type: z.union([z.string(), z.number()]).optional() })).max(1),
  device_infos: z.array(device.extend({ device_index: z.union([z.string(), z.number()]).optional() })).optional(),
  sessions: z.array(z.object({ start_time: z.date(), timestamp: z.date(), total_elapsed_time: z.number().optional() })).max(1),
  records: z.array(sample).max(MAX_RECORDING_SAMPLES) });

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

  if (file.sessions?.length !== 1 || timestamp(session?.start_time) !== start
    || !file.records?.length || file.records.length > MAX_RECORDING_SAMPLES) return null;
  let end = timestamp(session.timestamp);
  const useElapsedEnd = end === start && file.file_ids[0]?.manufacturer === 'garmin';

  if (useElapsedEnd) {
    const elapsed = session.total_elapsed_time;

    if (elapsed === undefined || !Number.isFinite(elapsed) || elapsed <= 0) return null;
    end = start + elapsed * 1000;
  }

  if (!Number.isFinite(end) || !(end > start)) return null;
  const result = new Map<number, FITSample>();
  let last = start;

  for (const sample of file.records) {
    const time = timestamp(sample.timestamp);

    if (!Number.isFinite(time) || time < start || time > end || result.has(time)) return null;
    result.set(time, sample);
    last = Math.max(last, time);
  }

  if (useElapsedEnd && end - last > 1000) return null;

  return result;
}

/** Distinct native recording devices plus different measured samples at two shared instants. */
export async function compareRecordingFITs(retained: Buffer, incoming: Buffer, retainedStart: number,
  incomingStart: number): Promise<'independent' | 'ambiguous' | 'inconclusive'> {
  // Both files must pass the wire budget before either semantic list is allocated.
  if (!withinRecordingFITBudget(retained) || !withinRecordingFITBudget(incoming)) return 'inconclusive';
  let first: FITRecording, second: FITRecording;

  try {
    const { default: FitParser } = await import('fit-file-parser');

    const decode = async (input: Buffer) => recording.safeParse(await new FitParser({ force: false, strict: true, mode: 'list' })
      .parseAsync(Buffer.from(input)));

    const a = await decode(retained);

    if (!a.success) return 'inconclusive';
    first = a.data;
    const b = await decode(incoming);

    if (!b.success) return 'inconclusive';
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
