import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../../garmin/constants';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../../suunto/constants';
import { COROSAPI_ACCESS_TOKENS_COLLECTION_NAME } from '../../coros/constants';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from '../../wahoo/constants';
import { getAssistantQuotaStatus } from '../../assistant/quota';
import { getUserRoleAndGracePeriodFromClaims } from '../../shared/user-entitlement';
import { BasicUser, EnrichedUser } from './types';
import { getUserSubcollectionCountStats } from './user-collection-count';

/**
 * Enrich a small batch of users with Firestore data (subscriptions, services, event/route counts).
 */
export async function enrichUsers(
    users: BasicUser[],
    db: admin.firestore.Firestore
): Promise<EnrichedUser[]> {
    const userFlagsByUid = new Map<string, { demo?: EnrichedUser['demo']; onboardingCompleted: boolean; hasSubscribedOnce: boolean }>();
    const eventStatsByUid = new Map<string, EnrichedUser['eventStats']>();
    const routeStatsByUid = new Map<string, EnrichedUser['routeStats']>();

    if (users.length > 0) {
        try {
            const userDocRefs = users.map(user => db.collection('users').doc(user.uid));
            const snapshots = await db.getAll(...userDocRefs);
            snapshots.forEach(snapshot => {
                const userData = snapshot.data() || {};
                userFlagsByUid.set(snapshot.id, {
                    demo: userData.demoAccount,
                    onboardingCompleted: userData.onboardingCompleted === true,
                    hasSubscribedOnce: userData.hasSubscribedOnce === true
                });
            });
        } catch (e) {
            logger.warn('Failed to fetch onboarding flags for admin user list', e);
        }

        await Promise.all(users.map(async (user) => {
            const [eventStats, routeStats] = await Promise.all([
                getUserSubcollectionCountStats(db, user.uid, 'events'),
                getUserSubcollectionCountStats(db, user.uid, 'routes'),
            ]);

            eventStatsByUid.set(user.uid, eventStats);
            routeStatsByUid.set(user.uid, routeStats);
        }));
    }

    return Promise.all(
        users.map(async (user) => {
            let subscriptionData: EnrichedUser['subscription'] = null;
            const connectedServices: { provider: string; connectedAt: unknown }[] = [];
            const hasSubscribedOnce = userFlagsByUid.get(user.uid)?.hasSubscribedOnce === true;

            const assistantUsage = getUserRoleAndGracePeriodFromClaims(user.uid, user.customClaims, db)
                .then(context => getAssistantQuotaStatus(user.uid, context))
                .then(status => status.successfulRequestCount)
                .catch(error => {
                    logger.warn(`Failed to fetch current Assistant usage for ${user.uid}`, error);

                    return 0;
                });

            try {
                const [subsSnapshot, garminDoc, suuntoSnapshot, corosSnapshot, wahooSnapshot] = await Promise.all([
                    db.collection('customers')
                        .doc(user.uid)
                        .collection('subscriptions')
                        .where('status', 'in', ['active', 'trialing', 'past_due'])
                        .orderBy('created', 'desc')
                        .limit(1)
                        .get(),
                    db.collection(GARMIN_API_TOKENS_COLLECTION_NAME).doc(user.uid).collection('tokens').limit(1).get(),
                    db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc(user.uid).collection('tokens').limit(1).get(),
                    db.collection(COROSAPI_ACCESS_TOKENS_COLLECTION_NAME).doc(user.uid).collection('tokens').limit(1).get(),
                    db.collection(WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME).doc(user.uid).collection('tokens').limit(1).get()
                ]);

                if (!subsSnapshot.empty) {
                    const sub = subsSnapshot.docs[0].data();
                    subscriptionData = {
                        status: sub.status,
                        current_period_end: sub.current_period_end,
                        cancel_at_period_end: sub.cancel_at_period_end,
                        stripeLink: sub.stripeLink
                    };
                }

                if (!garminDoc.empty) {
                    const doc = garminDoc.docs[0];
                    const docData = doc.data();
                    connectedServices.push({ provider: 'Garmin', connectedAt: docData?.dateCreated || doc.createTime });
                }

                if (!suuntoSnapshot.empty) {
                    const doc = suuntoSnapshot.docs[0];
                    const docData = doc.data();
                    connectedServices.push({ provider: 'Suunto', connectedAt: docData?.dateCreated || doc.createTime });
                }

                if (!corosSnapshot.empty) {
                    const doc = corosSnapshot.docs[0];
                    const docData = doc.data();
                    connectedServices.push({ provider: 'COROS', connectedAt: docData?.dateCreated || doc.createTime });
                }

                if (!wahooSnapshot.empty) {
                    const doc = wahooSnapshot.docs[0];
                    const docData = doc.data();
                    connectedServices.push({ provider: 'Wahoo', connectedAt: docData?.dateCreated || doc.createTime });
                }
            } catch (e) {
                logger.warn(`Failed to fetch details for ${user.uid}`, e);
            }

            return {
                ...user,
                subscription: subscriptionData,
                connectedServices: connectedServices,
                demo: userFlagsByUid.get(user.uid)?.demo,
                onboardingCompleted: userFlagsByUid.get(user.uid)?.onboardingCompleted === true,
                hasSubscribedOnce,
                assistantRequestsUsed: await assistantUsage,
                eventStats: eventStatsByUid.get(user.uid) || {
                    total: null,
                },
                routeStats: routeStatsByUid.get(user.uid) || {
                    total: null,
                },
            };
        })
    );
}
