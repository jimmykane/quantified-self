import { SERVICE_CONNECTION_STATES } from './service-connection';
import { ServiceNames } from '@sports-alliance/sports-lib';

export type HistoryResource = 'activities' | 'sleep' | 'health' | 'routes';

export const CONNECTION_HISTORY_DEFAULT_RANGE = 'maximum' as const;

export type ConnectionHistoryRangePreset = '30_days' | '60_days' | '90_days' | '1_year' | '2_years' | 'maximum';

/** Custom dates belong to manual imports, never to OAuth range selection. */
export type HistoryImportRange = ConnectionHistoryRangePreset | 'custom';

export interface ConnectionHistoryRangeOption {
  value: ConnectionHistoryRangePreset;
  label: string;
}

export interface HistoryCapability {
  id: string;
  version: number;
  resources: readonly HistoryResource[];
  cooldownGroup: 'activities' | 'sleep' | 'routes';
  completion: 'requested' | 'queued';
}

const activities: HistoryCapability = { id: 'activities', version: 1, resources: ['activities'], cooldownGroup: 'activities', completion: 'queued' };
const sleep: HistoryCapability = { id: 'sleep', version: 1, resources: ['sleep'], cooldownGroup: 'sleep', completion: 'queued' };

/** Shared presentation and orchestration inventory. New APIs register here once. */
export const CONNECTION_HISTORY_CAPABILITIES = {
  [ServiceNames.GarminAPI]: [{ ...activities, completion: 'requested' }, { ...sleep, completion: 'requested' }, { id: 'health', version: 1, resources: ['health'], cooldownGroup: 'sleep', completion: 'requested' }],
  [ServiceNames.SuuntoApp]: [activities, sleep, { id: 'health', version: 1, resources: ['health'], cooldownGroup: 'sleep', completion: 'queued' },
    { id: 'routes', version: 1, resources: ['routes'], cooldownGroup: 'routes', completion: 'queued' }],
  [ServiceNames.COROSAPI]: [activities, { id: 'daily', version: 1, resources: ['sleep', 'health'], cooldownGroup: 'sleep', completion: 'queued' }],
  [ServiceNames.WahooAPI]: [activities],
  [ServiceNames.GoogleHealthAPI]: [activities],
} as const satisfies Record<ServiceNames, readonly HistoryCapability[]>;

export type HistoryService = keyof typeof CONNECTION_HISTORY_CAPABILITIES;

export function historyCapabilities(service: ServiceNames): readonly HistoryCapability[] {
  return CONNECTION_HISTORY_CAPABILITIES[service as HistoryService] ?? [];
}

const standardRangeOptions: readonly ConnectionHistoryRangeOption[] = [
  { value: '30_days', label: '30 days' },
  { value: '90_days', label: '90 days' },
  { value: '1_year', label: '1 year' },
  { value: '2_years', label: '2 years' },
];

/** Provider range policy shared by the connection UI and server validation. */
export const CONNECTION_HISTORY_RANGE_OPTIONS = {
  [ServiceNames.GarminAPI]: [...standardRangeOptions, { value: 'maximum', label: 'Maximum available (up to 5 years)' }],
  [ServiceNames.SuuntoApp]: [...standardRangeOptions, { value: 'maximum', label: 'All available history' }],
  [ServiceNames.COROSAPI]: [
    { value: '30_days', label: '30 days' },
    { value: '60_days', label: '60 days' },
    { value: 'maximum', label: 'Maximum available (3 months)' },
  ],
  [ServiceNames.GoogleHealthAPI]: [{ value: '30_days', label: '30 days' }],
  [ServiceNames.WahooAPI]: [...standardRangeOptions, { value: 'maximum', label: 'All available history' }],
} as const satisfies Record<ServiceNames, readonly ConnectionHistoryRangeOption[]>;

export function historyRangeOptions(service: ServiceNames): readonly ConnectionHistoryRangeOption[] {
  return CONNECTION_HISTORY_RANGE_OPTIONS[service] ?? [];
}

export function historyRangeLabel(service: ServiceNames, preset: HistoryImportRange): string {
  if (preset === 'custom') return 'Selected dates';

  return historyRangeOptions(service).find(option => option.value === preset)?.label ?? preset;
}

export type ConnectionHistoryStatus = 'queued' | 'requesting' | 'retrying' | 'requested' | 'processed' | 'skipped' | 'failed';

export interface ConnectionHistoryStepStatus {
  id: string;
  resources: readonly HistoryResource[];
  status: ConnectionHistoryStatus;
  count: number;
  message?: string;
  nextAllowedAtMs?: number;
}

export interface ConnectionHistoryStatusProjection {
  runId: string;
  rangePreset: HistoryImportRange;
  startMs: number;
  endMs: number;
  updatedAtMs: number;
  active: boolean;
  canRetry: boolean;
  steps: ConnectionHistoryStepStatus[];
}

function subtractUtcCalendarMonths(dayStart: Date, months: number): number {
  const absoluteMonth = dayStart.getUTCFullYear() * 12 + dayStart.getUTCMonth() - months;
  const year = Math.floor(absoluteMonth / 12);
  const month = absoluteMonth - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  return Date.UTC(year, month, Math.min(dayStart.getUTCDate(), lastDay));
}

export function connectionHistoryRange(
  nowMs: number,
  service: ServiceNames = ServiceNames.GarminAPI,
  preset: ConnectionHistoryRangePreset = CONNECTION_HISTORY_DEFAULT_RANGE,
): { startMs: number; endMs: number } {
  if (!Number.isFinite(nowMs) || !Number.isFinite(new Date(nowMs).getTime())) throw new Error('Invalid connection time.');
  const date = new Date(nowMs);
  const dayStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  let startMs: number;

  switch (preset) {
    case '30_days': startMs = dayStart.getTime() - 29 * 86_400_000; break;
    case '60_days': startMs = dayStart.getTime() - 59 * 86_400_000; break;
    case '90_days': startMs = dayStart.getTime() - 89 * 86_400_000; break;
    case '1_year': startMs = subtractUtcCalendarMonths(dayStart, 12); break;
    case '2_years': startMs = subtractUtcCalendarMonths(dayStart, 24); break;
    case 'maximum':
      if (service === ServiceNames.GarminAPI) startMs = subtractUtcCalendarMonths(dayStart, 60);
      else if (service === ServiceNames.COROSAPI) startMs = subtractUtcCalendarMonths(dayStart, 3);
      else if (service === ServiceNames.SuuntoApp) startMs = Date.UTC(2000, 0, 1);
      else startMs = 0;
      break;
  }

  return { startMs, endMs: Math.floor(nowMs / 1000) * 1000 };
}

export function parseImportRecentHistory(value: unknown): boolean {
  if (value === undefined) return false;

  if (typeof value !== 'boolean') throw new Error('importRecentHistory must be a boolean.');

  return value;
}

export function parseImportHistoryRange(value: unknown, service: ServiceNames): ConnectionHistoryRangePreset {
  // Clients and pending connections that predate range selection only requested 30 days.
  if (value === undefined) return '30_days';

  if (typeof value !== 'string' || !historyRangeOptions(service).some(option => option.value === value)) {
    throw new Error(`importHistoryRange is not valid for ${service}.`);
  }

  return value as ConnectionHistoryRangePreset;
}

/** Additive consent: older clients must not silently expand into route-library imports. */
export function parseImportRouteHistory(value: unknown, service: ServiceNames): boolean {
  if (value === undefined) return false;

  if (typeof value !== 'boolean' || (value && service !== ServiceNames.SuuntoApp)) {
    throw new Error('importRouteHistory is only supported for Suunto and must be a boolean.');
  }

  return value;
}

/** Active data work only. A submitted Garmin request does not prove either pending delivery or completed ingestion. */
export function hasActiveDataHistoryImport(value: unknown, connectionState?: unknown): boolean {
  if (connectionState === null || connectionState === SERVICE_CONNECTION_STATES.DisconnectPending
    || connectionState === SERVICE_CONNECTION_STATES.ReconnectRequired) return false;

  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const history = value as Record<string, unknown>;

  if (history.active !== true) return false;

  // An active checkpoint with unreadable steps cannot establish that only routes remain.
  if (!Array.isArray(history.steps) || !history.steps.length) return true;

  return history.steps.some((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    const step = value as Record<string, unknown>;

    if (typeof step.status !== 'string') return true;

    if (!['queued', 'requesting', 'retrying'].includes(step.status)) return false;

    return !Array.isArray(step.resources) || !step.resources.length
      || step.resources.some(resource => resource !== 'routes');
  });
}
