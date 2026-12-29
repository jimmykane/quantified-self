import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CallableRequest } from 'firebase-functions/v2/https';

const {
    mockGet,
    mockLimit,
    mockOrderBy,
    mockWhere,
    mockCollection,
    mockFirestore
} = vi.hoisted(() => {
    const get = vi.fn();
    const limit = vi.fn().mockReturnValue({ get });
    const orderBy = vi.fn().mockReturnValue({ limit });
    const where = vi.fn().mockReturnValue({ orderBy });
    const collection = vi.fn().mockReturnValue({ where });
    const firestore = vi.fn().mockReturnValue({ collection });

    return {
        mockGet: get,
        mockLimit: limit,
        mockOrderBy: orderBy,
        mockWhere: where,
        mockCollection: collection,
        mockFirestore: firestore
    };
});

const {
    mockStripeInstance,
    mockCreatePreview,
    mockRetrieveSubscription,
    mockRetrieveCoupon,
} = vi.hoisted(() => {
    const createPreview = vi.fn();
    const retrieveSubscription = vi.fn();
    const retrieveCoupon = vi.fn();

    return {
        mockCreatePreview: createPreview,
        mockRetrieveSubscription: retrieveSubscription,
        mockRetrieveCoupon: retrieveCoupon,
        mockStripeInstance: {
            invoices: {
                createPreview
            },
            subscriptions: {
                retrieve: retrieveSubscription
            },
            coupons: {
                retrieve: retrieveCoupon
            }
        }
    };
});

const { callableOptions } = vi.hoisted(() => ({
    callableOptions: new Map<unknown, unknown>(),
}));

vi.mock('firebase-admin', () => ({
    firestore: mockFirestore,
    auth: () => ({})
}));

vi.mock('firebase-functions/v2/https', () => ({
    onCall: (options: unknown, handler: unknown) => {
        callableOptions.set(handler, options);
        return handler;
    },
    HttpsError: class extends Error {
        code: string;
        constructor(code: string, message: string) {
            super(message);
            this.code = code;
        }
    }
}));

vi.mock('./client', () => ({
    getStripe: vi.fn().mockResolvedValue(mockStripeInstance)
}));

import { getUpcomingRenewalAmount } from './get-upcoming-renewal-amount';

const baseRequest = {
    auth: {
        uid: 'user_123'
    },
    app: {
        appId: 'app-check-token'
    }
} as CallableRequest;

describe('getUpcomingRenewalAmount', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        mockGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'sub_123',
                    data: () => ({})
                }
            ]
        });
        (mockStripeInstance.invoices as { createPreview: typeof mockCreatePreview }).createPreview = mockCreatePreview;

        mockCreatePreview.mockResolvedValue({
            amount_due: 2500,
            currency: 'usd'
        });
        mockRetrieveSubscription.mockResolvedValue({
            discounts: []
        });
        mockRetrieveCoupon.mockResolvedValue({ duration: 'once' });
    });

    it('allocates 512 MiB to the renewal amount callable', () => {
        expect(callableOptions.get(getUpcomingRenewalAmount)).toMatchObject({
            memory: '512MiB',
        });
    });

    it('should throw unauthenticated when called without auth', async () => {
        const handler = getUpcomingRenewalAmount as unknown as (req: Partial<CallableRequest>) => Promise<unknown>;
        await expect(handler({ app: { appId: 'test' } })).rejects.toThrow('The function must be called while authenticated.');
    });

    it('should throw failed-precondition when app check is missing', async () => {
        const handler = getUpcomingRenewalAmount as unknown as (req: Partial<CallableRequest>) => Promise<unknown>;
        await expect(handler({ auth: { uid: 'user_123' } })).rejects.toThrow('App Check verification failed.');
    });

    it('should return no_upcoming_charge when user has no active or trialing subscriptions', async () => {
        mockGet.mockResolvedValueOnce({
            empty: true,
            docs: []
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({ status: 'no_upcoming_charge' });
    });

    it('should return ready with amountMinor and currency when Stripe upcoming invoice exists', async () => {
        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 2500,
            currency: 'USD'
        });
        expect(mockCreatePreview).toHaveBeenCalledWith({
            subscription: 'sub_123'
        });
        expect(mockCollection).toHaveBeenCalledWith('customers/user_123/subscriptions');
        expect(mockWhere).toHaveBeenCalledWith('status', 'in', ['active', 'trialing']);
        expect(mockOrderBy).toHaveBeenCalledWith('created', 'desc');
        expect(mockLimit).toHaveBeenCalledWith(25);
    });

    it('should return subtotal as next payment amount when upcoming invoice is fully discounted and subscription has no long-running discount', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 399,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: []
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 399,
            currency: 'EUR'
        });
        expect(mockRetrieveSubscription).toHaveBeenCalledWith('sub_123', {
            expand: ['discounts.source.coupon', 'items.data.discounts']
        });
    });

    it('should keep zero amount when a long-running discount exists', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 399,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: [{
                source: {
                    coupon: {
                        duration: 'repeating'
                    }
                }
            }]
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 0,
            currency: 'EUR'
        });
    });

    it('should inspect every expanded subscription discount', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 399,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: [
                'di_unexpanded',
                { source: { coupon: { duration: 'once' } } },
                { source: { coupon: { duration: 'forever' } } },
            ]
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 0,
            currency: 'EUR'
        });
    });

    it('should inspect item-level discounts and retrieve their coupon source when needed', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 399,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: [],
            items: {
                data: [{
                    discounts: [{ source: { coupon: 'coupon_item_forever' } }],
                }],
            },
        });
        mockRetrieveCoupon.mockResolvedValueOnce({ duration: 'forever' });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 0,
            currency: 'EUR'
        });
        expect(mockRetrieveCoupon).toHaveBeenCalledWith('coupon_item_forever');
    });

    it('should not treat one discounted item as covering a multi-item subscription', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 899,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: [],
            items: {
                data: [
                    { discounts: [{ source: { coupon: { duration: 'forever' } } }] },
                    { discounts: [] },
                ],
            },
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 899,
            currency: 'EUR'
        });
    });

    it('should keep zero when every item has a long-running discount', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 899,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockResolvedValueOnce({
            discounts: [],
            items: {
                data: [
                    { discounts: [{ source: { coupon: { duration: 'forever' } } }] },
                    { discounts: [{ source: { coupon: { duration: 'repeating' } } }] },
                ],
            },
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 0,
            currency: 'EUR'
        });
    });

    it('should fall back to the subtotal when Stripe discount inspection fails', async () => {
        mockCreatePreview.mockResolvedValueOnce({
            amount_due: 0,
            subtotal: 399,
            currency: 'eur'
        });
        mockRetrieveSubscription.mockRejectedValueOnce(new Error('Transient Stripe failure'));

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({
            status: 'ready',
            amountMinor: 399,
            currency: 'EUR'
        });
    });

    it('should return unavailable when no resolvable Stripe subscription id exists', async () => {
        mockGet.mockResolvedValueOnce({
            empty: false,
            docs: [
                {
                    id: 'not_a_stripe_subscription_id',
                    data: () => ({})
                }
            ]
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({ status: 'unavailable' });
        expect(mockCreatePreview).not.toHaveBeenCalled();
    });

    it('should choose latest period end when created timestamps are tied', async () => {
        mockGet.mockResolvedValueOnce({
            empty: false,
            docs: [
                {
                    id: 'sub_older_period',
                    data: () => ({
                        created: new Date('2026-01-01T00:00:00Z'),
                        current_period_end: new Date('2026-02-01T00:00:00Z')
                    })
                },
                {
                    id: 'sub_newer_period',
                    data: () => ({
                        created: new Date('2026-01-01T00:00:00Z'),
                        current_period_end: new Date('2026-03-01T00:00:00Z')
                    })
                }
            ]
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        await handler(baseRequest);

        expect(mockCreatePreview).toHaveBeenCalledWith({
            subscription: 'sub_newer_period'
        });
    });

    it('should choose lexicographically higher subscription id when created and period end are tied', async () => {
        mockGet.mockResolvedValueOnce({
            empty: false,
            docs: [
                {
                    id: 'sub_aaa',
                    data: () => ({
                        created: new Date('2026-01-01T00:00:00Z'),
                        current_period_end: new Date('2026-03-01T00:00:00Z')
                    })
                },
                {
                    id: 'sub_zzz',
                    data: () => ({
                        created: new Date('2026-01-01T00:00:00Z'),
                        current_period_end: new Date('2026-03-01T00:00:00Z')
                    })
                }
            ]
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        await handler(baseRequest);

        expect(mockCreatePreview).toHaveBeenCalledWith({
            subscription: 'sub_zzz'
        });
    });

    it('should return no_upcoming_charge when Stripe reports no upcoming invoice', async () => {
        mockCreatePreview.mockRejectedValueOnce({
            code: 'invoice_upcoming_none',
            message: 'No upcoming invoice available'
        });

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({ status: 'no_upcoming_charge' });
    });

    it('should return unavailable when Stripe upcoming invoice retrieval fails unexpectedly', async () => {
        mockCreatePreview.mockRejectedValueOnce(new Error('Stripe API unavailable'));

        const handler = getUpcomingRenewalAmount as unknown as (req: CallableRequest) => Promise<unknown>;
        const result = await handler(baseRequest);

        expect(result).toEqual({ status: 'unavailable' });
    });
});
