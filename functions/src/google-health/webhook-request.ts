import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { googleHealthLiveEnabled } from './constants';
import { verifyGoogleSignature } from './webhook-signature';

const civil = z.iso.datetime({ local: true, precision: 0 }).refine(value => value.length === 19);
const maxWindowDurationMs = 30 * 86400000;

export const changeWindow = z.object({ start: civil, end: civil }).refine(({ start, end }) =>
  start < end && Date.parse(end + 'Z') - Date.parse(start + 'Z') <= maxWindowDurationMs);

const notificationTime = z.iso.datetime({ local: true }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/);
const interval = z.object({ civilIso8601TimeInterval: z.object({ startTime: notificationTime, endTime: notificationTime }) });

const notification = z.object({
  version: z.literal('1'), clientProvidedSubscriptionName: z.string(),
  healthUserId: z.string().regex(/^[\w-]{1,63}$/), dataType: z.literal('exercise'),
});

// A delete only needs its record ID. Upserts use time windows, never an unverified ID.
const change = z.object({ data: z.discriminatedUnion('operation', [
  notification.extend({ operation: z.literal('DELETE'), recordId: z.string().regex(/^\d{1,32}$/) }),
  notification.extend({ operation: z.literal('UPSERT'), intervals: z.array(z.unknown()) }),
]) });

export type ChangedWindow = z.infer<typeof changeWindow>;

export interface Changes { windows: ChangedWindow[]; removed: string[] }

function normalizeWindows(startTime: string, endTime: string): ChangedWindow[] {
  const [start, startFraction = ''] = startTime.split('.');
  const [end, endFraction = ''] = endTime.split('.');
  const startMs = Date.parse(start + 'Z');
  const endMs = Date.parse(end + 'Z');
  const durationMs = endMs - startMs;
  const startNanos = Number(startFraction.padEnd(9, '0'));
  const endNanos = Number(endFraction.padEnd(9, '0'));

  // Validate the original duration at nanosecond precision before enclosing it in whole seconds.
  if (durationMs < 0 || (durationMs === 0 && endNanos <= startNanos) ||
    durationMs > maxWindowDurationMs || (durationMs === maxWindowDurationMs && endNanos > startNanos)) return [];

  // Google's live notifications can contain fractional seconds. The existing query and ingress
  // contracts use [start, end) at whole-second precision, so enclose the original interval.
  const upperMs = endMs + (endNanos > 0 ? 1000 : 0);
  const upperBoundary = new Date(upperMs).toISOString().slice(0, 19);
  let windows = [{ start, end: upperBoundary }];

  // Rounding can add one second beyond the cap. Split at the existing maximum query duration.
  if (upperMs - startMs > maxWindowDurationMs) {
    const boundary = new Date(startMs + maxWindowDurationMs).toISOString().slice(0, 19);
    windows = [{ start, end: boundary }, { start: boundary, end: upperBoundary }];
  }

  return windows.every(window => changeWindow.safeParse(window).success) ? windows : [];
}

function coalesce(windows: ChangedWindow[]) {
  const merged: ChangedWindow[] = [];

  for (const next of windows.sort((a, b) => a.start.localeCompare(b.start))) {
    const last = merged[merged.length - 1];

    if (last && last.end >= next.start) {
      if (last.end >= next.end) continue;

      if (changeWindow.safeParse({ start: last.start, end: next.end }).success) {
        last.end = next.end;
        continue;
      }
    }

    merged.push(next);
  }

  return merged;
}

function changesByAccount(batch: unknown[], subscription: string) {
  const owners = new Map<string, Changes>();

  for (const entry of batch) {
    const parsed = change.safeParse(entry);

    if (!parsed.success) continue;
    const data = parsed.data.data;

    if (data.clientProvidedSubscriptionName !== subscription) continue;
    const { healthUserId } = data;
    const changes = owners.get(healthUserId) ?? { windows: [], removed: [] };

    if (data.operation === 'DELETE') {
      if (!changes.removed.includes(data.recordId)) changes.removed.push(data.recordId);
    } else {
      for (const candidate of data.intervals) {
        const value = interval.safeParse(candidate);

        if (!value.success) continue;
        const { startTime, endTime } = value.data.civilIso8601TimeInterval;
        changes.windows.push(...normalizeWindows(startTime, endTime));
      }
    }

    if (changes.windows.length || changes.removed.length) owners.set(healthUserId, changes);
  }

  return [...owners];
}

interface Delivery { method: string; rawBody: Buffer; authorization: string; signature: string }

export async function receiveGoogleWebhook(
  request: Delivery, config: () => { authorization: string; subscription: string },
  admit: (owner: string, changes: Changes) => Promise<void>,
) {
  if (!googleHealthLiveEnabled()) return 404;

  if (request.method !== 'POST') return 405;
  const { authorization, subscription } = config();
  const actual = Buffer.from(request.authorization);

  if (!authorization || !/^auto-\d+-[\w-]+-WEBHOOK_DATA_TYPE_EXERCISE$/.test(subscription)) return 503;

  if (actual.length !== Buffer.byteLength(authorization) || !timingSafeEqual(actual, Buffer.from(authorization))) return 401;

  if (!Buffer.isBuffer(request.rawBody) || request.rawBody.length > 1024 * 1024) return 413;
  let body: unknown;

  try { body = JSON.parse(request.rawBody.toString()); }
  catch { return 400; }

  if (z.strictObject({ type: z.literal('verification') }).safeParse(body).success) return 200;

  try {
    if (!await verifyGoogleSignature(request.rawBody, request.signature)) return 401;

    if (!Array.isArray(body) || !body.length || body.length > 99) return 400;
    const owners = changesByAccount(body, subscription);

    for (let i = 0; i < owners.length; i += 8) {
      const results = await Promise.allSettled(owners.slice(i, i + 8).map(([owner, changes]) =>
        admit(owner, { ...changes, windows: coalesce(changes.windows) })));

      if (results.some(result => result.status === 'rejected')) return 503;
    }

    return 204;
  } catch {
    return 503;
  }
}
