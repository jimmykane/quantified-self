import type { HistoryNotificationConsent } from '../../../shared/history-import-notifications';
import { GARMIN_HEALTH_SUMMARY_TYPES, type GarminHealthSummaryType } from '../garmin/health-summary-types';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { connectionHistoryRange, historyCapabilities, type ConnectionHistoryRangePreset, type HistoryImportRange, type HistoryCapability, type ConnectionHistoryStepStatus, type ConnectionHistoryStatusProjection } from '../../../shared/connection-history';

import { suuntoHistoryBatchDays } from '../suunto/history-windows';

// Bound the private failure checkpoint and explicit retry transaction (one active batch is at most 100).
export const MAX_ISOLATED_HISTORY_FAILURES = 100;
export const MAX_HISTORY_ADMISSION_CHILDREN = 100;

// Includes retained failures: explicit recovery remains below Firestore's write limit.
export const MAX_OUTSTANDING_HISTORY_CHILDREN = 200;

export function allowsPendingActivityHistory(step: HistoryStep): boolean {
  return step.id === 'activities' && step.resources?.length === 1 && step.resources[0] === 'activities'
    && step.capability.completion === 'queued';
}

export const CONNECTION_HISTORY_COLLECTION = 'connectionHistoryImports';
export const OAUTH_HISTORY_FIELD = 'oauthImportRecentHistory';
export const OAUTH_HISTORY_RANGE_FIELD = 'oauthImportHistoryRange';
export const OAUTH_ROUTE_HISTORY_FIELD = 'oauthImportRouteHistory';

export interface HistoryStep extends ConnectionHistoryStepStatus {
  capability: HistoryCapability;
  nextStartMs: number;
  page: number;
  /** Provider cursor. Never project to the client or include in task names. */
  pageToken?: string;
  routeAfterId?: string;
  skippedSummaries?: number;
  hadUnavailableRoutes?: boolean;
  hadUnavailableWorkouts?: boolean;
  windowDays?: number;
  // Snapshot only on new runs: legacy partial admissions must retain their IDs.
  suuntoWindowBatchVersion?: 1;
  retryCount: number;
  done: boolean;
  childPaths: string[];
  // Settled failures from earlier pages, never observed again while scanning later pages.
  failedChildPaths?: string[];
}

export interface ConnectionHistoryRun {
  /** Explicit consent for one manual import, never included in the public projection. */
  notification?: HistoryNotificationConsent;
  id: string;
  userID: string;
  serviceName: ServiceNames;
  providerUserId: string;
  tokenPath: string;
  rootPath: string;
  credentialGeneration: string;
  /** Suunto retained accounts can have a token generation independent of the OAuth root. */
  rootOAuthCredentialGeneration?: string;
  connectionGeneration: string;
  rangePreset: HistoryImportRange;
  startMs: number;
  endMs: number;
  dateCreated: number;
  updatedAtMs: number;
  nextAttemptAt: number;
  processed: boolean;
  revision: number;
  failed?: boolean;
  // Private completion receipt: null consumed the event without issuing a task.
  // A task generation permits only exact-generation enqueue repair on redelivery.
  derivedMetricsFlush?: { revision: number; generation: number | null };
  garminHealthSummaryTypes?: readonly GarminHealthSummaryType[];
  /** Private, short-lived provider evidence, scoped to this run and summary family. */
  garminHealthBackfillCutoffs?: Partial<Record<GarminHealthSummaryType, {
    minimumStartMs: number; observedAtMs: number; permissionsRevision?: string;
  }>>;
  steps: HistoryStep[];
  lastOperation?: { key: string; result: { count: number; nextStartMs: number; nextPage: number; nextPageToken?: string; routeAfterId?: string; childPaths: string[] } };
  leaseOwner?: string;
  leaseExpiresAt?: number;
}

export interface HistoryConnectionContext {
  requested: boolean;
  importRouteHistory?: boolean;
  rangePreset: ConnectionHistoryRangePreset;
  runId: string;
  tokenPath: string;
  rootPath: string;
  providerUserId: string;
  credentialGeneration: string;
}

/** Older runs retain their original same-generation fence; other providers still require it. */
export function historyRootCredentialGeneration(run: ConnectionHistoryRun): string {
  return run.serviceName === ServiceNames.SuuntoApp && run.rootOAuthCredentialGeneration !== undefined
    ? run.rootOAuthCredentialGeneration : run.credentialGeneration;
}

/** Exact identity of the committed provider operation, shared with read-only recovery monitoring. */
export function historyOperationKey(step: HistoryStep): string {
  const defaultWindowDays = step.suuntoWindowBatchVersion === 1 && (step.id === 'sleep' || step.id === 'health')
    ? suuntoHistoryBatchDays(step.id) : 30;

  const windowDays = step.suuntoWindowBatchVersion === 1 ? step.windowDays ?? defaultWindowDays : step.windowDays || 30;

  return JSON.stringify([step.id, step.capability.version, step.nextStartMs, windowDays, step.page,
    ...(step.routeAfterId === undefined ? [] : [step.routeAfterId]),
    ...(step.suuntoWindowBatchVersion === undefined ? [] : [{ suuntoWindowBatchVersion: step.suuntoWindowBatchVersion }])]);
}

export function isConnectionHistoryRunId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function createHistoryRun(userID: string, serviceName: ServiceNames, context: HistoryConnectionContext, connectionGeneration: string, nowMs: number): ConnectionHistoryRun {
  if (!isConnectionHistoryRunId(context.runId)) throw new Error('Invalid connection history run identity.');
  const range = connectionHistoryRange(nowMs, serviceName, context.rangePreset);

  return {
    id: context.runId, userID, serviceName,
    providerUserId: context.providerUserId, tokenPath: context.tokenPath, rootPath: context.rootPath,
    credentialGeneration: context.credentialGeneration, connectionGeneration, rangePreset: context.rangePreset, ...range,
    dateCreated: nowMs, updatedAtMs: nowMs, nextAttemptAt: nowMs, processed: false, revision: 0,
    ...(serviceName === ServiceNames.GarminAPI ? { garminHealthSummaryTypes: [...GARMIN_HEALTH_SUMMARY_TYPES] } : {}),
    steps: historyCapabilities(serviceName)
      .filter(capability => !capability.resources.includes('routes') || (context.requested && context.importRouteHistory === true))
      .map(capability => ({
        id: capability.id, resources: [...capability.resources], capability: { ...capability, resources: [...capability.resources] },
        ...(serviceName === ServiceNames.SuuntoApp && (capability.id === 'sleep' || capability.id === 'health')
          ? { suuntoWindowBatchVersion: 1 as const, windowDays: suuntoHistoryBatchDays(capability.id) } : {}),
        status: 'queued', count: 0, nextStartMs: range.startMs, page: 1, retryCount: 0, done: false, childPaths: [],
      })),
  };
}

export function historyProjection(run: ConnectionHistoryRun): ConnectionHistoryStatusProjection {
  return {
    runId: run.id, rangePreset: run.rangePreset, startMs: run.startMs, endMs: run.endMs, updatedAtMs: run.updatedAtMs,
    active: !run.processed, canRetry: run.processed && run.steps.some(step => step.status === 'failed'),
    steps: run.steps.map(step => ({ id: step.id, resources: step.resources, status: step.status, count: step.count,
      ...(step.message ? { message: step.message } : {}), ...(step.nextAllowedAtMs ? { nextAllowedAtMs: step.nextAllowedAtMs } : {}) })),
  };
}
