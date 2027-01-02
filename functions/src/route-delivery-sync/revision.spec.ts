import { describe, expect, it } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  buildRouteDeliverySourceRevisionKey,
  buildRouteDeliverySourceRevisionKeyForRouteSource,
} from './revision';

describe('route-delivery-sync/revision', () => {
  it('builds stable keys from source, provider route, and modified timestamp', () => {
    expect(buildRouteDeliverySourceRevisionKey({
      sourceServiceName: ServiceNames.SuuntoApp,
      providerRouteId: 'suunto-route-1',
      providerRouteModifiedAt: new Date('2026-02-01T12:00:00.000Z'),
      fallbackUpdatedAt: new Date('2026-02-02T12:00:00.000Z'),
      fallbackRouteID: 'route-1',
    })).toBe(`${ServiceNames.SuuntoApp}:suunto-route-1:1769947200000`);
  });

  it('falls back to persisted route timestamps instead of unsaved provider-created timestamps', () => {
    expect(buildRouteDeliverySourceRevisionKey({
      sourceServiceName: ServiceNames.SuuntoApp,
      providerRouteId: 'suunto-route-1',
      fallbackUpdatedAt: { seconds: 1769947200, nanoseconds: 0 },
      fallbackRouteID: 'route-1',
    })).toBe(`${ServiceNames.SuuntoApp}:suunto-route-1:1769947200000`);
  });

  it('prefers source import timestamps over route document timestamps for source revision identity', () => {
    expect(buildRouteDeliverySourceRevisionKeyForRouteSource({
      sourceServiceName: ServiceNames.SuuntoApp,
      sourceSummary: {
        providerRouteId: 'suunto-route-1',
        importedAt: '2026-02-01T12:00:00.000Z',
      },
      routeImportedAt: '2026-02-03T12:00:00.000Z',
      fallbackRouteID: 'route-1',
    })).toBe(`${ServiceNames.SuuntoApp}:suunto-route-1:1769947200000`);
  });
});

describe('saved route delivery revisions', () => {
  it('preserves legacy queue identity and distinguishes a later edit even after a rename is reverted', async () => {
    const { buildRouteDeliverySourceRevisionKeyForRouteSource, getRouteDeliveryNameDigest } = await import('./revision');
    const source = { sourceServiceName: ServiceNames.SuuntoApp, fallbackRouteID: 'route-1' };
    const original = buildRouteDeliverySourceRevisionKeyForRouteSource(source);
    expect(buildRouteDeliverySourceRevisionKeyForRouteSource(source)).toBe(original);
    expect(getRouteDeliveryNameDigest(' A   B ')).toBe(getRouteDeliveryNameDigest('A B'));

    const first = { version: '001700000000.000000000', nameDigest: getRouteDeliveryNameDigest('A') };
    const restored = { ...first, version: '001700000001.000000000' };
    expect(buildRouteDeliverySourceRevisionKeyForRouteSource({ ...source, qsDeliveryRevision: first }))
      .not.toBe(buildRouteDeliverySourceRevisionKeyForRouteSource({ ...source, qsDeliveryRevision: restored }));
    expect(buildRouteDeliverySourceRevisionKeyForRouteSource({ ...source, qsDeliveryRevision: first })).toContain(original);
  });
});
