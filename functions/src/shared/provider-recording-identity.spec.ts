import { describe, expect, it } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { compareRecordingFITs, isSameProviderRecording, providerRecordingService } from './provider-recording-identity';
import { syntheticProviderFit, SYNTHETIC_START } from '../../test-utils/provider-summary-recording';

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
});
