import { Injectable, inject } from '@angular/core';
import { Auth } from 'app/firebase/auth';
import { Firestore, doc, runTransaction } from 'app/firebase/firestore';
import { sanitizeEventFirestoreWritePayload } from '@shared/firestore-write-sanitizer';
import { eventDetailsWritePatch, type EventDetailsChanges } from '../helpers/event-details-form.helper';

@Injectable({ providedIn: 'root' })
export class EventDetailsService {
  private readonly db = inject(Firestore);
  private readonly auth = inject(Auth);

  private assertOwner(uid: string): void {
    if (!uid || this.auth.currentUser?.uid !== uid) throw new Error('Your account changed. Reopen the event details.');
  }

  async saveEventDetails(uid: string, eventId: string, changes: EventDetailsChanges): Promise<void> {
    this.assertOwner(uid);

    if (!eventId || eventId.includes('/')) throw new Error('The recording is invalid.');
    const eventRef = doc(this.db, 'users', uid, 'events', eventId);
    await runTransaction(this.db, async transaction => {
      this.assertOwner(uid);
      const event = await transaction.get(eventRef);
      this.assertOwner(uid);

      if (!event.exists()) throw new Error('This recording is no longer available for editing.');
      const patch = sanitizeEventFirestoreWritePayload(eventDetailsWritePatch(event.data(), changes));

      if (Object.keys(patch).length) transaction.update(eventRef, patch);
    });
    this.assertOwner(uid);
  }
}
