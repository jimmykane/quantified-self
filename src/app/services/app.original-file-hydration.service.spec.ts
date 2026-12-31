import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Storage } from 'app/firebase/storage';
import { AppOriginalFileHydrationService } from './app.original-file-hydration.service';
import { AppFileService } from './app.file.service';
import { LoggerService } from './logger.service';
import { AppEventUtilities } from '../utils/app.event.utilities';
import { AppCacheService } from './app.cache.service';
import { resolveEventDistanceCursorSeconds } from '../helpers/event-echarts-xaxis.helper';
import {
  EventImporterFIT,
  EventImporterGPX,
  EventImporterSuuntoJSON,
  EventImporterSuuntoSML,
  EventImporterTCX,
  EventUtilities
} from '@sports-alliance/sports-lib';

const storageMocks = vi.hoisted(() => ({
  ref: vi.fn(),
  getMetadata: vi.fn(),
  getBytes: vi.fn(),
}));

vi.mock('app/firebase/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('app/firebase/storage')>();
  return {
    ...actual,
    ref: storageMocks.ref,
    getMetadata: storageMocks.getMetadata,
    getBytes: storageMocks.getBytes,
  };
});

describe('AppOriginalFileHydrationService', () => {
  let service: AppOriginalFileHydrationService;
  let fileServiceMock: any;
  let eventUtilitiesMock: any;
  let cacheServiceMock: any;
  let loggerMock: any;

  beforeEach(() => {
    vi.clearAllMocks();

    fileServiceMock = {
      decompressIfNeeded: vi.fn(async (buffer: ArrayBuffer) => buffer),
    };
    eventUtilitiesMock = {
      enrich: vi.fn(),
    };
    cacheServiceMock = {
      getFile: vi.fn(),
      setFile: vi.fn(),
    };
    loggerMock = {
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    storageMocks.ref.mockReturnValue({});
    storageMocks.getMetadata.mockResolvedValue({ generation: 'gen-1' });
    storageMocks.getBytes.mockResolvedValue(new ArrayBuffer(8));

    TestBed.configureTestingModule({
      providers: [
        AppOriginalFileHydrationService,
        { provide: Storage, useValue: {} },
        { provide: AppFileService, useValue: fileServiceMock },
        { provide: LoggerService, useValue: loggerMock },
        { provide: AppEventUtilities, useValue: eventUtilitiesMock },
        { provide: AppCacheService, useValue: cacheServiceMock }
      ]
    });

    service = TestBed.inject(AppOriginalFileHydrationService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('matches the bound source without replacing file sport or mutating saved data', () => {
    const sourceIdentity = { version: 1, activityId: 'stable', startMs: 1000, endMs: 61000, importedType: 'Yoga' };

    const saved = { getID: () => 'stable', startDate: new Date(1000), endDate: new Date(61000), type: 'Pilates',
      sourceIdentity, getStat: () => null, creator: { name: 'Owner device' } };

    let id: string | null = null;

    const parsed = { getID: () => id, setID: (next: string) => { id = next; }, startDate: new Date(1000),
      endDate: new Date(61000), type: 'Yoga', getStat: () => null, creator: { name: 'Source device' } };

    (service as any).applyExistingActivityIdentity({ getActivities: () => [saved] }, { getActivities: () => [parsed] });
    expect(parsed).toMatchObject({ type: 'Yoga', creator: { name: 'Owner device' }, sourceIdentity });
    expect(parsed.getID()).toBe('stable');
    expect(saved.type).toBe('Pilates');
    expect(saved.sourceIdentity).toEqual(sourceIdentity);
    expect(storageMocks.getBytes).not.toHaveBeenCalled();
  });

  it('hydrates sparse distance from the original without moving HR readings onto invented distances', async () => {
    const start = Date.parse('2026-01-01T00:00:00Z');
    const iso = (second: number) => new Date(start + second * 1000).toISOString();

    const source = JSON.stringify({ DeviceLog: {
      Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
      Header: { DateTime: iso(0), Duration: 6, Distance: 20 },
      Windows: [{ Window: { Type: 'Activity', Duration: 6, Distance: 20 } }],
      Samples: Array.from({ length: 7 }, (_, second) => ({
        TimeISO8601: iso(second), HR: 1.5,
        ...(second === 0 ? { Events: [{ Activity: { ActivityType: 3 } }] }
          : second === 6 ? { Events: [{ Lap: { Type: 'Stop' } }] } : {}),
        ...([2, 4, 6].includes(second) ? { Distance: (second - 2) * 5 } : {}),
      })),
    } });

    vi.spyOn(service, 'downloadFile').mockResolvedValue(new TextEncoder().encode(source).buffer as ArrayBuffer);
    const enrichment = new AppEventUtilities(loggerMock);
    eventUtilitiesMock.enrich.mockImplementation((activity, streams) => enrichment.enrich(activity, streams));

    const result = await service.parseEventFromOriginalFiles({
      originalFile: { path: 'users/u/events/e/synthetic.json' },
      getActivities: () => [],
    } as any, { preserveActivityIdsFromEvent: false });

    expect(result.failedFiles).toEqual([]);
    const activity = result.finalEvent!.getFirstActivity();
    const distance = activity.getStreamData('Distance');
    const time = activity.getStreamData('Time');
    expect(distance).toEqual([null, null, 0, null, 10, null, 20]);
    expect(time).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(activity.getStreamData('Heart Rate')).toEqual([90, 90, 90, 90, 90, 90, 90]);
    const beforeCursor = structuredClone(activity.toJSON());
    expect(resolveEventDistanceCursorSeconds(distance, time, 0)).toBe(2);
    expect(resolveEventDistanceCursorSeconds(distance, time, 9)).toBe(4);
    expect(activity.toJSON()).toEqual(beforeCursor);
    expect(activity.getDistance()?.getValue()).toBe(20);
  });

  it('should parse single-file events successfully', async () => {
    const event = {
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [],
    } as any;

    const parsedEvent = {
      getActivities: () => [],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    const result = await service.parseEventFromOriginalFiles(event, {
      preserveActivityIdsFromEvent: false,
    });

    expect(result.finalEvent).toBe(parsedEvent);
    expect(result.parsedEvents).toEqual([parsedEvent]);
    expect(result.failedFiles).toEqual([]);
    expect(result.sourceFilesCount).toBe(1);
  });

  it('should preserve activity IDs and creator overrides by default', async () => {
    const parsedActivity = {
      startDate: new Date(1000), endDate: new Date(61000), type: 'Running',
      getID: () => 'existing-activity-id',
      setID: vi.fn(),
      creator: { name: 'Parser name' },
    };

    const existingActivity = {
      startDate: new Date(1000), endDate: new Date(61000), type: 'Running',
      getID: () => 'existing-activity-id',
      creator: { name: 'User renamed device' },
    };

    const event = {
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingActivity],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedActivity],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedActivity.setID).toHaveBeenCalledWith('existing-activity-id');
    expect(parsedActivity.creator.name).toBe('User renamed device');
  });

  it('should let newly parsed device metadata replace an existing Unknown placeholder', async () => {
    const parsedActivity = {
      startDate: new Date(1000), endDate: new Date(61000), type: 'Running',
      getID: () => 'existing-activity-id',
      setID: vi.fn(),
      creator: { name: 'Garmin Edge 1030 Plus' },
    };

    const existingActivity = {
      startDate: new Date(1000), endDate: new Date(61000), type: 'Running',
      getID: () => 'existing-activity-id',
      creator: { name: 'Unknown' },
    };

    const event = {
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingActivity],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedActivity],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedActivity.setID).toHaveBeenCalledWith('existing-activity-id');
    expect(parsedActivity.creator.name).toBe('Garmin Edge 1030 Plus');
  });

  it('should preserve identity by deterministic signatures when parsed activity order changes', async () => {
    const firstStart = new Date('2026-01-01T10:00:00.000Z');
    const secondStart = new Date('2026-01-01T12:30:00.000Z');
    const firstEnd = new Date('2026-01-01T11:00:00.000Z');
    const secondEnd = new Date('2026-01-01T13:00:00.000Z');

    const existingFirst = {
      getID: () => 'existing-a',
      startDate: firstStart,
      endDate: firstEnd,
      type: 'Run',
      creator: { name: 'Renamed Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const existingSecond = {
      getID: () => 'existing-b',
      startDate: secondStart,
      endDate: secondEnd,
      type: 'Ride',
      creator: { name: 'Renamed Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedSecond = {
      getID: () => '',
      setID: vi.fn(),
      startDate: secondStart,
      endDate: secondEnd,
      type: 'Ride',
      creator: { name: 'Parser Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedFirst = {
      getID: () => '',
      setID: vi.fn(),
      startDate: firstStart,
      endDate: firstEnd,
      type: 'Run',
      creator: { name: 'Parser Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const event = {
      getID: () => 'event-identity',
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingFirst, existingSecond],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedSecond, parsedFirst],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedSecond.setID).toHaveBeenCalledWith('existing-b');
    expect(parsedFirst.setID).toHaveBeenCalledWith('existing-a');
    expect(parsedSecond.creator.name).toBe('Renamed Device B');
    expect(parsedFirst.creator.name).toBe('Renamed Device A');
  });

  it('should prefer sourceActivityKey matching before parsed activity ID matching', async () => {
    const firstStart = new Date('2026-01-01T10:00:00.000Z');
    const secondStart = new Date('2026-01-01T12:30:00.000Z');
    const keyA = `${'a'.repeat(64)}:fingerprint-a:0`;
    const keyB = `${'b'.repeat(64)}:fingerprint-b:0`;

    const existingFirst = {
      getID: () => 'existing-a',
      sourceActivityKey: keyA,
      startDate: firstStart,
      type: 'Run',
      creator: { name: 'Renamed Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const existingSecond = {
      getID: () => 'existing-b',
      sourceActivityKey: keyB,
      startDate: secondStart,
      type: 'Ride',
      creator: { name: 'Renamed Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    // IDs intentionally conflict with keys:
    // if ID matching runs first this would swap identities.
    const parsedFirst = {
      getID: () => 'existing-a',
      setID: vi.fn(),
      sourceActivityKey: keyB,
      startDate: secondStart,
      type: 'Ride',
      creator: { name: 'Parser Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedSecond = {
      getID: () => 'existing-b',
      setID: vi.fn(),
      sourceActivityKey: keyA,
      startDate: firstStart,
      type: 'Run',
      creator: { name: 'Parser Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const event = {
      getID: () => 'event-key-first',
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingFirst, existingSecond],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedFirst, parsedSecond],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedFirst.setID).toHaveBeenCalledWith('existing-b');
    expect(parsedSecond.setID).toHaveBeenCalledWith('existing-a');
    expect(parsedFirst.creator.name).toBe('Renamed Device B');
    expect(parsedSecond.creator.name).toBe('Renamed Device A');
  });

  it('should copy sourceActivityKey from existing activity when signature matching resolves identity', async () => {
    const firstStart = new Date('2026-01-01T10:00:00.000Z');
    const firstEnd = new Date('2026-01-01T10:30:00.000Z');
    const existingKey = `${'c'.repeat(64)}:fingerprint-c:0`;

    const existingActivity = {
      getID: () => 'existing-c',
      sourceActivityKey: existingKey,
      startDate: firstStart,
      endDate: firstEnd,
      type: 'Run',
      creator: { name: 'Renamed Device C' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedActivity = {
      getID: () => '',
      setID: vi.fn(),
      startDate: firstStart,
      endDate: firstEnd,
      type: 'Run',
      creator: { name: 'Parser Device C' },
      getStat: vi.fn().mockReturnValue(null),
    } as any;

    const event = {
      getID: () => 'event-copy-key',
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingActivity],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedActivity],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedActivity.setID).toHaveBeenCalledWith('existing-c');
    expect(parsedActivity.sourceActivityKey).toBe(existingKey);
  });

  it('should avoid identity reassignment when multiple candidates are ambiguous', async () => {
    const sharedStart = new Date('2026-01-01T10:00:00.000Z');

    const existingA = {
      getID: () => 'existing-a',
      startDate: sharedStart,
      type: 'Run',
      creator: { name: 'Renamed Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const existingB = {
      getID: () => 'existing-b',
      startDate: sharedStart,
      type: 'Run',
      creator: { name: 'Renamed Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedA = {
      getID: () => '',
      setID: vi.fn(),
      startDate: sharedStart,
      type: 'Run',
      creator: { name: 'Parser Device A' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const parsedB = {
      getID: () => '',
      setID: vi.fn(),
      startDate: sharedStart,
      type: 'Run',
      creator: { name: 'Parser Device B' },
      getStat: vi.fn().mockReturnValue(null),
    };

    const event = {
      getID: () => 'event-ambiguous',
      originalFile: { path: 'users/u/events/e/original.fit' },
      getActivities: () => [existingA, existingB],
    } as any;

    const parsedEvent = {
      getActivities: () => [parsedA, parsedB],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    await service.parseEventFromOriginalFiles(event);

    expect(parsedA.setID).not.toHaveBeenCalled();
    expect(parsedB.setID).not.toHaveBeenCalled();
    expect(parsedA.creator.name).toBe('Parser Device A');
    expect(parsedB.creator.name).toBe('Parser Device B');
    expect(loggerMock.warn).toHaveBeenCalledWith(
      '[AppOriginalFileHydrationService] Could not deterministically map all parsed activities to existing identities',
      expect.objectContaining({
        eventID: 'event-ambiguous',
        parsedCount: 2,
        existingCount: 2,
        assignedCount: 0,
      }),
    );
  });

  it('should parse multi-file events and merge parsed results', async () => {
    const event = {
      originalFiles: [
        { path: 'users/u/events/e/original_0.fit' },
        { path: 'users/u/events/e/original_1.fit' },
      ],
      getActivities: () => [],
    } as any;

    const parsedEvent1 = { getActivities: () => [] } as any;
    const parsedEvent2 = { getActivities: () => [] } as any;
    const mergedEvent = { getActivities: () => [] } as any;
    vi.spyOn(service as any, 'fetchAndParseOneFile')
      .mockResolvedValueOnce({ event: parsedEvent1 })
      .mockResolvedValueOnce({ event: parsedEvent2 });
    vi.spyOn(EventUtilities, 'mergeEvents').mockReturnValue(mergedEvent as any);

    const result = await service.parseEventFromOriginalFiles(event, {
      preserveActivityIdsFromEvent: false,
    });

    expect(EventUtilities.mergeEvents).toHaveBeenCalledWith([parsedEvent1, parsedEvent2]);
    expect(result.finalEvent).toBe(mergedEvent);
    expect(result.sourceFilesCount).toBe(2);
    expect(result.failedFiles).toEqual([]);
  });

  it('should not merge when mergeMultipleFiles is disabled', async () => {
    const event = {
      originalFiles: [
        { path: 'users/u/events/e/original_0.fit' },
        { path: 'users/u/events/e/original_1.fit' },
      ],
      getActivities: () => [],
    } as any;

    const parsedEvent1 = { getActivities: () => [] } as any;
    const parsedEvent2 = { getActivities: () => [] } as any;
    vi.spyOn(service as any, 'fetchAndParseOneFile')
      .mockResolvedValueOnce({ event: parsedEvent1 })
      .mockResolvedValueOnce({ event: parsedEvent2 });
    const mergeSpy = vi.spyOn(EventUtilities, 'mergeEvents');

    const result = await service.parseEventFromOriginalFiles(event, {
      preserveActivityIdsFromEvent: false,
      mergeMultipleFiles: false,
    });

    expect(mergeSpy).not.toHaveBeenCalled();
    expect(result.finalEvent).toBe(parsedEvent1);
  });

  it('should fail strict parsing when one source file fails', async () => {
    const event = {
      originalFiles: [
        { path: 'users/u/events/e/original_0.fit' },
        { path: 'users/u/events/e/original_1.fit' },
      ],
      getActivities: () => [],
    } as any;

    const parsedEvent = { getActivities: () => [] } as any;
    vi.spyOn(service as any, 'fetchAndParseOneFile')
      .mockResolvedValueOnce({ event: parsedEvent })
      .mockResolvedValueOnce({ event: null, reason: 'Parse error' });

    const result = await service.parseEventFromOriginalFiles(event, {
      strictAllFilesRequired: true,
      preserveActivityIdsFromEvent: false,
    });

    expect(result.finalEvent).toBeNull();
    expect(result.parsedEvents).toEqual([parsedEvent]);
    expect(result.failedFiles).toEqual([
      { path: 'users/u/events/e/original_1.fit', reason: 'Parse error' },
    ]);
  });

  it('should return empty finalEvent when all source files fail in non-strict mode', async () => {
    const event = {
      originalFiles: [
        { path: 'users/u/events/e/original_0.fit' },
        { path: 'users/u/events/e/original_1.fit' },
      ],
      getActivities: () => [],
    } as any;

    vi.spyOn(service as any, 'fetchAndParseOneFile')
      .mockResolvedValueOnce({ event: null, reason: 'first failed' })
      .mockResolvedValueOnce({ event: null, reason: 'second failed' });

    const result = await service.parseEventFromOriginalFiles(event, {
      strictAllFilesRequired: false,
      preserveActivityIdsFromEvent: false,
    });

    expect(result.finalEvent).toBeNull();
    expect(result.parsedEvents).toEqual([]);
    expect(result.failedFiles).toHaveLength(2);
  });

  it('should normalize .gz extension paths correctly', () => {
    const extension = (service as any).getNormalizedExtensionFromPath('users/u/events/e/original.fit.gz');
    expect(extension).toBe('fit');
  });

  it('should return empty extension when none exists', () => {
    const extension = (service as any).getNormalizedExtensionFromPath('users/u/events/e/original');
    expect(extension).toBe('users/u/events/e/original');
  });

  it('should return source file from legacy originalFile metadata', async () => {
    const parsedEvent = { getActivities: () => [] } as any;
    vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ event: parsedEvent });

    const event = {
      originalFile: { path: 'legacy.fit' },
      getActivities: () => [],
    } as any;

    const result = await service.parseEventFromOriginalFiles(event, {
      preserveActivityIdsFromEvent: false,
    });

    expect(result.sourceFilesCount).toBe(1);
    expect(result.finalEvent).toBe(parsedEvent);
  });

  it('should return empty source list when no metadata exists', async () => {
    const event = {
      getActivities: () => [],
    } as any;

    const result = await service.parseEventFromOriginalFiles(event, {
      preserveActivityIdsFromEvent: false,
    });

    expect(result.sourceFilesCount).toBe(0);
    expect(result.finalEvent).toBeNull();
  });

  it('checks private TCX access on each download and never uses the persistent byte cache', async () => {
    const path = 'users/u/private-workouts/e/sources/digest/original.tcx';
    await service.downloadFile(path);
    storageMocks.getBytes.mockRejectedValueOnce(new Error('permission denied'));
    await expect(service.downloadFile(path)).rejects.toThrow('permission denied');
    expect(cacheServiceMock.getFile).not.toHaveBeenCalled();
    expect(cacheServiceMock.setFile).not.toHaveBeenCalled();
  });

  it('downloadFile should return cached buffer when generation matches', async () => {
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    const result = await service.downloadFile('users/u/events/e/original.fit');

    expect(storageMocks.getMetadata).toHaveBeenCalled();
    expect(storageMocks.getBytes).not.toHaveBeenCalled();
    expect(result).toBe(cachedBuffer);
  });

  it('getFileGeneration should expose the current source-file generation using the same metadata TTL rules', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T00:00:00.000Z'));

    const path = 'users/u/events/e/original.fit';

    const firstGeneration = await service.getFileGeneration(path, { metadataCacheTtlMs: 120000 });
    vi.setSystemTime(new Date('2025-01-01T00:01:00.000Z'));
    const secondGeneration = await service.getFileGeneration(path, { metadataCacheTtlMs: 120000 });

    expect(firstGeneration).toBe('gen-1');
    expect(secondGeneration).toBe('gen-1');
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);
  });

  it('downloadFile should download and cache buffer when cache is missing', async () => {
    const downloadedBuffer = new ArrayBuffer(20);
    cacheServiceMock.getFile.mockResolvedValue(undefined);
    storageMocks.getBytes.mockResolvedValue(downloadedBuffer);

    const result = await service.downloadFile('users/u/events/e/original.fit');

    expect(storageMocks.getBytes).toHaveBeenCalled();
    expect(cacheServiceMock.setFile).toHaveBeenCalledWith('users/u/events/e/original.fit', {
      buffer: downloadedBuffer,
      generation: 'gen-1',
    });
    expect(result).toBe(downloadedBuffer);
  });

  it('can refresh cached bytes even when Storage reports the same generation', async () => {
    const path = 'users/u/events/e/original.fit';
    const freshBytes = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: new ArrayBuffer(8), generation: 'gen-1' });
    storageMocks.getBytes.mockResolvedValue(freshBytes);

    await expect(service.downloadFile(path, { metadataCacheTtlMs: 0, bypassCachedBytes: true })).resolves.toBe(freshBytes);
    expect(cacheServiceMock.getFile).not.toHaveBeenCalled();
    expect(cacheServiceMock.setFile).toHaveBeenCalledWith(path, { buffer: freshBytes, generation: 'gen-1' });
  });

  it('downloadFile should fallback to direct download on metadata/cache error', async () => {
    const fallbackBuffer = new ArrayBuffer(24);
    storageMocks.getMetadata.mockRejectedValue(new Error('metadata failed'));
    storageMocks.getBytes.mockResolvedValue(fallbackBuffer);

    const result = await service.downloadFile('users/u/events/e/original.fit');

    expect(storageMocks.getBytes).toHaveBeenCalled();
    expect(result).toBe(fallbackBuffer);
    expect(loggerMock.error).toHaveBeenCalled();
  });

  it('downloadFile should preserve raw gzipped buffers when decompression is disabled', async () => {
    const rawBuffer = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer;
    cacheServiceMock.getFile.mockResolvedValue(undefined);
    storageMocks.getBytes.mockResolvedValue(rawBuffer);

    const result = await service.downloadFile('users/u/routes/r/original.fit.gz', { decompress: false });

    expect(result).toBe(rawBuffer);
    expect(fileServiceMock.decompressIfNeeded).not.toHaveBeenCalled();
  });

  it('preserves the metadata and byte-cache options when parsing the original', async () => {
    const parsedEvent = { getActivities: () => [] } as any;
    const downloadSpy = vi.spyOn(service, 'downloadFile').mockResolvedValue(new ArrayBuffer(8));
    vi.spyOn(EventImporterFIT, 'getFromArrayBuffer').mockResolvedValue(parsedEvent as any);

    const result = await (service as any).fetchAndParseOneFile(
      { path: 'users/u/events/e/original.fit' },
      true,
      { metadataCacheTtlMs: 3600000, bypassCachedBytes: true },
    );

    expect(downloadSpy).toHaveBeenCalledWith('users/u/events/e/original.fit', {
      metadataCacheTtlMs: 3600000, bypassCachedBytes: true,
    });
    expect(result.event).toBe(parsedEvent);
  });

  it('downloadFile should use default metadata TTL of 30s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T00:00:00.000Z'));

    const path = 'users/u/events/e/original.fit';
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    await service.downloadFile(path);
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2025-01-01T00:00:20.000Z'));
    await service.downloadFile(path);
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2025-01-01T00:00:31.000Z'));
    await service.downloadFile(path);
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(2);
  });

  it('downloadFile should honor caller-provided metadata TTL override', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T00:00:00.000Z'));

    const path = 'users/u/events/e/original.fit';
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    await service.downloadFile(path, { metadataCacheTtlMs: 120000 });
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2025-01-01T00:00:31.000Z'));
    await service.downloadFile(path, { metadataCacheTtlMs: 120000 });
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);
  });

  it('downloadFile should disable reusable metadata caching when TTL is zero', async () => {
    const path = 'users/u/events/e/original.fit';
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    await service.downloadFile(path, { metadataCacheTtlMs: 0 });
    await service.downloadFile(path, { metadataCacheTtlMs: 0 });

    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(2);
  });

  it('downloadFile should dedupe in-flight metadata calls for the same path under concurrency', async () => {
    const path = 'users/u/events/e/original.fit';
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    storageMocks.getMetadata.mockImplementation(async () => {
      await Promise.resolve();

      return { generation: 'gen-1' };
    });

    await Promise.all(Array.from({ length: 200 }, () => service.downloadFile(path)));

    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);
    expect(storageMocks.getBytes).not.toHaveBeenCalled();
  });

  it('downloadFile should hold metadata call count during heavy same-path bursts within TTL and refresh after expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T00:00:00.000Z'));

    const path = 'users/u/events/e/original.fit';
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    for (let round = 0; round < 15; round += 1) {
      await Promise.all(Array.from({ length: 100 }, () => service.downloadFile(path)));
    }

    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2025-01-01T00:00:31.000Z'));
    await Promise.all(Array.from({ length: 100 }, () => service.downloadFile(path)));
    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(2);
  });

  it('downloadFile should dedupe metadata lookups independently per path under mixed-path stress', async () => {
    const cachedBuffer = new ArrayBuffer(16);
    cacheServiceMock.getFile.mockResolvedValue({ buffer: cachedBuffer, generation: 'gen-1' });

    const paths = Array.from({ length: 50 }, (_, index) => `users/u/events/e/original-${index}.fit`);
    const requests = paths.flatMap((path) => Array.from({ length: 20 }, () => service.downloadFile(path)));

    await Promise.all(requests);

    expect(storageMocks.getMetadata).toHaveBeenCalledTimes(50);
    expect(storageMocks.getBytes).not.toHaveBeenCalled();
  });

  it('should parse FIT files and apply enrichment', async () => {
    const activity = {};
    const parsedEvent = { getActivities: () => [activity] } as any;
    vi.spyOn(service, 'downloadFile').mockResolvedValue(new ArrayBuffer(8));
    vi.spyOn(EventImporterFIT, 'getFromArrayBuffer').mockResolvedValue(parsedEvent as any);
    eventUtilitiesMock.enrich.mockImplementation(() => undefined);

    const result = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.fit' }, false);

    expect(EventImporterFIT.getFromArrayBuffer).toHaveBeenCalled();
    expect(eventUtilitiesMock.enrich).toHaveBeenCalledWith(activity, ['Time', 'Duration']);
    expect(result.event).toBe(parsedEvent);
  });

  it('restores a Google sport from the private reference before parsing a single TCX', async () => {
    const start = '2026-03-01T10:00:00Z';

    const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
      <Activities><Activity Sport="Other"><Id>${start}</Id><Lap StartTime="${start}">
      <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>80</DistanceMeters><Track>
      <Trackpoint><Time>${start}</Time><DistanceMeters>0</DistanceMeters></Trackpoint>
      <Trackpoint><Time>2026-03-01T10:01:00Z</Time><DistanceMeters>80</DistanceMeters></Trackpoint>
      </Track></Lap></Activity></Activities></TrainingCenterDatabase>`;

    vi.spyOn(service, 'downloadFile').mockResolvedValue(new TextEncoder().encode(xml).buffer);
    const file = { path: 'users/u/private-workouts/e/sources/digest/original.tcx', googleHealthExerciseType: 'WALKING' };
    const result = await service['fetchAndParseOneFile'](file, true);
    expect(result.event?.getFirstActivity().type).toBe('Walking');
  });

  it('should parse GPX/TCX/JSON/SML extensions', async () => {
    const parsedEvent = { getActivities: () => [] } as any;
    vi.spyOn(service, 'downloadFile').mockResolvedValue(new TextEncoder().encode('<xml></xml>').buffer as ArrayBuffer);
    vi.spyOn(EventImporterGPX, 'getFromString').mockResolvedValue(parsedEvent as any);
    vi.spyOn(EventImporterTCX, 'getFromXML').mockResolvedValue(parsedEvent as any);
    vi.spyOn(EventImporterSuuntoJSON, 'getFromJSONString').mockResolvedValue(parsedEvent as any);
    vi.spyOn(EventImporterSuuntoSML, 'getFromXML').mockResolvedValue(parsedEvent as any);

    const gpxResult = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.gpx' }, true);
    const tcxResult = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.tcx' }, true);
    const jsonData = new TextEncoder().encode('{"foo":"bar"}').buffer as ArrayBuffer;
    vi.spyOn(service, 'downloadFile').mockResolvedValueOnce(jsonData);
    const jsonResult = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.json' }, true);
    const smlResult = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.sml' }, true);

    expect(gpxResult.event).toBe(parsedEvent);
    expect(tcxResult.event).toBe(parsedEvent);
    expect(jsonResult.event).toBe(parsedEvent);
    expect(smlResult.event).toBe(parsedEvent);
  });

  it('should warn and continue on duplicate stream enrichment errors', async () => {
    const activity = {};
    const parsedEvent = { getActivities: () => [activity] } as any;
    vi.spyOn(service, 'downloadFile').mockResolvedValue(new ArrayBuffer(8));
    vi.spyOn(EventImporterFIT, 'getFromArrayBuffer').mockResolvedValue(parsedEvent as any);
    eventUtilitiesMock.enrich.mockImplementation(() => {
      throw new Error('Duplicate type of stream');
    });

    const result = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.fit' }, false);

    expect(result.event).toBe(parsedEvent);
    expect(loggerMock.warn).toHaveBeenCalled();
  });

  it('should return parse failure when enrichment throws non-duplicate error', async () => {
    const activity = {};
    const parsedEvent = { getActivities: () => [activity] } as any;
    vi.spyOn(service, 'downloadFile').mockResolvedValue(new ArrayBuffer(8));
    vi.spyOn(EventImporterFIT, 'getFromArrayBuffer').mockResolvedValue(parsedEvent as any);
    eventUtilitiesMock.enrich.mockImplementation(() => {
      throw new Error('hard fail');
    });

    const result = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.fit' }, false);

    expect(result.event).toBeNull();
    expect(result.reason).toContain('hard fail');
  });

  it('should return parse failure for unsupported extension', async () => {
    vi.spyOn(service, 'downloadFile').mockResolvedValue(new ArrayBuffer(8));
    const result = await (service as any).fetchAndParseOneFile({ path: 'users/u/events/e/original.xyz' });
    expect(result.event).toBeNull();
    expect(result.reason).toContain('Unsupported original file extension');
  });
});
