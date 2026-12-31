const STORAGE_KEY = 'qs.android.workspace-resume';
const VERSION = 1;
const MAX_AGE_MS = 30 * 60_000;
const MAX_SNAPSHOT_LENGTH = 4096;

type WorkspaceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type PreferenceRules = Record<string, (value: unknown) => boolean>;

type ListPreferences<T extends PreferenceRules> = {
  readonly [K in keyof T]?: T[K] extends (value: unknown) => value is infer V ? V : never;
};

export type AndroidWorkspaceTarget = { detailId?: string } & (
  | { workspace: 'activities'; list?: ListPreferences<typeof activityPreferences> }
  | { workspace: 'routes'; list?: ListPreferences<typeof routePreferences> }
);

export type AndroidWorkspaceLaunch = 'cold-launcher' | 'explicit-link' | 'warm-resume' | 'unknown';

export type AndroidWorkspaceSession = Readonly<{ accountId: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeText(value: unknown, limit: number): value is string {
  if (typeof value !== 'string' || value.length > limit) return false;

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (code < 32 || code === 127) return false;
  }

  return !/\\|%[\da-f]{2}|\/\/|\bhttps?:|(?:^|\W)(?:share\/|user\/[^/]+\/(?:event|route)\/|__\/auth\/|android\/provider-return)/i.test(value)
    && !/\b(?:(?:authorization|password|api[-_ ]?key|(?:access|refresh|id)[-_ ]?token|oobcode)\s*[:=]|(?:bearer|basic)\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(value)
    && !/\b(?:(?:gh[pousr]_|github_pat_|AIza|xox[baprs]-|sk-)[\w-]{20,}|[a-fA-F0-9]{64}\b)/.test(value);
}

function filterChoices(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 24 && [...value].every(item => safeText(item, 100));
}

function localDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);

  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(`${value}T`);
}

function scrollOffset(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 10_000_000;
}

function choices<const T extends readonly string[]>(...options: T) {
  return (value: unknown): value is T[number] => typeof value === 'string' && options.includes(value);
}

const listPosition = {
  search: (value: unknown): value is string => safeText(value, 160),
  sortDirection: choices('asc', 'desc'),
  scrollTop: scrollOffset,
  scrollLeft: scrollOffset,
};

const activityPreferences = {
  ...listPosition,
  sortBy: (value: unknown): value is string => safeText(value, 100),
  pageIndex: (value: unknown): value is number => scrollOffset(value) && Number.isInteger(value),
  period: choices('month', 'week', 'calendar-week', 'quarter', 'year', 'custom', 'all'),
  anchor: localDate,
  startDate: localDate,
  endDate: localDate,
  sports: filterChoices,
  tags: filterChoices,
  merged: (value: unknown): value is boolean => typeof value === 'boolean',
  untagged: (value: unknown): value is boolean => typeof value === 'boolean',
};

const routePreferences = {
  ...listPosition,
  sortBy: choices('date', 'name', 'sourceService', 'activityTypes', 'distance', 'ascent', 'descent',
    'minGrade', 'maxGrade', 'pointCount', 'originalFilename'),
  fileType: (value: unknown): value is string => safeText(value, 32),
  activityType: (value: unknown): value is string => safeText(value, 100),
};

function projectList<T extends PreferenceRules>(value: unknown, rules: T, strict: boolean): ListPreferences<T> | null {
  if (!isRecord(value)) return null;
  const preferences: Record<string, unknown> = {};

  for (const [key, validate] of Object.entries(rules)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const preference = value[key];

    if (preference === undefined) continue;

    if (validate(preference)) preferences[key] = Array.isArray(preference) ? [...preference] : preference;
    else if (strict) return null;
  }

  return preferences as ListPreferences<T>;
}

function projectTarget(value: unknown, strict = false): AndroidWorkspaceTarget | null {
  if (!isRecord(value) || (value.workspace !== 'activities' && value.workspace !== 'routes')) return null;
  const { workspace, detailId } = value;

  if (detailId !== undefined && (typeof detailId !== 'string' || detailId.length < 1 || detailId.length > 128
    || detailId === '.' || detailId === '..' || /[^a-zA-Z0-9._~-]/.test(detailId))) return null;
  const detail = typeof detailId === 'string' ? { detailId } : {};

  if (value.list === undefined) return { workspace, ...detail };

  if (workspace === 'activities') {
    const list = projectList(value.list, activityPreferences, strict);

    if (!list) return null;

    if (list.period === 'custom') {
      if (!list.startDate || !list.endDate || list.startDate > list.endDate || list.anchor) return null;
    } else if (list.startDate || list.endDate || (list.period === 'all' && list.anchor)) return null;

    return { workspace, ...detail, list };
  }

  const list = projectList(value.list, routePreferences, strict);

  return list && { workspace, ...detail, list };
}

function parseTarget(raw: string, accountId: string, now: number): AndroidWorkspaceTarget | null {
  if (raw.length > MAX_SNAPSHOT_LENGTH) return null;

  try {
    const saved: unknown = JSON.parse(raw);

    if (!isRecord(saved) || saved.version !== VERSION || saved.accountId !== accountId
      || typeof saved.savedAt !== 'number' || !Number.isSafeInteger(saved.savedAt)) return null;
    const age = now - saved.savedAt;

    return age >= 0 && age < MAX_AGE_MS ? projectTarget(saved.target, true) : null;
  } catch {
    return null;
  }
}

function eraseSnapshot(storage: WorkspaceStorage): void {
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // If removal is unavailable but writes work, overwrite with no account or route data.
    storage.setItem(STORAGE_KEY, 'null');
  }
}

/** Local-only persistence. The caller owns native launch classification and verified account readiness. */
export class AndroidWorkspaceResume {
  private session: AndroidWorkspaceSession | null = null;
  private clearPending = false;
  private launchHandled = false;

  constructor(
    private readonly storage: () => WorkspaceStorage | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Pass null on explicit sign-out or settled sign-out, not while Auth is loading. */
  accountChanged(accountId: string | null): AndroidWorkspaceSession | null {
    if (!accountId || (this.session && this.session.accountId !== accountId)) this.clearPending = true;

    if (!accountId) this.session = null;
    else if (this.session?.accountId !== accountId) this.session = Object.freeze({ accountId });

    if (this.clearPending) {
      try {
        const storage = this.storage();

        if (storage) {
          eraseSnapshot(storage);
          this.clearPending = false;
        }
      } catch {
        // Storage is optional and its failures must not block an account transition.
      }
    }

    return this.session;
  }

  /** Carry the initiating session through to successful activation; for details also pass the matched route owner. */
  capture(session: AndroidWorkspaceSession | null, target: AndroidWorkspaceTarget, detailOwnerId?: string): boolean {
    if (!session || session !== this.session) return false;

    try {
      const { accountId } = session;
      const projectedTarget = projectTarget(target);

      if (!projectedTarget || (projectedTarget.detailId !== undefined && detailOwnerId !== accountId)) return false;
      const storage = this.storage();
      const snapshot = JSON.stringify({ version: VERSION, accountId, savedAt: this.now(), target: projectedTarget });

      if (!storage || session !== this.session || snapshot.length > MAX_SNAPSHOT_LENGTH) return false;
      storage.setItem(STORAGE_KEY, snapshot);
      this.clearPending = false;

      return true;
    } catch {
      return false;
    }
  }

  selectStartupTarget(launch: AndroidWorkspaceLaunch, accountId: string | null): AndroidWorkspaceTarget | null {
    if (this.launchHandled) return null;
    this.launchHandled = true;
    const session = this.accountChanged(accountId);

    if (!session || this.clearPending) return null;

    try {
      const storage = this.storage();

      if (!storage) return null;
      const raw = storage.getItem(STORAGE_KEY);

      if (raw === null) return null;
      const target = parseTarget(raw, session.accountId, this.now());

      // Successful navigation captures again; a failed detail must not be retried on the next launch.
      if (!target || launch === 'cold-launcher') eraseSnapshot(storage);

      return launch === 'cold-launcher' && session === this.session ? target : null;
    } catch {
      return null;
    }
  }
}
