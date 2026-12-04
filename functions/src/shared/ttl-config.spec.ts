import { describe, it, expect, vi } from 'vitest';
import { getExpireAtTimestamp, manualReconciliationRetention, missingQueueExpiryFields, TTL_CONFIG } from './ttl-config';

const { mockFromDate } = vi.hoisted(() => ({
    mockFromDate: vi.fn((date: Date) => ({
        toDate: () => date,
        toMillis: () => date.getTime()
    }))
}));

vi.mock('firebase-admin', () => ({
    firestore: vi.fn()
}));

vi.mock('firebase-admin/firestore', () => ({
    Timestamp: {
        fromDate: mockFromDate
    }
}));

describe('TTL Configuration', () => {
    it('should have correct configuration values', () => {
        expect(TTL_CONFIG.MAIL_IN_DAYS).toBe(90);
        expect(TTL_CONFIG.QUEUE_ITEM_IN_DAYS).toBe(7);
        expect(TTL_CONFIG.EVENT_MERGE_OPERATION_IN_DAYS).toBe(7);
        expect(TTL_CONFIG.PENDING_DISCONNECT_QUEUE_ITEM_IN_DAYS).toBe(35);
        expect(TTL_CONFIG.SPORTS_LIB_REPARSE_JOBS_IN_DAYS).toBe(30);
        expect(TTL_CONFIG.ASSISTANT_CONVERSATIONS_IN_DAYS).toBe(7);
        expect(TTL_CONFIG.ACTIVITY_SYNC_OUTBOUND_FINGERPRINT_IN_DAYS).toBe(120);
    });

    it('expires the reconciliation guard 30 days after entering review', () => {
        const now = 1_800_000_000_000;
        const fields = manualReconciliationRetention(now);
        expect(fields.manualReconciliationRequiredAt).toBe(now);
        expect(fields.expireAt.toMillis()).toBe(now + 30 * 86_400_000);
    });

    describe('getExpireAtTimestamp', () => {
        it('should return a timestamp for the future based on days provided', () => {
            const now = 1672531200000; // 2023-01-01T00:00:00.000Z
            vi.useFakeTimers();
            vi.setSystemTime(now);

            mockFromDate.mockClear();
            const days = 10;
            const expectedTime = now + (days * 24 * 60 * 60 * 1000);

            const timestamp = getExpireAtTimestamp(days);

            expect(timestamp.toMillis()).toBe(expectedTime);
            expect(mockFromDate).toHaveBeenCalledOnce();

            vi.useRealTimers();
        });

        it('should correctly calculate MAIL expiration', () => {
            const now = Date.now();
            vi.useFakeTimers();
            vi.setSystemTime(now);

            const timestamp = getExpireAtTimestamp(TTL_CONFIG.MAIL_IN_DAYS);
            const expectedTime = now + (90 * 24 * 60 * 60 * 1000);

            expect(timestamp.toMillis()).toBe(expectedTime);

            vi.useRealTimers();
        });

        it('uses the modular Timestamp export when firebase-admin has no legacy statics', () => {
            const now = 1672531200000; // 2023-01-01T00:00:00.000Z
            vi.useFakeTimers();
            vi.setSystemTime(now);
            mockFromDate.mockClear();

            const days = 1;
            const expectedTime = now + (days * 24 * 60 * 60 * 1000);
            const timestamp = getExpireAtTimestamp(days);

            expect(timestamp.toMillis()).toBe(expectedTime);
            expect(mockFromDate).toHaveBeenCalledOnce();
            vi.useRealTimers();
        });
    });
});

describe('missingQueueExpiryFields', () => {
    it('preserves a stored timestamp and repairs legacy timestamp maps', () => {
        const timestamp = getExpireAtTimestamp(7);
        expect(missingQueueExpiryFields(timestamp, 7)).toEqual({});
        expect(missingQueueExpiryFields(timestamp.toDate(), 7)).toEqual({});
        const legacyMap = { _seconds: 1, _nanoseconds: 0 } as unknown as typeof timestamp;
        expect(missingQueueExpiryFields(legacyMap, 7).expireAt?.toMillis()).toBeGreaterThan(Date.now());
    });
});
