import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { ServiceNames } from '@sports-alliance/sports-lib';
import { connectionHistoryRange, historyCapabilities, historyRangeOptions, parseImportHistoryRange, parseImportRecentHistory, parseImportRouteHistory } from '../../../shared/connection-history';
import { isConnectionHistoryAdmissionEnabled } from './admission';
import { CONNECTION_HISTORY_CAPABILITIES } from '../../../shared/connection-history';
import { createHistoryRun, historyOperationKey, historyProjection, isConnectionHistoryRunId } from './model';

describe('connection history contract', () => {
  it('does not accept the manual custom-range marker as OAuth consent', () => {
    for (const service of Object.values(ServiceNames)) {
      expect(() => parseImportHistoryRange('custom', service)).toThrow();
      expect(historyRangeOptions(service).some(option => String(option.value) === 'custom')).toBe(false);
    }
  });
  it('keeps committed operation identities stable and scoped to the exact cursor', () => {
    const run = createHistoryRun('owner', ServiceNames.WahooAPI, { requested: true, rangePreset: '30_days',
      runId: '11111111-1111-4111-8111-111111111111', tokenPath: 'private/token', rootPath: 'private/root',
      providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', Date.now());

    const step = run.steps[0];
    const key = historyOperationKey(step);
    expect(key).toBe(JSON.stringify([step.id, step.capability.version, step.nextStartMs, 30, step.page]));
    expect(historyOperationKey({ ...step, windowDays: 30 })).toBe(key);

    for (const changed of [{ page: step.page + 1 }, { nextStartMs: step.nextStartMs + 1 }, { windowDays: 15 },
      { id: 'another' }, { routeAfterId: 'private-route' }, { capability: { ...step.capability, version: 2 } }]) {
      expect(historyOperationKey({ ...step, ...changed })).not.toBe(key);
    }
  });
  it('snapshots batching only for new Suunto Sleep/Health steps without changing legacy receipt identity or projections', () => {
    const context = { requested: true, rangePreset: 'maximum' as const, runId: '11111111-1111-4111-8111-111111111111',
      tokenPath: 'private/token', rootPath: 'private/root', providerUserId: 'account', credentialGeneration: 'credential' };

    for (const service of Object.values(ServiceNames)) {
      const run = createHistoryRun('owner', service, context, 'connection', Date.now());

      for (const step of run.steps) {
        const batched = service === ServiceNames.SuuntoApp && ['sleep', 'health'].includes(step.id);
        expect(step.suuntoWindowBatchVersion).toBe(batched ? 1 : undefined);

        if (batched) {
          expect(step.windowDays).toBe(step.id === 'health' ? 104 : 112);
          const legacy = { ...step }; delete legacy.suuntoWindowBatchVersion; delete legacy.windowDays;
          expect(historyOperationKey(legacy)).toBe(JSON.stringify([step.id, step.capability.version, step.nextStartMs, 30, step.page]));
          expect(historyOperationKey(step)).not.toBe(historyOperationKey({ ...step, suuntoWindowBatchVersion: undefined }));
        }
      }

      expect(historyProjection(run).steps.every(step => !('suuntoWindowBatchVersion' in step) && !('windowDays' in step))).toBe(true);
    }
  });
  it('accepts only server-generated v4 run identities', () => {
    expect(isConnectionHistoryRunId('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isConnectionHistoryRunId('flow')).toBe(false);
  });
  it.each(['sleep', 'health'] as const)('keys implicit %s batching by its actual default range, not a 30-day range', resource => {
    const run = createHistoryRun('owner', ServiceNames.SuuntoApp, { requested: true, rangePreset: 'maximum',
      runId: '11111111-1111-4111-8111-111111111111', tokenPath: 'private/token', rootPath: 'private/root',
      providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', Date.now());

    const explicit = run.steps.find(step => step.id === resource)!;
    const implicit = { ...explicit }; delete implicit.windowDays;
    expect(historyOperationKey(implicit)).toBe(historyOperationKey(explicit));
    expect(historyOperationKey(implicit)).not.toBe(historyOperationKey({ ...explicit, windowDays: 30 }));
    expect(historyOperationKey(implicit)).not.toBe(historyOperationKey({ ...explicit, windowDays: 0 }));
  });
  it('has a server admission switch and retains manual entrypoints', () => {
    const previous = process.env.CONNECTION_HISTORY_IMPORT_ENABLED;

    try { process.env.CONNECTION_HISTORY_IMPORT_ENABLED = 'false'; expect(isConnectionHistoryAdmissionEnabled()).toBe(false);
      delete process.env.CONNECTION_HISTORY_IMPORT_ENABLED; expect(isConnectionHistoryAdmissionEnabled()).toBe(true);
    } finally { if (previous === undefined) delete process.env.CONNECTION_HISTORY_IMPORT_ENABLED; else process.env.CONNECTION_HISTORY_IMPORT_ENABLED = previous; }
  });
  it('includes newly registered capabilities only in future runs, with no OAuth or UI orchestration change', () => {
    const context = { requested: true, rangePreset: '30_days' as const, runId: '11111111-1111-4111-8111-111111111111', tokenPath: 'private/token', rootPath: 'private/root', providerUserId: 'account', credentialGeneration: 'credential' };
    const existing = createHistoryRun('owner', ServiceNames.WahooAPI, context, 'connection', Date.now());
    const capabilities = CONNECTION_HISTORY_CAPABILITIES[ServiceNames.WahooAPI] as unknown as Array<any>;

    try { capabilities.push({ id: 'fixture', version: 1, resources: ['health'], cooldownGroup: 'sleep', completion: 'queued' });
      const future = createHistoryRun('owner', ServiceNames.WahooAPI, context, 'connection2', Date.now());
      expect(future.steps.some(step => step.id === 'fixture')).toBe(true); expect(existing.steps.some(step => step.id === 'fixture')).toBe(false);
    } finally { capabilities.pop(); }
  });
  it.each(['2026-01-01T12:00:00Z', '2024-03-01T12:00:00Z', '2026-03-30T00:00:00Z', '2026-09-14T00:00:00Z'])('requests exactly 30 UTC dates at %s', iso => {
    const now = Date.parse(iso); const range = connectionHistoryRange(now, ServiceNames.GarminAPI, '30_days');
    expect(Math.floor(now / 86400000) - range.startMs / 86400000).toBe(29);
    expect(range.endMs).toBe(now);
  });
  it('accepts explicit consent only and rejects malformed choices', () => {
    expect(parseImportRecentHistory(undefined)).toBe(false);
    expect(parseImportRecentHistory(false)).toBe(false);
    expect(parseImportRecentHistory(true)).toBe(true);

    for (const value of ['true', 1, null, {}]) expect(() => parseImportRecentHistory(value)).toThrow();
  });
  it('offers only provider-valid range presets and defaults older checked clients to 30 days', () => {
    for (const service of Object.values(ServiceNames).filter(service => service !== ServiceNames.GoogleHealthAPI)) {
      expect(parseImportHistoryRange(undefined, service)).toBe('30_days');
      expect(parseImportHistoryRange('maximum', service)).toBe('maximum');
    }

    expect(historyRangeOptions(ServiceNames.COROSAPI).map(option => option.value)).toEqual(['30_days', '60_days', 'maximum']);
    expect(() => parseImportHistoryRange('90_days', ServiceNames.COROSAPI)).toThrow();
  });
  it('offers only the Google Health pilot range and rejects an explicit maximum', () => {
    const service = ServiceNames.GoogleHealthAPI;
    expect(historyRangeOptions(service).map(option => option.value)).toEqual(['30_days']);
    expect(historyCapabilities(service).flatMap(x => x.resources)).toEqual(['activities']);
    expect(parseImportHistoryRange(undefined, service)).toBe('30_days');
    expect(() => parseImportHistoryRange('maximum', service)).toThrow();
  });
  it('resolves longer fixed and calendar ranges without changing their connection-time end', () => {
    const connection = Date.parse('2024-03-31T12:34:56.789Z');
    expect(connectionHistoryRange(connection, ServiceNames.COROSAPI, '60_days')).toEqual({
      startMs: Date.parse('2024-02-01T00:00:00.000Z'), endMs: Date.parse('2024-03-31T12:34:56.000Z'),
    });
    expect(connectionHistoryRange(connection, ServiceNames.GarminAPI, '90_days').startMs)
      .toBe(Date.parse('2024-01-02T00:00:00.000Z'));
    expect(connectionHistoryRange(connection, ServiceNames.GarminAPI, '1_year').startMs)
      .toBe(Date.parse('2023-03-31T00:00:00.000Z'));
    expect(connectionHistoryRange(Date.parse('2024-02-29T08:00:00Z'), ServiceNames.GarminAPI, '2_years').startMs)
      .toBe(Date.parse('2022-02-28T00:00:00.000Z'));
  });
  it('defaults to each provider maximum at connection time with calendar clamping', () => {
    const leapConnection = Date.parse('2024-02-29T12:34:56.789Z');
    expect(connectionHistoryRange(leapConnection, ServiceNames.GarminAPI)).toEqual({
      startMs: Date.parse('2019-02-28T00:00:00.000Z'),
      endMs: Date.parse('2024-02-29T12:34:56.000Z'),
    });
    expect(connectionHistoryRange(Date.parse('2026-05-31T08:00:00Z'), ServiceNames.COROSAPI).startMs)
      .toBe(Date.parse('2026-02-28T00:00:00.000Z'));
    expect(connectionHistoryRange(leapConnection, ServiceNames.SuuntoApp).startMs).toBe(Date.UTC(2000, 0, 1));
    expect(connectionHistoryRange(leapConnection, ServiceNames.WahooAPI).startMs).toBe(0);
  });
  it('covers every current OAuth provider with the supported domains', () => {
    for (const service of [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI]) {
      expect(new Set(historyCapabilities(service).flatMap(x => x.resources))).toEqual(new Set(['activities', 'sleep', 'health', ...(service === ServiceNames.SuuntoApp ? ['routes'] : [])]));
    }

    expect(historyCapabilities(ServiceNames.WahooAPI).flatMap(x => x.resources)).toEqual(['activities']);
  });
  it('requires explicit additive route consent and leaves older requests unchanged', () => {
    const context = { requested: true, rangePreset: '30_days' as const,
      runId: '11111111-1111-4111-8111-111111111111', tokenPath: 'private/token', rootPath: 'private/root',
      providerUserId: 'account', credentialGeneration: 'credential' };

    expect(createHistoryRun('owner', ServiceNames.SuuntoApp, context, 'connection', Date.now()).steps.map(step => step.id))
      .toEqual(['activities', 'sleep', 'health']);
    expect(createHistoryRun('owner', ServiceNames.SuuntoApp, { ...context, importRouteHistory: true }, 'connection', Date.now()).steps.map(step => step.id))
      .toEqual(['activities', 'sleep', 'health', 'routes']);
    expect(parseImportRouteHistory(undefined, ServiceNames.SuuntoApp)).toBe(false);
    expect(parseImportRouteHistory(true, ServiceNames.SuuntoApp)).toBe(true);

    for (const service of [ServiceNames.GarminAPI, ServiceNames.COROSAPI, ServiceNames.WahooAPI]) {
      expect(() => parseImportRouteHistory(true, service)).toThrow();
    }

    for (const value of ['true', 1, null, {}]) expect(() => parseImportRouteHistory(value, ServiceNames.SuuntoApp)).toThrow();
  });
  it('snapshots capabilities and hides account, credential, cursor and lease fields', () => {
    const run = createHistoryRun('owner', ServiceNames.COROSAPI, { requested: true, rangePreset: 'maximum', runId: '11111111-1111-4111-8111-111111111111', tokenPath: 'private/token', rootPath: 'private/root', providerUserId: 'private-id', credentialGeneration: 'private-gen' }, 'connection', Date.parse('2026-09-14T12:00:00Z'));
    expect(run.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(run.steps[0].capability).not.toBe(historyCapabilities(ServiceNames.COROSAPI)[0]);
    run.steps[0].routeAfterId = 'private-route-cursor'; run.steps[0].hadUnavailableRoutes = true;
    run.derivedMetricsFlush = { revision: 17, generation: 29 };
    const projection = historyProjection(run);
    expect(projection).not.toHaveProperty('derivedMetricsFlush');
    expect(projection.steps.some(step => 'hadUnavailableRoutes' in step || 'routeAfterId' in step)).toBe(false);
    expect(JSON.stringify(projection)).not.toMatch(/private|credential|lease|nextStart|connectionGeneration/);
    expect(projection.active).toBe(true);
    expect(projection.rangePreset).toBe('maximum');
    run.processed = true; run.steps[0].status = 'failed';
    expect(historyProjection(run).canRetry).toBe(true);
  });
});
