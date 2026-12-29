import { describe, expect, it } from 'vitest';
import {
  sanitizeActivityFirestoreWritePayload,
  sanitizeEventFirestoreWritePayload,
  stripStreamsRecursivelyInPlace,
} from '../../../shared/firestore-write-sanitizer';

function hasStreamsKey(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }

  if (Array.isArray(value)) {
    return value.some(hasStreamsKey);
  }

  if (typeof value !== 'object') {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (Object.prototype.hasOwnProperty.call(record, 'streams')) {
    return true;
  }

  return Object.values(record).some(hasStreamsKey);
}

describe('firestore-write-sanitizer', () => {
  it('retains additive timing validity and null timing through import/reparse write sanitization', () => {
    const timingValidity = { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 };

    const source = { laps: [{ timingValidity, stats: { Distance: 25 } }],
      swimLengths: [{ timingValidity, elapsedTime: 30, timerTime: null, distance: 25, type: 'idle' }], streams: [] };

    const saved = sanitizeActivityFirestoreWritePayload(source);
    expect(saved).toEqual({ laps: source.laps, swimLengths: source.swimLengths });
    expect(sanitizeActivityFirestoreWritePayload(saved)).toEqual(saved);
  });
  it('stripStreamsRecursivelyInPlace removes streams keys from nested payloads', () => {
    const payload: Record<string, unknown> = {
      streams: [{ type: 'Power', values: [100, 200] }],
      laps: [{ streams: [{ type: 'Pace', values: [1, 2] }] }],
      nested: {
        values: [
          { streams: [{ type: 'HeartRate', values: [150] }] },
          { data: { streams: [] } },
        ],
      },
    };

    stripStreamsRecursivelyInPlace(payload);

    expect(hasStreamsKey(payload)).toBe(false);
  });

  it('sanitizeActivityFirestoreWritePayload strips streams recursively', () => {
    const sourcePayload = {
      name: 'Activity',
      streams: [{ type: 'Power' }],
      nested: {
        streams: [{ type: 'Pace' }],
      },
    };

    const payload = sanitizeActivityFirestoreWritePayload(sourcePayload);

    expect(payload.name).toBe('Activity');
    expect(hasStreamsKey(payload)).toBe(false);
    expect(hasStreamsKey(sourcePayload)).toBe(true);
  });

  it('sanitizeActivityFirestoreWritePayload preserves swim lengths while stripping nested streams', () => {
    const payload = sanitizeActivityFirestoreWritePayload({
      name: 'Swim',
      swimLengths: [
        {
          index: 1,
          lapIndex: 1,
          type: 'active',
          distance: 25,
          streams: [{ type: 'Speed', values: [1.2] }],
        },
      ],
    });

    expect(payload.swimLengths).toEqual([
      {
        index: 1,
        lapIndex: 1,
        type: 'active',
        distance: 25,
      },
    ]);
    expect(hasStreamsKey(payload)).toBe(false);
  });

  it('sanitizeActivityFirestoreWritePayload does not mutate nested source references', () => {
    const sourcePayload = {
      segments: [
        { streams: [{ type: 'Power' }], label: 'A' },
        { nested: { streams: [{ type: 'Pace' }] } },
      ],
    };

    const payload = sanitizeActivityFirestoreWritePayload(sourcePayload);

    expect(hasStreamsKey(payload)).toBe(false);
    expect(hasStreamsKey(sourcePayload)).toBe(true);
  });

  it('sanitizeEventFirestoreWritePayload strips streams and removes top-level activities', () => {
    const payload = sanitizeEventFirestoreWritePayload({
      name: 'Event',
      activities: [{ id: 'a1' }],
      details: {
        streams: [{ type: 'Power' }],
      },
      nested: {
        activities: [{ id: 'still-allowed-nested' }],
      },
    } as any);

    expect(payload.name).toBe('Event');
    expect((payload as any).activities).toBeUndefined();
    expect(((payload as any).nested as Record<string, unknown>).activities).toEqual([{ id: 'still-allowed-nested' }]);
    expect(hasStreamsKey(payload)).toBe(false);
  });

  it('sanitizeEventFirestoreWritePayload does not mutate source payload', () => {
    const sourcePayload = {
      name: 'Event',
      activities: [{ id: 'a1' }],
      details: {
        streams: [{ type: 'Power' }],
      },
      nested: {
        activities: [{ id: 'still-allowed-nested' }],
        streams: [{ type: 'HeartRate' }],
      },
    };

    const payload = sanitizeEventFirestoreWritePayload(sourcePayload as any);

    expect((payload as any).activities).toBeUndefined();
    expect(hasStreamsKey(payload)).toBe(false);
    expect(sourcePayload.activities).toEqual([{ id: 'a1' }]);
    expect(hasStreamsKey(sourcePayload)).toBe(true);
  });
});
