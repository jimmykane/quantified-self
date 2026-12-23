import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { googleHealthLiveEnabled } from './constants';
import { verifyGoogleSignature } from './webhook-signature';

const civil = z.iso.datetime({ local: true, precision: 0 }).refine(value => value.length === 19);

export const changeWindow = z.object({ start: civil, end: civil }).refine(({ start, end }) =>
  start < end && Date.parse(end + 'Z') - Date.parse(start + 'Z') <= 30 * 86400000);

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

function normalizeWindow(startTime: string, endTime: string): ChangedWindow | undefined {
  const [start, startFraction = ''] = startTime.split('.');
  const [end, endFraction = ''] = endTime.split('.');

  // Compare before rounding so a reversed or empty subsecond interval cannot become valid.
  if (start > end || (start === end && startFraction.padEnd(9, '0') >= endFraction.padEnd(9, '0'))) return undefined;

  // Google's live notifications can contain fractional seconds. The existing query and ingress
  // contracts use [start, end) at whole-second precision, so enclose the original interval.
  const upperBoundary = /[1-9]/.test(endFraction)
    ? new Date(Date.parse(end + 'Z') + 1000).toISOString().slice(0, 19)
    : end;

  const window = changeWindow.safeParse({ start, end: upperBoundary });

  return window.success ? window.data : undefined;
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
        const window = normalizeWindow(startTime, endTime);

        if (window) changes.windows.push(window);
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
