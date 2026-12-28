import type { UserRecord } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { complimentaryProExpiry, roleWithComplimentaryPro } from '../../../shared/complimentary-pro';
import { readComplimentaryProStatus } from '../stripe/complimentary-pro';

const roleClaim = z.string().min(1).catch('free');
const graceClaim = z.number().optional().catch(undefined);

export interface UserRoleContext {
  role: string;
  gracePeriodUntil?: number;
  complimentaryProUntil?: number;
}

export async function getUserRoleAndGracePeriodFromClaims(
  userID: string,
  claims: UserRecord['customClaims'],
  db: Firestore,
): Promise<UserRoleContext> {
  const role = roleClaim.parse(claims?.['stripeRole']);
  const gracePeriodUntil = graceClaim.parse(claims?.['gracePeriodUntil']);
  const status = role === 'pro' ? undefined : await readComplimentaryProStatus(db, userID);
  const now = Date.now();
  const complimentaryProUntil = complimentaryProExpiry(status?.complimentaryProUntil);

  const context: UserRoleContext = { role: roleWithComplimentaryPro(role, status, now), gracePeriodUntil };

  if (complimentaryProUntil !== undefined && complimentaryProUntil > now) {
    context.complimentaryProUntil = complimentaryProUntil;
  }

  return context;
}

export function isGracePeriodActive(gracePeriodUntil?: number): boolean {
  return !!gracePeriodUntil && gracePeriodUntil > Date.now();
}
