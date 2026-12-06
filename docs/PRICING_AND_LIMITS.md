# Pricing Models & Usage Limits

This document outlines the pricing structure, usage limits, and enforcement policies for the application.

## Available memberships

| Membership | Billing | Activities | Saved routes | Assistant requests | Provider sync | Role key |
| --- | --- | --- | --- | --- | --- | --- |
| Starter | Free, no payment method required | 100 | 10 | 20 per calendar month | Unavailable | `free` |
| Pro | Monthly or yearly | Unlimited | Unlimited | 100 per billing period | Garmin, Suunto, COROS, Wahoo | `pro` |

Stripe supplies the current Pro prices. When a Pro trial is available, eligible members provide a reusable payment method at Checkout. There is no subscription charge during the free trial. The selected subscription renews after the trial unless the member cancels before it ends. Checkout confirms the price and first payment date.

## Existing Basic memberships

The app no longer offers Basic to new members. Current members keep their access, renewals, and any trial or gift terms. They can manage payments, invoices, and cancellation in the Stripe portal or choose a paid upgrade to Pro there.

The `basic` role includes up to 1,000 activities, 100 saved routes, and 50 Assistant requests per billing period. Provider sync requires Pro.

Track the live Stripe cutoff in [#1099](https://github.com/jimmykane/quantified-self/issues/1099) and see [Closing Basic to new sales](stripe-billing.md#closing-basic-to-new-sales) for the procedure and [Payment methods for new Pro trials](stripe-billing.md#payment-methods-for-new-pro-trials) for offer and trial policy. Limits for each role are defined in [`shared/limits.ts`](../shared/limits.ts).

## Limits Enforcement

Limits are enforced through a scheduled background process (`enforceSubscriptionLimits`) that runs every 24 hours (Europe/London time).

### Activity Counters
*   If a user is at their tier's limit, future uploads are blocked by upload-time limit checks.
*   Existing event history is retained; there is no automatic event pruning on grace-period expiry.

### Device Synchronization
*   Sync is exclusively a **Pro** feature.
*   If a user loses Pro status (and any grace period expires), all external service connections (Garmin, Suunto, COROS, Wahoo) are automatically disconnected.

---

## Grace Period Policy

To prevent immediate service interruption upon payment failure or subscription cancellation, the system implements a **30-Day Grace Period**.

### Triggers
*   **Subscription Cancellation/Expiration:** When the system detects no active or trialing subscription for a previously paid user, a grace period is started.
*   **Duration:** 30 Days from the moment the active subscription is lost.

### During Grace Period
*   The user effectively retains their previous privileges (services remain connected, existing data is retained).
*   The UI may display downgrade warnings.

### Expiration
Once the 30-day window expires:
1.  **Role Reversion:** The user's role is set to `free`.
2.  **Service Disconnection:** External APIs (Garmin, etc.) are deauthorized.
3.  **Limit Enforcement:** Plan limits continue to apply to future uploads; historical events are retained.

## User Notifications (Frontend)

The application provides visibility into the grace period status to keep the user informed:

*   **Global Banner:** If a user is currently in a grace period, a persistent banner appears at the top of the application (implemented in `AppComponent`).
    *   **Message:** The banner shows the grace-period deadline and explains that active device sync ends and Starter limits apply to new uploads after that date.
    *   **Action:** Includes a direct link to the Pricing page to "Upgrade now".
*   **Billing portal confirmation:** Pro members see how cancellation, the 30-day grace period, and the loss of device sync work before opening the billing portal.

---

## Technical Source of Truth

*   **Limits Definition:** `shared/limits.ts`
*   **Enforcement Logic:** `functions/src/schedule/enforce-subscription-limits.ts`
*   **Subscription Handling:** `functions/src/stripe/subscriptions.ts`
*   **Frontend Banner Logic:** `src/app/app.component.ts` (and template)
