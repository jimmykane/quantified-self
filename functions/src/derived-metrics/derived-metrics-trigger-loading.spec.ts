import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lazy = vi.hoisted(() => ({ loaded: vi.fn(), handle: vi.fn().mockResolvedValue(undefined),
    guard: vi.fn().mockResolvedValue({ shouldSkip: true, userExists: false, deletionInProgress: true }) }));

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_options: unknown, handler: unknown) => handler }));

vi.mock('../shared/user-deletion-guard', () => ({ getUserDeletionGuardState: lazy.guard }));

let triggers: typeof import('./derived-metrics.trigger');

beforeEach(async () => {
    vi.resetModules();
    lazy.loaded.mockClear();
    lazy.handle.mockReset().mockResolvedValue(undefined);
    lazy.guard.mockReset().mockResolvedValue({ shouldSkip: true, userExists: false, deletionInProgress: true });
    vi.doMock('./derived-metrics-source-handler', () => {
        lazy.loaded();
        return { handleDerivedMetricsSourceWrite: lazy.handle };
    });
    triggers = await import('./derived-metrics.trigger');
});

afterEach(() => vi.useRealTimers());

const write = (before: unknown, after: unknown) => ({ params: { uid: 'owner', eventId: 'workout' }, data: {
    before: { exists: before !== undefined, data: () => before },
    after: { exists: after !== undefined, data: () => after },
} });

const healthWrite = (id: string, source = 'firestore-source') => ({
    ...write(undefined, { metricIds: ['body_weight'] }), id, source,
    params: { uid: 'owner', sourceRecordId: 'health-record' },
});

type SourceTrigger = typeof triggers.onDashboardDerivedMetricsHealthWrite | typeof triggers.onDashboardDerivedMetricsEventWrite;

type HealthWriteFixture = ReturnType<typeof healthWrite>;

type FixtureTrigger = SourceTrigger & ((input: HealthWriteFixture) => Promise<void>);

function invokeTrigger(trigger: SourceTrigger, event: HealthWriteFixture): Promise<void> {
    // SAFETY: The Firestore test fixture exposes the raw handler, which accepts this event fixture.
    return (trigger as FixtureTrigger)(event);
}

describe('lazy derived source triggers', () => {
    it('skips an exact successful Health event redelivered five minutes later', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);

        const event = healthWrite('health-write');
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        vi.setSystemTime(5 * 60_000);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);

        expect(lazy.handle).toHaveBeenCalledExactlyOnceWith(event, 'health');

        const newWrite = healthWrite('new-write');
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, newWrite);
        expect(lazy.handle).toHaveBeenCalledTimes(2);
        expect(lazy.handle).toHaveBeenLastCalledWith(newWrite, 'health');
    });

    it('expires successful event IDs after fifteen minutes without extending on hits', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);

        const event = healthWrite('expiring-write');
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        vi.setSystemTime(15 * 60_000 - 1);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        expect(lazy.handle).toHaveBeenCalledOnce();

        vi.setSystemTime(15 * 60_000);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        expect(lazy.handle).toHaveBeenCalledTimes(2);
    });

    it('does not remember an unsuccessful delivery', async () => {
        const event = healthWrite('retryable-write');
        const failure = new Error('task enqueue unavailable');

        lazy.handle.mockRejectedValueOnce(failure);
        await expect(invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event)).rejects.toBe(failure);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);

        expect(lazy.handle).toHaveBeenCalledTimes(2);
    });

    it('does not conflate an event ID across sources or trigger kinds', async () => {
        const event = healthWrite('source-scoped');
        const otherSource = healthWrite('source-scoped', 'other-firestore-source');

        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, event);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, otherSource);
        await invokeTrigger(triggers.onDashboardDerivedMetricsEventWrite, event);

        expect(lazy.handle).toHaveBeenCalledTimes(3);
        expect(lazy.handle).toHaveBeenLastCalledWith(event, 'event');
    });

    it('limits retained event IDs to 1024 and safely rehandles an evicted delivery', async () => {
        const first = healthWrite('event-0');

        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, first);

        for (let index = 1; index <= 1024; index++) {
            await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, healthWrite(`event-${index}`));
        }

        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, healthWrite('event-1024'));
        expect(lazy.handle).toHaveBeenCalledTimes(1025);
        await invokeTrigger(triggers.onDashboardDerivedMetricsHealthWrite, first);
        expect(lazy.handle).toHaveBeenCalledTimes(1026);
    });

    it('does not load the handler for empty, irrelevant or preparation-only deliveries', async () => {
        await (triggers.onDashboardDerivedMetricsEventWrite as unknown as (event: unknown) => Promise<void>)({ params: {} });
        await (triggers.onDashboardDerivedMetricsEventWrite as unknown as (event: unknown) => Promise<void>)(write(undefined, undefined));
        await (triggers.onDashboardDerivedMetricsEventWrite as unknown as (event: unknown) => Promise<void>)(write({ stats: { Distance: 100 } },
            { stats: { Distance: 100 }, updatedAt: 2 }));
        await (triggers.onTrainingLoadMetadataWrite as unknown as (event: unknown) => Promise<void>)(write(undefined, { sourceWritePending: true, controls: {} }));
        const saved = { version: 1, excluded: false, controls: {}, legs: {}, sourceRevision: 2, loadRevision: 2 };
        await (triggers.onTrainingLoadMetadataWrite as unknown as (event: unknown) => Promise<void>)(write(saved, { ...saved, sourceWritePending: true, revision: 8 }));
        await (triggers.onDashboardDerivedMetricsHealthWrite as unknown as (event: unknown) => Promise<void>)(write(undefined, { metricIds: ['steps'] }));
        await (triggers.onDashboardDerivedMetricsHealthWrite as unknown as (event: unknown) => Promise<void>)(write({ metricIds: ['steps'] }, undefined));
        expect(lazy.loaded).not.toHaveBeenCalled();
        expect(lazy.handle).not.toHaveBeenCalled();
        expect(lazy.guard).not.toHaveBeenCalled();
    });

    it.each(['onDashboardDerivedMetricsEventWrite', 'onDashboardDerivedMetricsActivityWrite', 'onTrainingLoadMetadataWrite',
        'onDashboardDerivedMetricsSleepWrite', 'onDashboardDerivedMetricsHealthWrite'] as const)(
        'does not load the handler for account-cleanup deletions (%s)', async target => {
            await (triggers[target] as unknown as (event: unknown) => Promise<void>)(write({ metricIds: ['body_weight'] }, undefined));
            expect(lazy.loaded).not.toHaveBeenCalled();
            expect(lazy.handle).not.toHaveBeenCalled();
        });

    it.each(['onDashboardDerivedMetricsEventWrite', 'onDashboardDerivedMetricsActivityWrite',
        'onTrainingLoadMetadataWrite', 'onDashboardDerivedMetricsSleepWrite'] as const)(
        'skips cleanup without decoding deleted snapshots (%s)', async target => {
            const decode = vi.fn(() => { throw new Error('Deleted snapshot must not be decoded during cleanup.'); });
            await (triggers[target] as unknown as (event: unknown) => Promise<void>)({
                params: { uid: 'owner', eventId: 'workout' },
                data: { before: { exists: true, data: decode }, after: { exists: false, data: decode } },
            });
            expect(decode).not.toHaveBeenCalled();
            expect(lazy.loaded).not.toHaveBeenCalled();
            expect(lazy.handle).not.toHaveBeenCalled();
        });

    it('propagates deletion lookup failures for retry without loading the handler', async () => {
        const failure = new Error('deletion state unavailable');
        lazy.guard.mockRejectedValueOnce(failure);
        await expect((triggers.onDashboardDerivedMetricsEventWrite as unknown as (event: unknown) => Promise<void>)(write({}, undefined)))
            .rejects.toBe(failure);
        expect(lazy.loaded).not.toHaveBeenCalled();
        expect(lazy.handle).not.toHaveBeenCalled();
    });

    it('awaits lazy handling of owner edits during preparation and finalization, including failures', async () => {
        const before = { sourceWritePending: true, excluded: false, controls: {}, sourceRevision: 1 };
        const exclusion = write(before, { ...before, excluded: true });
        await (triggers.onTrainingLoadMetadataWrite as unknown as (event: unknown) => Promise<void>)(exclusion);
        expect(lazy.handle).toHaveBeenLastCalledWith(exclusion, 'training-load');
        const completed = write(before, { ...before, sourceWritePending: false, sourceRevision: 2 });
        const failure = new Error('cache unavailable');
        lazy.handle.mockRejectedValueOnce(failure);
        await expect((triggers.onTrainingLoadMetadataWrite as unknown as (event: unknown) => Promise<void>)(completed)).rejects.toBe(failure);
        expect(lazy.loaded).toHaveBeenCalledTimes(1);
        expect(lazy.handle).toHaveBeenLastCalledWith(completed, 'training-load');
    });
});
