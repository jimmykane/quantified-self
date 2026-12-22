import { z } from 'zod';
import { getBinaryResponse, ResponseBodyTooLargeError } from '../request-helper';
import { MAX_ACTIVITY_UPLOAD_BYTES } from '../shared/activity-processing-config';

export const ACTIVITY_SCOPE = 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';
export const LOCATION_SCOPE = 'https://www.googleapis.com/auth/googlehealth.location.readonly';
const civilBoundary = z.union([z.iso.date(), z.iso.datetime({ local: true, precision: 0 }).length(19)]);
const ROOT = 'https://health.googleapis.com/v4/users/me/';
const EXERCISES = 'dataTypes/exercise/dataPoints';
const MAX_JSON_BYTES = 2 * 1024 * 1024;

type Failure = 'expired' | 'forbidden' | 'unavailable' | 'rate_limit' | 'server' | 'http'
  | 'account_not_linked' | 'timeout' | 'transport' | 'too_large' | 'malformed' | 'invalid_id' | 'missing_scope';

export class GoogleHealthError extends Error {
  constructor(readonly code: Failure, readonly status?: number) {
    super(code);
  }
}

// Deliberately omit titles, notes, application IDs and hardware identifiers.
const metric = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)]).optional();
const exerciseId = z.string().regex(/^\d+$/);
const identitySchema = z.object({ healthUserId: z.string().regex(/^[a-zA-Z0-9-]{1,63}$/) });

const exerciseSchema = z.object({
  exerciseType: z.string().optional(),
  activeDuration: z.string().optional(),
  interval: z.object({
    startTime: z.string().optional(), endTime: z.string().optional(), startUtcOffset: z.string().optional(),
  }).optional(),
  metricsSummary: z.object({
    distanceMillimeters: metric, caloriesKcal: metric, averageHeartRateBeatsPerMinute: metric,
    averageSpeedMillimetersPerSecond: metric, elevationGainMillimeters: metric,
    mobilityMetrics: z.object({ avgCadenceStepsPerMinute: metric }).optional(),
  }).optional(),
  exerciseMetadata: z.object({ hasGps: z.boolean().optional() }).optional(),
  exerciseEvents: z.array(z.object({ exerciseEventType: z.string().optional() })).optional(),
  splitSummaries: z.array(z.object({})).optional(),
});

const pointSchema = z.object({
  name: z.string(),
  exercise: exerciseSchema,
  dataSource: z.object({
    platform: z.string().optional(), recordingMethod: z.string().optional(),
    device: z.object({}).optional(),
  }).optional(),
});

const cursor = z.string().max(4096);

const pageSchema = z.object({
  dataPoints: z.array(pointSchema).max(25).default([]),
  nextPageToken: cursor.default(''),
});

// Reconciliation returns the identifier under a different key and omits the recording source.
const reconciledPage = pageSchema.extend({
  dataPoints: z.array(z.object({ dataPointName: z.string(), exercise: exerciseSchema })
    .transform(({ dataPointName, exercise }) => ({ name: dataPointName, exercise }))).max(25).default([]),
});

function point({ name, exercise, dataSource }: z.infer<typeof pointSchema>, owner: string) {
  const match = /^users\/([\w-]+)\/dataTypes\/exercise\/dataPoints\/(\d+)$/.exec(name);

  if (!match || (match[1] !== 'me' && match[1] !== owner)) throw new GoogleHealthError('invalid_id');

  return { id: match[2], exercise, dataSource };
}

const statuses = new Map<number, Failure>([
  [401, 'expired'], [403, 'forbidden'], [404, 'unavailable'], [429, 'rate_limit'],
]);

const unlinkedProfile = z.object({
  statusCode: z.literal(400),
  error: z.object({
    error: z.object({
      status: z.literal('FAILED_PRECONDITION'),
      details: z.array(z.object({ reason: z.string().optional() }))
        .refine(items => items.some(item => item.reason === 'ACCOUNT_NOT_LINKED')),
    }),
  }),
});

// The shared HTTP error can contain a response body. Retain only its status.
function safeFailure(error: Error): GoogleHealthError {
  if (error instanceof ResponseBodyTooLargeError) return new GoogleHealthError('too_large');

  if (error instanceof Error && error.name === 'AbortError') return new GoogleHealthError('timeout');

  if (unlinkedProfile.safeParse(error).success) return new GoogleHealthError('account_not_linked', 400);

  const { data } = z.object({ statusCode: z.int().min(100).max(599) }).safeParse(error);

  if (!data) return new GoogleHealthError('transport');

  const status = data.statusCode;

  return new GoogleHealthError(statuses.get(status) ?? (status >= 500 ? 'server' : 'http'), status);
}

/** One grant per instance. Persistence, renewal and authorization belong to the caller. */
export class GoogleHealthClient {
  readonly #token: string;
  readonly #scopes: Set<string>;
  readonly #expiry: number;

  constructor(grant: { accessToken: string; scopes: string[]; expiresAt: number }, private readonly signal?: AbortSignal) {
    this.#token = grant.accessToken;
    this.#scopes = new Set(grant.scopes);
    this.#expiry = grant.expiresAt;
  }

  private async read(path: string, tcx = false) {
    if (!this.#token || !(this.#expiry > Date.now())) throw new GoogleHealthError('expired');

    if (!this.#scopes.has(ACTIVITY_SCOPE) || (tcx && !this.#scopes.has(LOCATION_SCOPE))) {
      throw new GoogleHealthError('missing_scope');
    }

    const response = await getBinaryResponse({
      url: ROOT + path,
      auth: { bearer: this.#token },
      signal: this.signal,
      redirect: 'error',
      timeout: tcx ? 60_000 : 15_000,
      maxResponseBytes: tcx ? MAX_ACTIVITY_UPLOAD_BYTES : MAX_JSON_BYTES,
    }).catch((error: Error) => { throw safeFailure(error); });

    if (response.statusCode !== 200 || !response.body.length) throw new GoogleHealthError('malformed');

    return response;
  }

  private async json<T>(path: string, schema: z.ZodType<T>) {
    const { body, contentType } = await this.read(path);

    if (contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new GoogleHealthError('malformed');

    try {
      return schema.parse(JSON.parse(body.toString('utf8')));
    } catch {
      throw new GoogleHealthError('malformed');
    }
  }

  async identity(): Promise<string> {
    const { healthUserId } = await this.json('identity', identitySchema);

    return healthUserId;
  }

  listExercises(owner: string, startDay: string, endDay: string, pageToken?: string) {
    return this.exercisePage(owner, startDay, endDay, false, pageToken);
  }

  reconcileExercises(owner: string, startDay: string, endDay: string, pageToken?: string) {
    return this.exercisePage(owner, startDay, endDay, true, pageToken);
  }

  private async exercisePage(owner: string, startDay: string, endDay: string, reconcile: boolean, pageToken?: string) {
    if (![startDay, endDay].every(day => civilBoundary.safeParse(day).success) || startDay >= endDay) {
      throw new RangeError('Expected an increasing civil date window');
    }

    const field = 'exercise.interval.civil_start_time';

    const query = new URLSearchParams({
      filter: field + ' >= "' + startDay + '" AND ' + field + ' < "' + endDay + '"',
      pageSize: '25',
    });

    if (pageToken) query.set('pageToken', cursor.parse(pageToken));

    const { dataPoints, nextPageToken } = reconcile
      ? await this.json(EXERCISES + ':reconcile?' + query, reconciledPage)
      : await this.json(EXERCISES + '?' + query, pageSchema);

    if (nextPageToken && nextPageToken === pageToken) throw new GoogleHealthError('malformed');

    return { points: dataPoints.map(value => point(value, owner)), nextPageToken };
  }

  async exportTcx(id: string, partialData = false): Promise<Buffer> {
    if (!exerciseId.safeParse(id).success) throw new GoogleHealthError('invalid_id');
    const path = EXERCISES + '/' + id + ':exportExerciseTcx?alt=media' + (partialData ? '&partialData=true' : '');
    const { body, contentType } = await this.read(path, true);
    const mime = contentType?.split(';')[0].trim().toLowerCase();

    if (!mime || !['application/tcx+xml', 'application/vnd.garmin.tcx+xml', 'application/xml',
      'text/xml', 'application/octet-stream'].includes(mime)) throw new GoogleHealthError('malformed');

    return body;
  }
}
