import { Injectable, inject } from '@angular/core';
import {
  ActivityInterface,
  EventImporterFIT,
  EventImporterGPX,
  EventImporterSuuntoJSON,
  EventImporterSuuntoSML,
  EventImporterTCX,
  EventInterface,
  EventUtilities,
} from '@sports-alliance/sports-lib';
import { Storage, getBytes, getMetadata, ref } from 'app/firebase/storage';
import { AppFileService } from './app.file.service';
import { LoggerService } from './logger.service';
import { AppEventUtilities } from '../utils/app.event.utilities';
import { AppCacheService } from './app.cache.service';
import { EventJSONSanitizer } from '../utils/event-json-sanitizer';
import { AppEventInterface, OriginalFileMetaData } from '@shared/app-event.interface';
import { isPrivateWorkoutPath } from '@shared/private-workout';
import { prepareOriginalTcx, type OriginalTcxSource } from '@shared/tcx-import';
import { originalParsingOptions } from '@shared/parsing-options';
import { getActivityCreatorNameCarryover } from '@shared/activity-creator-name';
import { resolveActivityIdentityAssignments, type ActivityIdentityLike } from '@shared/activity-identity';
import { carryActivitySourceIdentity } from '@shared/activity-source-identity';
import { applyCorrectedEventAscent, carryActivityAscentCorrection, type AscentCorrectedActivity } from '@shared/activity-ascent';

export interface ParseOptions extends Pick<DownloadFileOptions, 'metadataCacheTtlMs' | 'bypassCachedBytes'> {
  skipEnrichment?: boolean;
  strictAllFilesRequired?: boolean;
  preserveActivityIdsFromEvent?: boolean;
  mergeMultipleFiles?: boolean;
  streamTypes?: string[];
}

export interface ParseFailure {
  path: string;
  reason: string;
}

export interface ParseResult {
  finalEvent: EventInterface | null;
  parsedEvents: EventInterface[];
  sourceFilesCount: number;
  failedFiles: ParseFailure[];
}

export interface DownloadFileOptions {
  metadataCacheTtlMs?: number;
  bypassCachedBytes?: boolean;
  decompress?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class AppOriginalFileHydrationService {
  private static readonly DEFAULT_METADATA_CACHE_TTL_MS = 30000;

  private storage = inject(Storage);
  private fileService = inject(AppFileService);
  private logger = inject(LoggerService);
  private appEventUtilities = inject(AppEventUtilities);
  private cacheService = inject(AppCacheService);
  private metadataGenerationCache = new Map<string, { generation: string; expiresAt: number }>();
  private inFlightMetadataByPath = new Map<string, Promise<string>>();
  private inFlightMetadataTtlByPath = new Map<string, number>();

  public async downloadFile(path: string, options?: DownloadFileOptions): Promise<ArrayBuffer> {
    const fileRef = ref(this.storage, path);
    // Never serve a restricted original from a persistent, potentially cross-session cache.

    if (isPrivateWorkoutPath(path)) return getBytes(fileRef);
    const metadataCacheTtlMs = this.getMetadataCacheTtlMs(options);
    const shouldDecompress = options?.decompress !== false;

    try {
      const generation = await this.getGeneration(path, fileRef, metadataCacheTtlMs);
      const cached = options?.bypassCachedBytes ? undefined : await this.cacheService.getFile(path);

      if (cached && cached.generation === generation) {
        this.logger.log(`[AppOriginalFileHydrationService] Cache HIT for ${path}`);

        return shouldDecompress ? this.fileService.decompressIfNeeded(cached.buffer, path) : cached.buffer;
      }

      this.logger.log(`[AppOriginalFileHydrationService] Cache MISS/STALE for ${path} (Cloud Gen: ${generation}, Cached Gen: ${cached?.generation})`);
      const buffer = await getBytes(fileRef);
      await this.cacheService.setFile(path, { buffer, generation });

      return shouldDecompress ? this.fileService.decompressIfNeeded(buffer, path) : buffer;
    } catch (e) {
      this.logger.error(`[AppOriginalFileHydrationService] Error downloading/caching file ${path}`, e);
      const buffer = await getBytes(fileRef);

      return shouldDecompress ? this.fileService.decompressIfNeeded(buffer, path) : buffer;
    }
  }

  public async getFileGeneration(path: string, options?: DownloadFileOptions): Promise<string> {
    const fileRef = ref(this.storage, path);

    return this.getGeneration(path, fileRef, this.getMetadataCacheTtlMs(options));
  }

  private getMetadataCacheTtlMs(options?: DownloadFileOptions): number {
    const metadataCacheTtlMs = options?.metadataCacheTtlMs;

    if (metadataCacheTtlMs === undefined || metadataCacheTtlMs === null || !Number.isFinite(metadataCacheTtlMs)) {
      return AppOriginalFileHydrationService.DEFAULT_METADATA_CACHE_TTL_MS;
    }

    if (metadataCacheTtlMs <= 0) {
      return 0;
    }

    return metadataCacheTtlMs;
  }

  private pruneExpiredMetadataCache(now: number): void {
    for (const [path, value] of this.metadataGenerationCache) {
      if (value.expiresAt <= now) {
        this.metadataGenerationCache.delete(path);
      }
    }
  }

  private async getGeneration(path: string, fileRef: ReturnType<typeof ref>, metadataCacheTtlMs: number): Promise<string> {
    const now = Date.now();

    if (metadataCacheTtlMs > 0) {
      this.pruneExpiredMetadataCache(now);
      const cachedMetadata = this.metadataGenerationCache.get(path);

      if (cachedMetadata && cachedMetadata.expiresAt > now) {
        return cachedMetadata.generation;
      }
    }

    const existingInFlight = this.inFlightMetadataByPath.get(path);

    if (existingInFlight) {
      const existingTtl = this.inFlightMetadataTtlByPath.get(path) ?? 0;

      if (metadataCacheTtlMs > existingTtl) {
        this.inFlightMetadataTtlByPath.set(path, metadataCacheTtlMs);
      }

      return existingInFlight;
    }

    const metadataPromise = (async (): Promise<string> => {
      const metadata = await getMetadata(fileRef);
      const generation = metadata.generation;
      const effectiveTtlMs = this.inFlightMetadataTtlByPath.get(path) ?? metadataCacheTtlMs;

      if (effectiveTtlMs > 0) {
        this.metadataGenerationCache.set(path, {
          generation,
          expiresAt: Date.now() + effectiveTtlMs,
        });
      } else {
        this.metadataGenerationCache.delete(path);
      }

      return generation;
    })();

    this.inFlightMetadataByPath.set(path, metadataPromise);
    this.inFlightMetadataTtlByPath.set(path, metadataCacheTtlMs);

    try {
      return await metadataPromise;
    } finally {
      if (this.inFlightMetadataByPath.get(path) === metadataPromise) {
        this.inFlightMetadataByPath.delete(path);
      }

      this.inFlightMetadataTtlByPath.delete(path);
    }
  }

  public async parseEventFromOriginalFiles(event: AppEventInterface, options: ParseOptions = {}): Promise<ParseResult> {
    const strictAllFilesRequired = options.strictAllFilesRequired === true;
    const preserveActivityIdsFromEvent = options.preserveActivityIdsFromEvent !== false;
    const mergeMultipleFiles = options.mergeMultipleFiles !== false;

    const downloadOptions = options.metadataCacheTtlMs === undefined && !options.bypassCachedBytes ? undefined : {
      metadataCacheTtlMs: options.metadataCacheTtlMs,
      ...(options.bypassCachedBytes ? { bypassCachedBytes: true } : {}),
    };

    const sourceFiles = this.getSourceFiles(event);
    const parsedEvents: EventInterface[] = [];
    const failedFiles: ParseFailure[] = [];

    for (const sourceFile of sourceFiles) {
      const result = await this.fetchAndParseOneFile(
        sourceFile,
        options.skipEnrichment === true,
        downloadOptions,
        options.streamTypes,
      );

      if (result.event) {
        parsedEvents.push(result.event);
      } else {
        failedFiles.push({
          path: sourceFile.path,
          reason: result.reason || 'Unknown parse failure',
        });
      }
    }

    if (strictAllFilesRequired && failedFiles.length > 0) {
      return {
        finalEvent: null,
        parsedEvents,
        sourceFilesCount: sourceFiles.length,
        failedFiles,
      };
    }

    const validEvents = parsedEvents.filter((parsedEvent) => !!parsedEvent);

    if (validEvents.length === 0) {
      return {
        finalEvent: null,
        parsedEvents: [],
        sourceFilesCount: sourceFiles.length,
        failedFiles,
      };
    }

    const finalEvent = (mergeMultipleFiles && validEvents.length > 1)
      ? EventUtilities.mergeEvents(validEvents)
      : validEvents[0];

    if (preserveActivityIdsFromEvent) {
      this.applyExistingActivityIdentity(event, finalEvent);
    }

    return {
      finalEvent,
      parsedEvents: validEvents,
      sourceFilesCount: sourceFiles.length,
      failedFiles,
    };
  }

  private getSourceFiles(event: AppEventInterface): OriginalFileMetaData[] {
    if (event.originalFiles && event.originalFiles.length > 0) {
      return event.originalFiles.filter(file => !!file?.path);
    }

    if (event.originalFile && event.originalFile.path) {
      return [event.originalFile];
    }

    return [];
  }

  private applyExistingActivityIdentity(existingEvent: AppEventInterface, parsedEvent: EventInterface): void {
    const existingActivities = existingEvent.getActivities() || [];
    const parsedActivities = parsedEvent.getActivities() || [];

    if (!existingActivities.length || !parsedActivities.length) {
      return;
    }

    const assignedParsedToExistingIndex = this.resolveActivityIdentityAssignments(existingActivities, parsedActivities);

    assignedParsedToExistingIndex.forEach((existingIndex, parsedIndex) => {
      const existingActivity = existingActivities[existingIndex];
      const parsedActivity = parsedActivities[parsedIndex];

      if (!existingActivity || !parsedActivity) {
        return;
      }

      const existingId = existingActivity.getID();

      if (existingId) {
        parsedActivity.setID(existingId);
      }

      const existingSourceActivityKey = this.getActivitySourceActivityKey(existingActivity);

      if (existingSourceActivityKey && !this.getActivitySourceActivityKey(parsedActivity)) {
        (parsedActivity as any).sourceActivityKey = existingSourceActivityKey;
      }

      this.applyUserActivityOverrides(existingActivity, parsedActivity);
    });
    applyCorrectedEventAscent(parsedEvent);

    if (assignedParsedToExistingIndex.size !== parsedActivities.length) {
      const assignedParsedIndexes = new Set(assignedParsedToExistingIndex.keys());
      const assignedExistingIndexes = new Set(assignedParsedToExistingIndex.values());

      const unmatchedParsed = parsedActivities
        .map((activity, index) => ({ activity, index }))
        .filter(({ index }) => !assignedParsedIndexes.has(index))
        .map(({ activity, index }) => ({
          index,
          id: activity.getID?.() || null,
          sourceActivityKey: this.getActivitySourceActivityKey(activity),
          startMs: this.toTimestampMs((activity as any)?.startDate),
          type: `${(activity as any)?.type || ''}`.trim() || null,
        }));

      const unmatchedExisting = existingActivities
        .map((activity, index) => ({ activity, index }))
        .filter(({ index }) => !assignedExistingIndexes.has(index))
        .map(({ activity, index }) => ({
          index,
          id: activity.getID?.() || null,
          sourceActivityKey: this.getActivitySourceActivityKey(activity),
          startMs: this.toTimestampMs((activity as any)?.startDate),
          type: `${(activity as any)?.type || ''}`.trim() || null,
        }));

      this.logger.warn('[AppOriginalFileHydrationService] Could not deterministically map all parsed activities to existing identities', {
        eventID: existingEvent.getID?.() || null,
        parsedCount: parsedActivities.length,
        existingCount: existingActivities.length,
        assignedCount: assignedParsedToExistingIndex.size,
        unmatchedParsed,
        unmatchedExisting,
      });
    }
  }

  private resolveActivityIdentityAssignments(
    existingActivities: ActivityInterface[],
    parsedActivities: ActivityInterface[],
  ): Map<number, number> {
    return resolveActivityIdentityAssignments(existingActivities as ActivityIdentityLike[],
      parsedActivities as ActivityIdentityLike[]).assignments;
  }

  private getActivitySourceActivityKey(activity: ActivityInterface): string | null {
    const sourceActivityKey = `${(activity as any)?.sourceActivityKey || ''}`.trim();

    return sourceActivityKey.length > 0 ? sourceActivityKey : null;
  }

  private toTimestampMs(value: unknown): number | null {
    if (value instanceof Date) {
      const timestamp = value.getTime();

      return Number.isFinite(timestamp) ? timestamp : null;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Date.parse(value);

      return Number.isFinite(parsed) ? parsed : null;
    }

    const maybeTimestamp = value as { toDate?: () => Date; seconds?: number; nanoseconds?: number } | null;

    if (maybeTimestamp && typeof maybeTimestamp.toDate === 'function') {
      const date = maybeTimestamp.toDate();
      const timestamp = date?.getTime?.();

      return Number.isFinite(timestamp) ? timestamp : null;
    }

    if (maybeTimestamp && Number.isFinite(maybeTimestamp.seconds)) {
      const nanoseconds = Number.isFinite(maybeTimestamp.nanoseconds) ? maybeTimestamp.nanoseconds || 0 : 0;
      const timestamp = (maybeTimestamp.seconds as number) * 1000 + nanoseconds / 1000000;

      return Number.isFinite(timestamp) ? timestamp : null;
    }

    return null;
  }

  private applyUserActivityOverrides(existingActivity: ActivityInterface, parsedActivity: ActivityInterface): void {
    if (!existingActivity || !parsedActivity) {
      return;
    }

    carryActivitySourceIdentity(existingActivity, parsedActivity);
    carryActivityAscentCorrection(existingActivity as AscentCorrectedActivity, parsedActivity as AscentCorrectedActivity);

    const existingCreatorName = getActivityCreatorNameCarryover(
      existingActivity.creator?.name,
      parsedActivity.creator?.name,
    );

    if (existingCreatorName && parsedActivity.creator) {
      parsedActivity.creator.name = existingCreatorName;
    }
  }

  private async fetchAndParseOneFile(
    fileMeta: OriginalTcxSource,
    skipEnrichment: boolean = false,
    downloadOptions?: DownloadFileOptions,
    streamTypes?: string[],
  ): Promise<{ event: EventInterface | null; reason?: string }> {
    try {
      const arrayBuffer = downloadOptions
        ? await this.downloadFile(fileMeta.path, downloadOptions)
        : await this.downloadFile(fileMeta.path);

      const extension = this.getNormalizedExtensionFromPath(fileMeta.path);
      const options = originalParsingOptions(fileMeta.path, streamTypes);
      let newEvent: EventInterface;

      if (extension === 'fit') {
        newEvent = await EventImporterFIT.getFromArrayBuffer(arrayBuffer, options);
      } else if (extension === 'gpx') {
        const text = new TextDecoder().decode(arrayBuffer);
        newEvent = await EventImporterGPX.getFromString(text, null, options);
      } else if (extension === 'tcx') {
        const text = new TextDecoder().decode(arrayBuffer);
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        newEvent = await EventImporterTCX.getFromXML(prepareOriginalTcx(xml, fileMeta), options);
      } else if (extension === 'json') {
        const text = new TextDecoder().decode(arrayBuffer);
        const json = JSON.parse(text);
        const { sanitizedJson } = EventJSONSanitizer.sanitize(json);
        newEvent = await EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(sanitizedJson));
      } else if (extension === 'sml') {
        const text = new TextDecoder().decode(arrayBuffer);
        newEvent = await EventImporterSuuntoSML.getFromXML(text);
      } else {
        return { event: null, reason: `Unsupported original file extension: ${extension}` };
      }

      if (!skipEnrichment) {
        newEvent.getActivities().forEach(activity => {
          try {
            this.appEventUtilities.enrich(activity, ['Time', 'Duration']);
          } catch (e) {
            if ((e as Error)?.message?.includes('Duplicate type of stream')) {
              this.logger.warn('[AppOriginalFileHydrationService] Duplicate stream warning during enrichment', e);
            } else {
              throw e;
            }
          }
        });
      }

      return { event: newEvent };
    } catch (e) {
      this.logger.error('[AppOriginalFileHydrationService] Error parsing original file', fileMeta?.path, e);

      return { event: null, reason: (e as Error)?.message || 'Could not parse file' };
    }
  }

  private getNormalizedExtensionFromPath(path: string): string {
    const parts = path.split('.');
    let extension = parts.pop()?.toLowerCase();

    if (extension === 'gz') {
      extension = parts.pop()?.toLowerCase();
    }

    return extension || '';
  }
}
