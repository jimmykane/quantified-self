type StripeRoleMetadata = Readonly<Record<string, string | undefined>>;

/** Match the product role used for Stripe subscription entitlements. Prices can veto an offer. */
export function isProSubscriptionOffer(
    productMetadata?: StripeRoleMetadata | null,
    priceMetadata?: StripeRoleMetadata | null,
): boolean {
    return (productMetadata?.firebaseRole ?? productMetadata?.role) === 'pro'
        && (priceMetadata?.firebaseRole ?? 'pro') === 'pro'
        && (priceMetadata?.role ?? 'pro') === 'pro';
}
