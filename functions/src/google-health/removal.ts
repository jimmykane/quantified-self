import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { privateWorkoutPrefix } from '../../../shared/private-workout';
import { providerImportReservationRef } from '../queue/provider-event-id';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { recordGoogleDiscoveryFailure } from '../queue/import-monitoring';
import { GoogleHealthError } from './client';
import { GOOGLE_HEALTH_WORKOUT_QUEUE } from './constants';
import { googleWorkoutKey } from './history';
import { googleImportIdentity, type LiveGeneration } from './live';
import type { GoogleExecution } from './request';

const service = ServiceNames.GoogleHealthAPI;
const source = z.object({ path: z.string(), bucket: z.string() });

const recording = z.object({
  privateWorkout: z.literal(true), privacy: z.literal('private'),
  originalFile: source, originalFiles: z.tuple([source]),
  isMerge: z.literal(false).optional(), toolSource: z.null().optional(),
});

const allowedMetadata = new Set<string>([service, 'processing', 'trainingLoad', 'reparseStatus']);

function ownsOriginal(snapshot: admin.firestore.DocumentSnapshot, uid: string) {
  const parsed = recording.safeParse(snapshot.data());

  if (!parsed.success) return false;
  const { originalFile, originalFiles: [file] } = parsed.data;
  const prefix = privateWorkoutPrefix(uid, snapshot.id);

  return file.path === originalFile.path && file.bucket === originalFile.bucket && file.bucket === admin.storage().bucket().name
    && file.path.startsWith(prefix) && /^sources\/[a-f0-9]{64}\/original\.tcx$/.test(file.path.slice(prefix.length));
}

/** A link may point at a retained FIT. Verify the current private source and native identity inside the delete transaction. */
export async function removeGoogleExercise(
  execution: GoogleExecution, generation: LiveGeneration, key: string, admittedAt: admin.firestore.Timestamp,
) {
  const { userID, providerUserId } = execution;
  const db = admin.firestore();

  const result = await db.runTransaction(async tx => {
    await execution.inTransaction(tx);
    const identity = await tx.get(googleImportIdentity(userID, key));
    const eventID = identity.get('eventID');

    if (identity.get('removedGeneration') !== generation.connectionGeneration || !eventID) return;

    if (!z.string().regex(/^[a-f0-9]{64}$/).safeParse(eventID).success) return 'ambiguous';
    const ref = db.doc(`users/${userID}/events/${eventID}`);
    const event = await tx.get(ref);

    if (!event.exists) return;
    const metadata = await tx.get(ref.collection('metaData').limit(allowedMetadata.size + 1));
    const google = metadata.docs.find(doc => doc.id === service);

    // A cross-provider duplicate has no Google original or Google metadata.
    const independent = !google && !event.get('privateWorkout');
    const workoutID = z.string().regex(/^\d{1,32}$/).safeParse(google?.get('serviceWorkoutID')).data;

    if (!event.createTime || event.createTime.valueOf() > admittedAt.valueOf()) return 'ambiguous';

    if (!independent && (!ownsOriginal(event, userID) || metadata.docs.some(doc => !allowedMetadata.has(doc.id))
      || google?.get('serviceName') !== service || google.get('serviceUserID') !== providerUserId
      || !workoutID || googleWorkoutKey(userID, providerUserId, workoutID) !== key)) return 'ambiguous';

    const reservationRef = await providerImportReservationRef(db, { userID, serviceName: service }, eventID);
    const [job, reservation] = await tx.getAll(db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).doc(key), reservationRef);

    if (getActiveRevisionProcessingLease(job.data())) throw new GoogleHealthError('unavailable');

    if (reservation.exists) {
      const entries = Object.values(reservation.get('providerIdentities') ?? {});

      const match = z.object({
        eventID: z.literal(eventID), providerEventID: z.string().regex(/^\d{1,32}$/), providerEventSecondaryID: z.literal(providerUserId),
      }).safeParse(entries[0]);

      if (reservation.get('serviceName') !== service || reservation.get('primaryEventID') !== eventID
        || entries.length !== 1 || !match.success
        || googleWorkoutKey(userID, providerUserId, match.data.providerEventID) !== key) return 'ambiguous';

      // Reservations are single-document maps with no descendants.
      tx.delete(reservationRef);
    }

    // Keep only the opaque fence. Unlinking a duplicate must never touch its independently retained event.
    tx.update(identity.ref, { eventID: FieldValue.delete() });

    if (independent) return 'unlinked';

    // Initiate the ordinary QS deletion lifecycle. cleanupEventFile owns the guarded subtree,
    // linked activity and generation-pinned Storage cleanup, including private TCX originals.
    tx.delete(ref);

    return 'removed';
  });

  if (result === 'ambiguous') recordGoogleDiscoveryFailure('delete_unresolved');
}
