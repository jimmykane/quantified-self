import { describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import FitParser, { FitBaseType, FitEncoder } from 'fit-file-parser';
import { compareRecordingFITs, countRecordingFITRecords, withinRecordingFITBudget, isSameProviderRecording, providerRecordingService } from './provider-recording-identity';
import { syntheticProviderFit, SYNTHETIC_START } from '../../test-utils/provider-summary-recording';
import { createCOROSActivityFITFixture } from '../../test-utils/coros-activity-fit';

describe('provider recording revision authorization', () => {
  it.each(['unknown', 'constructor', 'toString', '__proto__'])('rejects unregistered service names: %s', serviceName => {
    expect(providerRecordingService({ serviceName })).toBeNull();
    expect(isSameProviderRecording({ serviceName }, { serviceName })).toBe(false);
  });
  it.each([
    { serviceName: ServiceNames.SuuntoApp, serviceUserName: 'account', serviceWorkoutID: 'workout' },
    { serviceName: ServiceNames.COROSAPI, serviceOpenId: 'account', serviceWorkoutID: 'workout' },
    { serviceName: ServiceNames.GarminAPI, serviceUserID: 'account', serviceActivityFileID: 123, serviceActivityFileType: 'FIT' },
    { serviceName: ServiceNames.WahooAPI, serviceUserID: 'account', serviceWorkoutID: 123 },
  ])('requires exact persisted account and workout identifiers for $serviceName', metadata => {
    expect(isSameProviderRecording(metadata, { ...metadata, date: 999, serviceWorkoutSummaryID: 'new-summary' })).toBe(true);
    expect(isSameProviderRecording(undefined, metadata)).toBe(false);

    for (const field of Object.keys(metadata)) {
      expect(isSameProviderRecording(metadata, { ...metadata, [field]: 'another' })).toBe(false);
      expect(isSameProviderRecording(metadata, { ...metadata, [field]: '' })).toBe(false);
    }
  });
  it('never treats different COROS multipart components as the same recording', () => {
    const first = { serviceName: ServiceNames.COROSAPI, serviceOpenId: 'account', serviceWorkoutID: 'workout',
      serviceWorkoutComponentKey: 'part-1', serviceWorkoutComponentIndex: 0 };

    expect(isSameProviderRecording(first, first)).toBe(true);
    expect(isSameProviderRecording(first, { ...first, serviceWorkoutComponentKey: 'part-2' })).toBe(false);
    expect(isSameProviderRecording(first, { ...first, serviceWorkoutComponentIndex: 1 })).toBe(false);
  });
});

describe('recording device evidence from FIT originals', () => {
  const garmin = { manufacturer: 1, product: 100, serial: 123, sampled: true, sport: 1, heartRate: 120 };
  const suunto = { manufacturer: 23, product: 66, serial: 456, sampled: true, sport: 1, heartRate: 134 };

  const compare = (a: Parameters<typeof syntheticProviderFit>[0], b: Parameters<typeof syntheticProviderFit>[0]) =>
    compareRecordingFITs(syntheticProviderFit(a), syntheticProviderFit(b), SYNTHETIC_START, SYNTHETIC_START);

  it('recognizes independent recorders in either direction with distinct observed samples', async () => {
    expect(await compare(garmin, suunto)).toBe('independent');
    expect(await compare(suunto, garmin)).toBe('independent');
  });
  it.each([3_599_994, 3_600_000])('verifies a Garmin session timestamped at its start with elapsed time %i ms', async sessionElapsedMs => {
    const recording = { ...garmin, sessionTimestampOffsetSeconds: 0, sessionElapsedMs };

    expect(await compare(recording, suunto)).toBe('independent');
    expect(await compare(suunto, recording)).toBe('independent');
  });

  it.each([null, 0, 3_598_999, 3_600_001])('rejects missing or inconsistent Garmin elapsed time %s ms', async sessionElapsedMs => {
    const recording = { ...garmin, sessionTimestampOffsetSeconds: 0, sessionElapsedMs };

    expect(await compare(recording, suunto)).toBe('ambiguous');
  });

  it('keeps the normal session end valid without elapsed time', async () => {
    expect(await compare({ ...garmin, sessionElapsedMs: null }, suunto)).toBe('independent');
  });

  it('does not replace earlier Garmin timestamps or equal-start Suunto timestamps', async () => {
    expect(await compare({ ...garmin, sessionTimestampOffsetSeconds: -1 }, suunto)).toBe('ambiguous');
    expect(await compare(garmin, { ...suunto, sessionTimestampOffsetSeconds: 0 })).toBe('ambiguous');
  });

  it('still requires distinct measured samples when using a derived Garmin session end', async () => {
    expect(await compare({ ...garmin, sessionTimestampOffsetSeconds: 0 }, { ...suunto, heartRate: 120 })).toBe('ambiguous');
  });

  it('can establish different manufacturers/products without relying on serial or device display names', async () => {
    expect(await compare({ ...garmin, serial: 0 }, { ...suunto, serial: undefined })).toBe('independent');
  });
  it('requires different valid serials to distinguish two devices of the same manufacturer', async () => {
    expect(await compare(garmin, { ...garmin, heartRate: 134, serial: 456 })).toBe('independent');
    expect(await compare(garmin, { ...garmin, heartRate: 134, serial: 0 })).toBe('inconclusive');
  });
  it('treats a different secondary sensor or unknown recording device as inconclusive', async () => {
    expect(await compare(garmin, { ...garmin, heartRate: 134, sensorManufacturer: 23 })).toBe('inconclusive');
    expect(await compare(garmin, { ...suunto, product: undefined })).toBe('inconclusive');
  });
  it('keeps contradictory creator messages and different device IDs without supporting samples ambiguous', async () => {
    expect(await compare(garmin, { ...suunto, creatorManufacturer: 1 })).toBe('ambiguous');
    expect(await compare(garmin, { ...suunto, heartRate: 120 })).toBe('ambiguous');
    expect(await compare(garmin, { ...suunto, sampled: false })).toBe('ambiguous');
    expect(await compare(garmin, garmin)).toBe('inconclusive');
  });

  it('stops at sample 100,001 and skips both semantic decodes for a compact over-limit FIT in either order', async () => {
    const oversized = syntheticProviderFit({ ...garmin, sampleCount: 100_010 });
    const small = syntheticProviderFit(suunto);
    expect(oversized.length).toBeLessThan(8 * 1024 * 1024);
    expect(countRecordingFITRecords(oversized)).toBe(100_001);
    expect(withinRecordingFITBudget(oversized)).toBe(false);
    const parse = vi.spyOn(FitParser.prototype, 'parseAsync');

    try {
      expect(await compareRecordingFITs(oversized, small, SYNTHETIC_START, SYNTHETIC_START)).toBe('inconclusive');
      expect(await compareRecordingFITs(small, oversized, SYNTHETIC_START, SYNTHETIC_START)).toBe('inconclusive');
      expect(parse).not.toHaveBeenCalled();
    } finally { parse.mockRestore(); }
  });

  it('admits exactly 100,000 samples and verifies their measured evidence', async () => {
    const boundary = syntheticProviderFit({ ...garmin, sampleCount: 100_000 });
    expect(boundary.length).toBeLessThan(8 * 1024 * 1024);
    expect(countRecordingFITRecords(boundary)).toBe(100_000);
    expect(withinRecordingFITBudget(boundary)).toBe(true);
    expect(await compareRecordingFITs(boundary, syntheticProviderFit(suunto), SYNTHETIC_START, SYNTHETIC_START)).toBe('independent');
  }, 15_000);
});

describe('recording FIT preflight framing', () => {
  it.each([12, 14] as const)('counts compressed records, developer payloads and redefined slots in a %i-byte header', headerSize => {
    const input = createCOROSActivityFITFixture({ headerSize, bigEndian: true, developer: true, compressed: true, localMessageNumber: 3 });
    expect(countRecordingFITRecords(input)).toBe(2);
    expect(withinRecordingFITBudget(input)).toBe(true);
  });

  it('rejects truncated framing and a data record without a local definition', () => {
    const input = syntheticProviderFit({ sampled: true });
    expect(countRecordingFITRecords(input.subarray(0, -1))).toBeNull();
    const missingDefinition = Buffer.from(input);
    missingDefinition[missingDefinition[0]] = 0;
    expect(countRecordingFITRecords(missingDefinition)).toBeNull();
  });

  it('also prevents oversized non-sample message lists from reaching list-mode decoding', async () => {
    const encoder = new FitEncoder();
    const eventField = { number: 0, baseType: FitBaseType.Enum, size: 1, value: 0 };

    for (let index = 0; index < 200_000; index++) {
      encoder.writeMessage(21, [eventField]);
    }

    expect(countRecordingFITRecords(Buffer.from(encoder.close()))).toBe(0);
    encoder.writeMessage(21, [eventField]);
    const input = Buffer.from(encoder.close());
    expect(input.length).toBeLessThan(8 * 1024 * 1024);
    expect(countRecordingFITRecords(input)).toBeNull();
    const parse = vi.spyOn(FitParser.prototype, 'parseAsync');

    try {
      expect(await compareRecordingFITs(input, syntheticProviderFit({ sampled: true }), SYNTHETIC_START, SYNTHETIC_START)).toBe('inconclusive');
      expect(parse).not.toHaveBeenCalled();
    } finally { parse.mockRestore(); }
  });
});
