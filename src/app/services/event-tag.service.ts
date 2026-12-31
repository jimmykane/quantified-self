import { inject, Injectable } from '@angular/core';
import { User } from '@sports-alliance/sports-lib';
import type { EventRead } from '@shared/event-read';
import { sanitizeEventFirestoreWritePayload } from '@shared/firestore-write-sanitizer';
import type { Transaction } from 'firebase/firestore';
import { Firestore, deleteField, doc, runTransaction } from 'app/firebase/firestore';

import {
  applyEventTagChanges,
  EventTagChanges,
  EVENT_TAG_BULK_LIMIT,
  eventTagCatalogKeyFromWebCrypto,
  getEventTags,
  newlyAssignedEventTags,
  normalizeEventTags,
} from '@shared/event-tags';
import { EventTagCatalogService } from './event-tag-catalog.service';
import { BrowserCompatibilityService } from './browser.compatibility.service';

@Injectable({ providedIn: 'root' })
export class EventTagService {
  private firestore = inject(Firestore);
  private catalog = inject(EventTagCatalogService);
  private compatibility = inject(BrowserCompatibilityService);

  normalizeTags(value: unknown): string[] {
    return normalizeEventTags(value);
  }

  getTags(event: EventRead | null | undefined): string[] {
    return getEventTags(event);
  }

  async saveTags(
    user: Pick<User, 'uid'>,
    event: EventRead,
    value: unknown,
    expectedValue: unknown = this.getTags(event),
  ): Promise<string[]> {
    const eventID = event?.getID?.();

    if (!eventID) {
      throw new Error('Cannot save tags for an event without an ID.');
    }

    const tags = normalizeEventTags(value);
    const expectedTags = normalizeEventTags(expectedValue);
    const eventRef = doc(this.firestore, 'users', user.uid, 'events', eventID);
    await runTransaction(this.firestore, async (transaction) => {
      const snapshot = await transaction.get(eventRef);

      if (!snapshot.exists()) {
        throw new Error('Tags were not changed because the event no longer exists.');
      }

      const currentData = snapshot.data() as { tags?: unknown; benchmarkReviewTags?: unknown };
      const currentTags = getEventTags(currentData);

      if (!this.areTagsEqual(currentTags, expectedTags)) {
        throw new Error('Tags changed elsewhere. Reopen the editor and try again.');
      }

      await this.createMissingCatalogEntries(transaction, user.uid,
        newlyAssignedEventTags(currentData, { tags }));
      transaction.update(eventRef, sanitizeEventFirestoreWritePayload({
        tags,
        benchmarkReviewTags: deleteField(),
      }));
    });
    event.tags = tags;
    delete event.benchmarkReviewTags;
    this.catalog.noteSavedTags(user.uid, tags);

    return tags;
  }

  async applyBulkChanges(
    user: Pick<User, 'uid'>,
    eventIDs: string[],
    changes: EventTagChanges,
  ): Promise<Record<string, string[]>> {
    const normalizedEventIDs = Array.from(new Set(
      (eventIDs || []).map(eventID => `${eventID || ''}`.trim()).filter(Boolean),
    ));

    if (!normalizedEventIDs.length) {
      throw new Error('Select at least one event to update tags.');
    }

    if (normalizedEventIDs.length > EVENT_TAG_BULK_LIMIT) {
      throw new Error(`Update tags on up to ${EVENT_TAG_BULK_LIMIT} events at a time.`);
    }

    const add = normalizeEventTags(changes?.add);
    const remove = normalizeEventTags(changes?.remove);

    if (!add.length && !remove.length) {
      return {};
    }

    const eventRefs = normalizedEventIDs.map(eventID => ({
      eventID,
      ref: doc(this.firestore, 'users', user.uid, 'events', eventID),
    }));

    const results = await runTransaction(this.firestore, async (transaction) => {
      const snapshots = await Promise.all(eventRefs.map(({ ref }) => transaction.get(ref)));
      const results: Record<string, string[]> = {};
      const additions = new Map<string, string>();

      snapshots.forEach((snapshot, index) => {
        const { eventID } = eventRefs[index];

        if (!snapshot.exists()) {
          throw new Error('Tags were not changed because one or more events no longer exist.');
        }

        const data = snapshot.data() as { tags?: unknown; benchmarkReviewTags?: unknown };
        const currentTags = Array.isArray(data.tags) ? data.tags : data.benchmarkReviewTags;
        let tags: string[];

        try {
          tags = applyEventTagChanges(currentTags, { add, remove });
        } catch {
          throw new Error('Tags were not changed because one or more events would exceed 10 tags.');
        }

        results[eventID] = tags;

        for (const tag of newlyAssignedEventTags(data, { tags })) {
          additions.set(tag.toLowerCase(), tag);
        }
      });

      await this.createMissingCatalogEntries(transaction, user.uid, [...additions.values()]);
      eventRefs.forEach(({ eventID, ref }) => {
        transaction.update(ref, sanitizeEventFirestoreWritePayload({
          tags: results[eventID],
          benchmarkReviewTags: deleteField(),
        }));
      });

      return results;
    });

    this.catalog.noteSavedTags(user.uid, Object.values(results).flat());

    return results;
  }

  private areTagsEqual(first: string[], second: string[]): boolean {
    return first.length === second.length && first.every((tag, index) => tag === second[index]);
  }

  private async createMissingCatalogEntries(
    transaction: Transaction,
    userID: string,
    tags: string[],
  ): Promise<void> {
    if (!tags.length) return;

    if (!this.compatibility.checkWebCryptoSupport()) {
      throw new Error('Secure event tag storage is unavailable in this browser.');
    }

    const entries = await Promise.all(tags.map(async name => ({
      name,
      ref: doc(this.firestore, 'users', userID, 'eventTagCatalog',
        await eventTagCatalogKeyFromWebCrypto(name)),
    })));

    const snapshots = await Promise.all(entries.map(({ ref }) => transaction.get(ref)));
    snapshots.forEach((snapshot, index) => {
      if (!snapshot.exists()) transaction.set(entries[index].ref, { name: entries[index].name });
    });
  }
}
