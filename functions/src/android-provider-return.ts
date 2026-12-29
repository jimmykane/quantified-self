import { randomBytes } from 'node:crypto';
import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  androidProviderCallbackUri,
  isAndroidProviderTicket, parseAndroidProviderState,
} from '../../shared/android-provider-return';
import { getUserDeletionGuardStateInTransaction } from './shared/user-deletion-guard';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from './garmin/constants';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from './suunto/constants';
import { COROSAPI_ACCESS_TOKENS_COLLECTION_NAME } from './coros/constants';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from './wahoo/constants';

export const ANDROID_PROVIDER_HANDOFF_FIELD = 'androidProviderHandoff';
const HANDOFF_LIFETIME_MS = 5 * 60 * 1000;

const tokenCollections: Partial<Record<ServiceNames, string>> = {
  [ServiceNames.GarminAPI]: GARMIN_API_TOKENS_COLLECTION_NAME,
  [ServiceNames.SuuntoApp]: SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME,
  [ServiceNames.COROSAPI]: COROSAPI_ACCESS_TOKENS_COLLECTION_NAME,
  [ServiceNames.WahooAPI]: WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME,
};

interface ProviderCallback {
  state: string;
  code: string;
  redirectUri: string;
}

interface AndroidProviderHandoff {
  ticket: string;
  code: string;
  expiresAt: number;
}

function isProviderCode(code: unknown): code is string {
  return typeof code === 'string' && code.length <= 2048 && /^[!-~]+$/.test(code);
}

function readHandoff(data: Record<string, unknown> | undefined, now: number): AndroidProviderHandoff | null {
  const value = data?.[ANDROID_PROVIDER_HANDOFF_FIELD] as Partial<AndroidProviderHandoff> | undefined;

  return value && isAndroidProviderTicket(value.ticket) && isProviderCode(value.code)
    && typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt) && value.expiresAt > now
    ? { ticket: value.ticket, code: value.code, expiresAt: value.expiresAt }
    : null;
}

// Called only inside the existing owner-scoped OAuth claim transaction.
export function readAndroidProviderCallback(
  data: Record<string, unknown> | undefined, service: ServiceNames, ticket: string, now: number,
): ProviderCallback | null {
  const handoff = readHandoff(data, now);
  const state = data?.state;

  if (!handoff || handoff.ticket !== ticket || typeof state !== 'string' || parseAndroidProviderState(state) !== service) {
    return null;
  }

  return { state, code: handoff.code, redirectUri: androidProviderCallbackUri(service) };
}

export async function stageAndroidProviderCallback(state: string, code: string): Promise<string | null> {
  const service = parseAndroidProviderState(state);

  if (!service || !isProviderCode(code)) return null;
  const collection = tokenCollections[service];

  if (!collection) return null;
  const db = admin.firestore();
  const candidates = await db.collection(collection).where('state', '==', state).limit(2).get();

  if (candidates.docs.length !== 1) return null;
  const match = candidates.docs[0];

  return db.runTransaction(async transaction => {
    const guard = await getUserDeletionGuardStateInTransaction(db, transaction, match.id);

    if (guard.shouldSkip) return null;
    const snapshot = await transaction.get(match.ref);
    const data = snapshot.data();
    const now = Date.now();
    const expiresAt = data?.oauthFlowExpiresAt;

    if (data?.state !== state || typeof data.oauthFlowGeneration !== 'string' || !data.oauthFlowGeneration
      || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now) return null;

    // Keep retries idempotent and avoid replacing an already staged return.
    if (data[ANDROID_PROVIDER_HANDOFF_FIELD] !== undefined) {
      const prior = readHandoff(data, now);

      return prior?.code === code ? prior.ticket : null;
    }

    const ticket = randomBytes(32).toString('hex');
    transaction.update(match.ref, {
      [ANDROID_PROVIDER_HANDOFF_FIELD]: { ticket, code, expiresAt: Math.min(expiresAt, now + HANDOFF_LIFETIME_MS) },
    });

    return ticket;
  });
}
