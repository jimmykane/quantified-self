import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  createAssistantQuota,
  normalizeUsageDocRole,
  type AssistantQuotaApi,
  type AssistantQuotaDependencies,
} from './quota';
import { ASSISTANT_REQUEST_LIMITS } from '../../../shared/limits';
import { ASSISTANT_QUOTA_POLICY_PATH } from './quota-policy';

let quotaSubject = createAssistantQuota();

function setAssistantQuotaDependenciesForTesting(
  dependencies: Partial<AssistantQuotaDependencies> = {},
): void {
  quotaSubject = createAssistantQuota(dependencies);
}

async function withAssistantQuotaDependenciesForTesting<T>(
  dependencies: Partial<AssistantQuotaDependencies>,
  run: () => Promise<T> | T,
): Promise<T> {
  const previousSubject = quotaSubject;
  quotaSubject = createAssistantQuota(dependencies);

  try {
    return await run();
  } finally {
    quotaSubject = previousSubject;
  }
}

function getAssistantQuotaStatus(
  ...args: Parameters<AssistantQuotaApi['getAssistantQuotaStatus']>
): ReturnType<AssistantQuotaApi['getAssistantQuotaStatus']> {
  return quotaSubject.getAssistantQuotaStatus(...args);
}

function reserveAssistantQuotaForRequest(
  ...args: Parameters<AssistantQuotaApi['reserveAssistantQuotaForRequest']>
): ReturnType<AssistantQuotaApi['reserveAssistantQuotaForRequest']> {
  return quotaSubject.reserveAssistantQuotaForRequest(...args);
}

function finalizeAssistantQuotaReservation(
  ...args: Parameters<AssistantQuotaApi['finalizeAssistantQuotaReservation']>
): ReturnType<AssistantQuotaApi['finalizeAssistantQuotaReservation']> {
  return quotaSubject.finalizeAssistantQuotaReservation(...args);
}

function releaseAssistantQuotaReservation(
  ...args: Parameters<AssistantQuotaApi['releaseAssistantQuotaReservation']>
): ReturnType<AssistantQuotaApi['releaseAssistantQuotaReservation']> {
  return quotaSubject.releaseAssistantQuotaReservation(...args);
}

const FIXED_NOW_ISO = '2026-03-19T12:00:00.000Z';
const PERIOD_START = '2026-03-01T00:00:00.000Z';
const PERIOD_END = '2026-04-01T00:00:00.000Z';
const PERIOD_DOC_ID = 'period_1772323200000_1775001600000';
const PRO_MONTH_DOC_ID = `pro_month_${PERIOD_DOC_ID}`;
const LEGACY_PRO_LIMIT = 100;

type StoredDoc = Record<string, unknown> | undefined;

class FakeDocumentSnapshot {
  constructor(private readonly storedDoc: StoredDoc) { }

  get exists(): boolean {
    return this.storedDoc !== undefined;
  }

  data(): StoredDoc {
    return this.storedDoc;
  }
}

class FakeDocumentReference {
  constructor(
    private readonly db: FakeFirestore,
    public readonly path: string,
  ) { }

  async get(): Promise<FakeDocumentSnapshot> {
    return new FakeDocumentSnapshot(this.db.getDocument(this.path));
  }

  collection(name: string): FakeCollectionReference {
    return new FakeCollectionReference(this.db, `${this.path}/${name}`);
  }
}

class FakeCollectionReference {
  constructor(
    private readonly db: FakeFirestore,
    private readonly path: string,
  ) { }

  doc(id: string): FakeDocumentReference {
    return new FakeDocumentReference(this.db, `${this.path}/${id}`);
  }
}

class FakeTransaction {
  constructor(private readonly db: FakeFirestore) { }

  async get(docRef: FakeDocumentReference): Promise<FakeDocumentSnapshot> {
    return new FakeDocumentSnapshot(this.db.getDocument(docRef.path));
  }

  set(
    docRef: FakeDocumentReference,
    data: Record<string, unknown>,
    options?: { merge?: boolean; mergeFields?: string[] },
  ): void {
    this.db.setDocument(docRef.path, data, options?.merge === true || !!options?.mergeFields);
  }
}

class FakeFirestore {
  private readonly documents = new Map<string, Record<string, unknown>>();
  private writeCount = 0;

  collection(name: string): FakeCollectionReference {
    return new FakeCollectionReference(this, name);
  }

  doc(path: string): FakeDocumentReference {
    return new FakeDocumentReference(this, path);
  }

  async runTransaction<T>(
    updateFunction: (transaction: FakeTransaction) => Promise<T>,
  ): Promise<T> {
    return updateFunction(new FakeTransaction(this));
  }

  seedDocument(path: string, data: Record<string, unknown>): void {
    this.documents.set(path, { ...data });
  }

  getDocument(path: string): StoredDoc {
    return this.documents.get(path);
  }

  getWriteCount(): number {
    return this.writeCount;
  }

  setDocument(path: string, data: Record<string, unknown>, merge: boolean): void {
    const previous = this.documents.get(path);
    this.writeCount += 1;
    this.documents.set(path, merge ? { ...(previous ?? {}), ...data } : { ...data });
  }
}

function buildUsageDoc(overrides: { successfulRequestCount?: number; reservationMap?: Record<string, number> } = {}) {
  return {
    version: 1,
    role: 'pro',
    limit: LEGACY_PRO_LIMIT,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    periodKind: 'subscription',
    successfulRequestCount: 0,
    reservationMap: {},
    ...overrides,
  };
}

describe('Assistant quota', () => {
  let fakeDb: FakeFirestore;
  let reservationCounter: number;
  let baseDependencies: Partial<AssistantQuotaDependencies>;

  beforeEach(() => {
    fakeDb = new FakeFirestore();
    fakeDb.seedDocument('users/user-1', {});
    fakeDb.seedDocument('users/user-2', {});
    reservationCounter = 0;

    baseDependencies = {
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => {
        reservationCounter += 1;

        return `reservation-${reservationCounter}`;
      },
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'pro' }),
      isGracePeriodActive: (gracePeriodUntil?: number) => Boolean(gracePeriodUntil && gracePeriodUntil > Date.parse(FIXED_NOW_ISO)),
      getActiveSubscriptionPeriod: async () => ({
        role: 'pro',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
      getLatestPaidSubscriptionPeriod: async () => ({
        role: 'pro',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
    };
    setAssistantQuotaDependenciesForTesting(baseDependencies);
  });

  afterEach(() => {
    setAssistantQuotaDependenciesForTesting();
    vi.restoreAllMocks();
  });

  it('defaults malformed usage doc roles to free', () => {
    expect(normalizeUsageDocRole('free')).toBe('free');
    expect(normalizeUsageDocRole('basic')).toBe('basic');
    expect(normalizeUsageDocRole('pro')).toBe('pro');
    expect(normalizeUsageDocRole(undefined)).toBe('free');
    expect(normalizeUsageDocRole('enterprise')).toBe('free');
    expect(normalizeUsageDocRole({ role: 'pro' })).toBe('free');
  });

  it('increments quota only after a successful Genkit finalization', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const finalizedStatus = await finalizeAssistantQuotaReservation(reservation);
    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(reservation.periodDocId).toBe(PERIOD_DOC_ID);
    expect(finalizedStatus.successfulRequestCount).toBe(1);
    expect(finalizedStatus.activeRequestCount).toBe(0);
    expect(finalizedStatus.remainingCount).toBe(99);
    expect(quotaStatus.successfulRequestCount).toBe(1);
    expect(quotaStatus.remainingCount).toBe(99);
  });

  it('holds an allowance slot without charging it and ignores an expired hold', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
      successfulRequestCount: 0,
      activeRequestCount: 1,
      remainingCount: 99,
    });
    fakeDb.seedDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`, buildUsageDoc({
      reservationMap: { [reservation.reservationID]: Date.parse(FIXED_NOW_ISO) - 1 },
    }));
    expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
      successfulRequestCount: 0,
      activeRequestCount: 0,
      remainingCount: 100,
    });
  });

  it('does not consume quota twice when a reservation is finalized again', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');

    await finalizeAssistantQuotaReservation(reservation);
    await expect(finalizeAssistantQuotaReservation(reservation))
      .rejects.toMatchObject<HttpsError>({ code: 'unavailable' });

    const storedDoc = fakeDb.getDocument(
      `users/user-1/assistantUsage/${reservation.periodDocId}`,
    );

    expect(storedDoc?.successfulRequestCount).toBe(1);
    expect(storedDoc?.reservationMap).toEqual({});
  });

  it('does not consume quota after a reservation expires', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const usagePath = `users/user-1/assistantUsage/${reservation.periodDocId}`;
    fakeDb.seedDocument(usagePath, {
      ...fakeDb.getDocument(usagePath),
      reservationMap: {
        [reservation.reservationID]: Date.parse('2026-03-19T11:59:59.999Z'),
      },
    });

    await expect(finalizeAssistantQuotaReservation(reservation))
      .rejects.toMatchObject<HttpsError>({ code: 'unavailable' });

    expect(fakeDb.getDocument(usagePath)?.successfulRequestCount).toBe(0);
  });

  it('scopes quota dependency overrides and restores previous test dependencies', async () => {
    const scopedReservation = await withAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'scoped-reservation',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'pro' }),
      isGracePeriodActive: (gracePeriodUntil?: number) => Boolean(gracePeriodUntil && gracePeriodUntil > Date.parse(FIXED_NOW_ISO)),
      getActiveSubscriptionPeriod: async () => ({
        role: 'pro',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
      getLatestPaidSubscriptionPeriod: async () => ({
        role: 'pro',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
    }, async () => reserveAssistantQuotaForRequest('user-1'));

    const restoredReservation = await reserveAssistantQuotaForRequest('user-2');

    expect(scopedReservation.reservationID).toBe('scoped-reservation');
    expect(restoredReservation.reservationID).toBe('reservation-1');
  });

  it('stores usage timestamps without depending on admin.firestore.FieldValue', async () => {
    const originalFieldValue = (admin.firestore as typeof admin.firestore & { FieldValue?: unknown }).FieldValue;
    (admin.firestore as typeof admin.firestore & { FieldValue?: unknown }).FieldValue = undefined;

    try {
      const reservation = await reserveAssistantQuotaForRequest('user-1');
      const storedDoc = fakeDb.getDocument(`users/user-1/assistantUsage/${reservation.periodDocId}`);

      expect(storedDoc?.updatedAt).toBe(FIXED_NOW_ISO);
    } finally {
      (admin.firestore as typeof admin.firestore & { FieldValue?: unknown }).FieldValue = originalFieldValue;
    }
  });

  it('releases fallback reservations without consuming quota', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const releasedStatus = await releaseAssistantQuotaReservation(reservation);
    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(releasedStatus.successfulRequestCount).toBe(0);
    expect(releasedStatus.activeRequestCount).toBe(0);
    expect(releasedStatus.remainingCount).toBe(LEGACY_PRO_LIMIT);
    expect(quotaStatus.successfulRequestCount).toBe(0);
    expect(quotaStatus.remainingCount).toBe(LEGACY_PRO_LIMIT);
  });

  it('treats release as an idempotent no-op once a reservation is gone', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    await releaseAssistantQuotaReservation(reservation);
    const writesAfterFirstRelease = fakeDb.getWriteCount();

    const releasedAgain = await releaseAssistantQuotaReservation(reservation);

    expect(releasedAgain.successfulRequestCount).toBe(0);
    expect(releasedAgain.activeRequestCount).toBe(0);
    expect(fakeDb.getWriteCount()).toBe(writesAfterFirstRelease);
  });

  it('blocks both new reservations and finalization when an account becomes a demo', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const writes = fakeDb.getWriteCount();
    fakeDb.seedDocument('users/user-1', { demoAccount: { state: 'ready' } });

    await expect(reserveAssistantQuotaForRequest('user-1'))
      .rejects.toMatchObject<HttpsError>({ code: 'permission-denied' });
    await expect(finalizeAssistantQuotaReservation(reservation))
      .rejects.toMatchObject<HttpsError>({ code: 'permission-denied' });
    expect(fakeDb.getWriteCount()).toBe(writes);
  });

  it('does not create or update quota state after account deletion starts', async () => {
    fakeDb.seedDocument('userDeletionTombstones/user-1', {
      expireAt: new Date('2026-03-20T12:00:00.000Z'),
    });

    await expect(reserveAssistantQuotaForRequest('user-1'))
      .rejects.toMatchObject<HttpsError>({ code: 'permission-denied' });
    expect(fakeDb.getDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`))
      .toBeUndefined();
    expect(fakeDb.getWriteCount()).toBe(0);
  });

  it('does not finalize or release an existing reservation after deletion starts', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const usagePath = `users/user-1/assistantUsage/${PERIOD_DOC_ID}`;
    const storedBeforeDeletion = fakeDb.getDocument(usagePath);
    const writesBeforeDeletion = fakeDb.getWriteCount();
    fakeDb.seedDocument('userDeletionTombstones/user-1', {
      expireAt: new Date('2026-03-20T12:00:00.000Z'),
    });

    await expect(finalizeAssistantQuotaReservation(reservation))
      .rejects.toMatchObject<HttpsError>({ code: 'permission-denied' });
    await expect(releaseAssistantQuotaReservation(reservation))
      .rejects.toMatchObject<HttpsError>({ code: 'permission-denied' });
    expect(fakeDb.getDocument(usagePath)).toEqual(storedBeforeDeletion);
    expect(fakeDb.getWriteCount()).toBe(writesBeforeDeletion);
  });

  it('finalizes an existing reservation even if the user becomes ineligible afterward', async () => {
    const reservation = await reserveAssistantQuotaForRequest('user-1');

    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-2',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    const finalizedStatus = await finalizeAssistantQuotaReservation(reservation);
    const storedDoc = fakeDb.getDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`);

    expect(finalizedStatus.successfulRequestCount).toBe(1);
    expect(finalizedStatus.activeRequestCount).toBe(0);
    expect(finalizedStatus.limit).toBe(LEGACY_PRO_LIMIT);
    expect(storedDoc?.successfulRequestCount).toBe(1);
    expect(storedDoc?.reservationMap).toEqual({});
  });

  it('pins grace users to the last paid pro period when there is no active subscription', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'free', gracePeriodUntil: Date.parse('2026-03-25T00:00:00.000Z') }),
      isGracePeriodActive: (gracePeriodUntil?: number) => Boolean(gracePeriodUntil && gracePeriodUntil > Date.parse(FIXED_NOW_ISO)),
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => ({
        role: 'pro',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus.isEligible).toBe(true);
    expect(quotaStatus.periodKind).toBe('grace_hold');
    expect(quotaStatus.resetMode).toBe('next_successful_payment');
    expect(quotaStatus.periodStart).toBe(PERIOD_START);
    expect(quotaStatus.periodEnd).toBe(PERIOD_END);
  });

  it('pins grace users to the last paid basic period and limit when there is no active subscription', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'free', gracePeriodUntil: Date.parse('2026-03-25T00:00:00.000Z') }),
      isGracePeriodActive: (gracePeriodUntil?: number) => Boolean(gracePeriodUntil && gracePeriodUntil > Date.parse(FIXED_NOW_ISO)),
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => ({
        role: 'basic',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus.role).toBe('free');
    expect(quotaStatus.limit).toBe(50);
    expect(quotaStatus.remainingCount).toBe(50);
    expect(quotaStatus.periodKind).toBe('grace_hold');
    expect(quotaStatus.resetMode).toBe('next_successful_payment');
  });

  it('prunes expired reservations before computing availability', async () => {
    fakeDb.seedDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`, buildUsageDoc({
      successfulRequestCount: 5,
      reservationMap: {
        expired: Date.parse('2026-03-19T11:00:00.000Z'),
      },
    }));

    const quotaStatus = await getAssistantQuotaStatus('user-1');
    const storedDoc = fakeDb.getDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`);

    expect(quotaStatus.successfulRequestCount).toBe(5);
    expect(quotaStatus.activeRequestCount).toBe(0);
    expect(quotaStatus.remainingCount).toBe(95);
    expect(storedDoc?.reservationMap).toEqual({
      expired: Date.parse('2026-03-19T11:00:00.000Z'),
    });
    expect(fakeDb.getWriteCount()).toBe(0);
  });

  it('does not write usage documents when quota status is fetched', async () => {
    fakeDb.seedDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`, buildUsageDoc({
      successfulRequestCount: 12,
      reservationMap: {
        active: Date.parse('2026-03-19T12:05:00.000Z'),
      },
    }));

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus.successfulRequestCount).toBe(12);
    expect(quotaStatus.activeRequestCount).toBe(1);
    expect(quotaStatus.remainingCount).toBe(87);
    expect(fakeDb.getWriteCount()).toBe(0);
  });

  it('caps concurrent reservations at the configured limit', async () => {
    fakeDb.seedDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`, buildUsageDoc({
      successfulRequestCount: 99,
    }));

    const firstReservation = await reserveAssistantQuotaForRequest('user-1');

    await expect(reserveAssistantQuotaForRequest('user-1')).rejects.toMatchObject<HttpsError>({
      code: 'resource-exhausted',
    });

    expect(firstReservation.reservationID).toBe('reservation-1');
  });

  it('resolves the quota window only once when reserving quota', async () => {
    const getUserRoleAndGracePeriod = vi.fn(async () => ({ role: 'pro' as const }));

    const getActiveSubscriptionPeriod = vi.fn(async () => ({
      role: 'pro' as const,
      startDate: PERIOD_START,
      endDate: PERIOD_END,
    }));

    const getLatestPaidSubscriptionPeriod = vi.fn(async () => ({
      role: 'pro' as const,
      startDate: PERIOD_START,
      endDate: PERIOD_END,
    }));

    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod,
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod,
      getLatestPaidSubscriptionPeriod,
    });

    const reservation = await reserveAssistantQuotaForRequest('user-1');

    expect(reservation.periodDocId).toBe(PERIOD_DOC_ID);
    expect(getUserRoleAndGracePeriod).toHaveBeenCalledTimes(1);
    expect(getActiveSubscriptionPeriod).toHaveBeenCalledTimes(1);
    expect(getLatestPaidSubscriptionPeriod).not.toHaveBeenCalled();
  });

  it('settles a reservation from before activation without charging the new Pro month', async () => {
    const old = await reserveAssistantQuotaForRequest('user-1');
    expect(old.periodDocId).toBe(PERIOD_DOC_ID);
    fakeDb.seedDocument(ASSISTANT_QUOTA_POLICY_PATH, { monthlyProStartsAt: new Date(FIXED_NOW_ISO) });
    expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 200 });
    await finalizeAssistantQuotaReservation(old);
    expect(fakeDb.getDocument(`users/user-1/assistantUsage/${PERIOD_DOC_ID}`)?.successfulRequestCount).toBe(1);
    expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ successfulRequestCount: 0, remainingCount: 200 });
  });

  it('ignores a stale active Basic period and uses the Starter allowance', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'basic' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => ({
        role: 'basic',
        startDate: PERIOD_START,
        endDate: PERIOD_END,
      }),
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus.role).toBe('free');
    expect(quotaStatus.limit).toBe(ASSISTANT_REQUEST_LIMITS.free);
    expect(quotaStatus.remainingCount).toBe(ASSISTANT_REQUEST_LIMITS.free);
    expect(quotaStatus.isEligible).toBe(true);
    expect(quotaStatus.periodKind).toBe('calendar_month');
  });

  it('keeps the legacy complimentary allowance until launch', async () => {
    const expires = new Date(Date.parse(FIXED_NOW_ISO) + 60_000);
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'pro', complimentaryProUntil: expires.getTime() }),
      getActiveSubscriptionPeriod: async () => null,
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');
    expect(quotaStatus).toMatchObject({
      role: 'pro', isEligible: true, limit: LEGACY_PRO_LIMIT,
      periodKind: 'calendar_month', periodStart: PERIOD_START, periodEnd: expires.toISOString(),
    });
  });

  it('returns an eligible calendar-month quota for free users without a billing period', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus).toEqual({
      role: 'free',
      limit: ASSISTANT_REQUEST_LIMITS.free,
      successfulRequestCount: 0,
      activeRequestCount: 0,
      remainingCount: ASSISTANT_REQUEST_LIMITS.free,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      periodKind: 'calendar_month',
      resetMode: 'date',
      isEligible: true,
      blockedReason: null,
    });
  });

  it('reserves and finalizes free user quota in the calendar-month window', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    const reservation = await reserveAssistantQuotaForRequest('user-1');
    const finalizedStatus = await finalizeAssistantQuotaReservation(reservation);

    expect(reservation).toMatchObject({
      role: 'free',
      limit: ASSISTANT_REQUEST_LIMITS.free,
      periodDocId: PERIOD_DOC_ID,
      periodKind: 'calendar_month',
      resetMode: 'date',
      isEligible: true,
    });
    expect(finalizedStatus.successfulRequestCount).toBe(1);
    expect(finalizedStatus.remainingCount).toBe(ASSISTANT_REQUEST_LIMITS.free - 1);
  });

  it('returns an ineligible status for paid users when no billing window can be resolved', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'pro' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    const quotaStatus = await getAssistantQuotaStatus('user-1');

    expect(quotaStatus).toEqual({
      role: 'pro',
      limit: LEGACY_PRO_LIMIT,
      successfulRequestCount: 0,
      activeRequestCount: 0,
      remainingCount: 0,
      periodStart: null,
      periodEnd: null,
      periodKind: 'no_billing_period',
      resetMode: 'next_successful_payment',
      isEligible: false,
      blockedReason: 'requires_pro',
    });
  });

  it('rejects reservation for paid users without a resolvable billing window before internal failures', async () => {
    setAssistantQuotaDependenciesForTesting({
      now: () => new Date(FIXED_NOW_ISO),
      createReservationId: () => 'reservation-1',
      db: () => fakeDb as unknown as FirebaseFirestore.Firestore,
      getUserRoleAndGracePeriod: async () => ({ role: 'pro' }),
      isGracePeriodActive: () => false,
      getActiveSubscriptionPeriod: async () => null,
      getLatestPaidSubscriptionPeriod: async () => null,
    });

    await expect(reserveAssistantQuotaForRequest('user-1')).rejects.toMatchObject<HttpsError>({
      code: 'permission-denied',
      message: 'Assistant is unavailable for this account.',
    });
  });

  describe('monthly Pro allowance', () => {
    let now: Date;
    let roleContext: Awaited<ReturnType<AssistantQuotaDependencies['getUserRoleAndGracePeriod']>>;
    let activePeriod: Awaited<ReturnType<AssistantQuotaDependencies['getActiveSubscriptionPeriod']>>;
    let latestPeriod: Awaited<ReturnType<AssistantQuotaDependencies['getLatestPaidSubscriptionPeriod']>>;
    const annualPeriod = { role: 'pro' as const, startDate: '2025-08-15T00:00:00.000Z', endDate: '2026-08-15T00:00:00.000Z' };

    beforeEach(() => {
      now = new Date(FIXED_NOW_ISO);
      roleContext = { role: 'pro' };
      activePeriod = annualPeriod;
      latestPeriod = annualPeriod;
      fakeDb.seedDocument(ASSISTANT_QUOTA_POLICY_PATH, { monthlyProStartsAt: new Date('2026-03-10T00:00:00.000Z') });
      setAssistantQuotaDependenciesForTesting({
        ...baseDependencies,
        now: () => now,
        createReservationId: () => `reservation-${++reservationCounter}`,
        getUserRoleAndGracePeriod: async () => roleContext,
        isGracePeriodActive: until => !!until && until > now.getTime(),
        getActiveSubscriptionPeriod: async () => activePeriod,
        getLatestPaidSubscriptionPeriod: async () => latestPeriod,
      });
    });

    it('grants a fresh monthly allowance to both monthly and annual paid members without rewriting old usage', async () => {
      const annualPath = `users/user-1/assistantUsage/period_${Date.parse(annualPeriod.startDate)}_${Date.parse(annualPeriod.endDate)}`;
      const oldAnnualLedger = buildUsageDoc({ successfulRequestCount: 100 });
      const oldMonthlyLedger = buildUsageDoc({ successfulRequestCount: 94 });
      const oldMonthlyPath = `users/user-2/assistantUsage/${PERIOD_DOC_ID}`;
      fakeDb.seedDocument(annualPath, oldAnnualLedger);
      fakeDb.seedDocument(oldMonthlyPath, oldMonthlyLedger);
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
        limit: 200, remainingCount: 200, periodKind: 'calendar_month', periodStart: PERIOD_START, periodEnd: PERIOD_END,
      });
      activePeriod = { role: 'pro', startDate: PERIOD_START, endDate: PERIOD_END };
      expect(await getAssistantQuotaStatus('user-2')).toMatchObject({ limit: 200, remainingCount: 200 });
      expect((await reserveAssistantQuotaForRequest('user-2')).periodDocId).toBe(PRO_MONTH_DOC_ID);
      expect(fakeDb.getDocument(annualPath)).toEqual(oldAnnualLedger);
      expect(fakeDb.getDocument(oldMonthlyPath)).toEqual(oldMonthlyLedger);
    });

    it('uses the same balance for paid Pro, a complimentary grant, and subscription renewal', async () => {
      const reservation = await reserveAssistantQuotaForRequest('user-1');
      expect(reservation.periodDocId).toBe(PRO_MONTH_DOC_ID);
      await finalizeAssistantQuotaReservation(reservation);
      activePeriod = null;
      roleContext = { role: 'pro', complimentaryProUntil: Date.parse('2026-03-25T00:00:00Z') };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 199, periodEnd: '2026-03-25T00:00:00.000Z' });
      roleContext.complimentaryProUntil = Date.parse('2026-04-15T00:00:00Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 199, periodEnd: PERIOD_END });
      activePeriod = { role: 'pro', startDate: '2026-03-19T00:00:00.000Z', endDate: '2026-04-19T00:00:00.000Z' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 199 });
    });

    it('keeps Starter and Pro balances independent through repeated tier changes', async () => {
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      activePeriod = null;
      roleContext = { role: 'free' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ role: 'free', remainingCount: 20 });
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      activePeriod = annualPeriod;
      roleContext = { role: 'pro' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ role: 'pro', remainingCount: 199 });
      activePeriod = null;
      roleContext = { role: 'free' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ role: 'free', remainingCount: 19 });
    });

    it('renews at UTC midnight while finalization settles against the original month', async () => {
      now = new Date('2026-03-31T23:59:59.999Z');
      const reservation = await reserveAssistantQuotaForRequest('user-1');
      now = new Date('2026-04-01T00:00:00.000Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 200, periodStart: PERIOD_END });
      await finalizeAssistantQuotaReservation(reservation);
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 200 });
      expect(fakeDb.getDocument(`users/user-1/assistantUsage/${PRO_MONTH_DOC_ID}`)?.successfulRequestCount).toBe(1);
      now = new Date('2028-02-29T23:59:59.999Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ periodStart: '2028-02-01T00:00:00.000Z', periodEnd: '2028-03-01T00:00:00.000Z' });
    });

    it('keeps the final paid month frozen across renewal dates during grace, and resumes the current month on payment', async () => {
      now = new Date('2026-03-31T23:59:59.999Z');
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      // The subscription projection can advance to an unpaid period when a
      // renewal fails; it must still hold the previous month's balance.
      latestPeriod = { role: 'pro', startDate: PERIOD_END, endDate: '2026-05-01T00:00:00.000Z' };
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-05-01T00:00:00.000Z') };
      now = new Date(PERIOD_END);
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
        remainingCount: 199, periodKind: 'grace_hold', resetMode: 'next_successful_payment', periodStart: PERIOD_START, periodEnd: PERIOD_END,
      });
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 198 });
      activePeriod = annualPeriod;
      roleContext = { role: 'pro' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 200, periodStart: PERIOD_END });
    });

    it('holds the allowance from the recorded downgrade when the scheduled grace deadline differs', async () => {
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-05-15T00:00:00.000Z') };
      fakeDb.seedDocument('users/user-1/system/status', {
        lastDowngradedAt: new Date('2026-03-20T00:00:00.000Z'),
      });
      now = new Date('2026-03-20T00:00:00.000Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
        remainingCount: 199, periodStart: PERIOD_START, periodKind: 'grace_hold',
      });
      now = new Date('2026-04-20T00:00:00.000Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({
        remainingCount: 199, periodStart: PERIOD_START, periodKind: 'grace_hold',
      });
    });

    it('resumes the same Pro month after payment in grace and returns to Starter after grace expiry', async () => {
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      now = new Date('2026-03-20T00:00:00.000Z');
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-04-19T00:00:00Z') };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 199, periodKind: 'grace_hold' });
      activePeriod = annualPeriod;
      roleContext = { role: 'pro' };
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 199, periodKind: 'calendar_month' });
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-04-19T00:00:00Z') };
      now = new Date('2026-04-19T00:00:00.000Z');
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ role: 'free', remainingCount: 20, periodStart: PERIOD_END });
    });

    it('retains the old paid window and limit for a grace period that began before activation', async () => {
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-04-03T00:00:00.000Z') };
      const path = `users/user-1/assistantUsage/period_${Date.parse(annualPeriod.startDate)}_${Date.parse(annualPeriod.endDate)}`;
      fakeDb.seedDocument(path, buildUsageDoc({ successfulRequestCount: 80 }));
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ limit: 100, remainingCount: 20, periodKind: 'grace_hold' });
    });

    it('preserves the legacy allowance when its recorded grace transition preceded activation', async () => {
      activePeriod = null;
      roleContext = { role: 'free', gracePeriodUntil: Date.parse('2026-04-19T00:00:00.000Z') };
      fakeDb.seedDocument('users/user-1/system/status', {
        lastDowngradedAt: new Date('2026-03-05T00:00:00.000Z'),
      });
      const path = `users/user-1/assistantUsage/period_${Date.parse(annualPeriod.startDate)}_${Date.parse(annualPeriod.endDate)}`;
      fakeDb.seedDocument(path, buildUsageDoc({ successfulRequestCount: 80 }));
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ limit: 100, remainingCount: 20, periodKind: 'grace_hold' });
    });

    it('holds the monthly limit through concurrent slots and releases an unused reservation', async () => {
      fakeDb.seedDocument(`users/user-1/assistantUsage/${PRO_MONTH_DOC_ID}`, buildUsageDoc({ successfulRequestCount: 199 }));
      const reservation = await reserveAssistantQuotaForRequest('user-1');
      await expect(reserveAssistantQuotaForRequest('user-1')).rejects.toMatchObject({ code: 'resource-exhausted' });
      expect(await releaseAssistantQuotaReservation(reservation)).toMatchObject({ remainingCount: 1 });
      await finalizeAssistantQuotaReservation(await reserveAssistantQuotaForRequest('user-1'));
      expect(await getAssistantQuotaStatus('user-1')).toMatchObject({ remainingCount: 0, blockedReason: 'limit_reached' });
    });

    it('does not open a new quota when the activation marker is malformed', async () => {
      fakeDb.seedDocument(ASSISTANT_QUOTA_POLICY_PATH, { monthlyProStartsAt: 'invalid' });
      await expect(reserveAssistantQuotaForRequest('user-1')).rejects.toMatchObject({ code: 'unavailable' });
      expect(fakeDb.getWriteCount()).toBe(0);
    });
  });
});
