import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment,
    RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type StorageRulesTestEnvironment = RulesTestEnvironment & {
    clearStorage?: () => Promise<void>;
};

let testEnv: StorageRulesTestEnvironment;
const firestorePort = Number(process.env.FIRESTORE_RULES_EMULATOR_PORT || 8081);
const storagePort = Number(process.env.STORAGE_RULES_EMULATOR_PORT || 9199);

describe.each(['original.fit', `sources/${'a'.repeat(64)}/original.fit`])('Storage Security Rules (%s)', originalPath => {
    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: 'demo-test',
            firestore: {
                rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8'),
                host: 'localhost',
                port: firestorePort,
            },
            storage: {
                rules: readFileSync(resolve(__dirname, '../storage.quantified-self-io.rules'), 'utf8'),
                host: 'localhost',
                port: storagePort,
            },
        });
    });

    afterAll(async () => {
        if (testEnv) {
            await testEnv.cleanup();
        }
    });

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.clearStorage?.();
    });

    const userId = 'user_123';
    const otherUserId = 'other_123';
    const eventId = 'event_123';
    const filePath = `users/${userId}/events/${eventId}/${originalPath}`;
    const otherFilePath = `users/${userId}/imports/original.fit`;
    const testBucketUrl = 'gs://demo-test.appspot.com';
    const testBucketName = 'demo-test.appspot.com';
    const storageEmulatorOrigin = `http://127.0.0.1:${storagePort}`;

    function storageForUser(userID?: string) {
        return userID
            ? testEnv.authenticatedContext(userID).storage(testBucketUrl)
            : testEnv.unauthenticatedContext().storage(testBucketUrl);
    }

    async function seedFile(path: string, privacy: 'public' | 'private' | null = null): Promise<void> {
        const boundary = `storage-rules-test-${Date.now()}`;
        const metadata = privacy ? { name: path, metadata: { privacy } } : { name: path };

        const body = [
            `--${boundary}`,
            'Content-Type: application/json; charset=UTF-8',
            '',
            JSON.stringify(metadata),
            `--${boundary}`,
            'Content-Type: text/plain',
            '',
            'test',
            `--${boundary}--`,
            '',
        ].join('\r\n');

        const response = await fetch(`${storageEmulatorOrigin}/upload/storage/v1/b/${testBucketName}/o?uploadType=multipart&name=${encodeURIComponent(path)}`, {
            method: 'POST',
            headers: {
                'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body,
        });

        if (!response.ok) {
            throw new Error(`Could not seed storage file: ${response.status} ${await response.text()}`);
        }
    }

    async function seedEventPrivacy(privacy: 'public' | 'private'): Promise<void> {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await context.firestore().doc(`users/${userId}/events/${eventId}`).set({ privacy });
        });
    }

    it('limits private demo originals to the ready owner before expiry', async () => {
        await seedEventPrivacy('private');
        await seedFile(filePath, 'private');
        const original = storageForUser(userId).ref(filePath);

        const set = (state: string, expires: number) => testEnv.withSecurityRulesDisabled(context =>
            context.firestore().doc('users/' + userId).set({ demoAccount: { state, expires } }));

        await set('ready', Date.now() + 60000);
        await assertSucceeds(original.getMetadata());
        await assertFails(storageForUser('someone-else').ref(filePath).getMetadata());
        await set('writing', Date.now() + 60000);
        await assertFails(original.getMetadata());
        await set('ready', Date.now() - 1);
        await assertFails(original.getMetadata());
    });

    it('allows owners to read their own event source files', async () => {
        await seedFile(filePath, 'private');

        await assertSucceeds(storageForUser(userId).ref(filePath).getMetadata());
    });

    it('allows anonymous reads for event source files when the parent event is public', async () => {
        await seedEventPrivacy('public');
        await seedFile(filePath);

        await assertSucceeds(storageForUser().ref(filePath).getMetadata());
    });

    it('allows anonymous reads for all objects under a public event source-file folder', async () => {
        const staleOriginalPath = `users/${userId}/events/${eventId}/stale-original.fit`;
        await seedEventPrivacy('public');
        await seedFile(filePath, 'private');
        await seedFile(staleOriginalPath);

        await assertSucceeds(storageForUser().ref(filePath).getMetadata());
        await assertSucceeds(storageForUser().ref(staleOriginalPath).getMetadata());
    });

    it('denies anonymous listing under a public event source-file folder', async () => {
        await seedEventPrivacy('public');
        await seedFile(filePath);

        await assertFails(storageForUser().ref(`users/${userId}/events/${eventId}`).listAll());
        await assertSucceeds(storageForUser(userId).ref(`users/${userId}/events/${eventId}`).listAll());
    });

    it('denies anonymous reads when the parent event is private regardless of object metadata', async () => {
        await seedEventPrivacy('private');
        await seedFile(filePath, 'public');

        await assertFails(storageForUser().ref(filePath).getMetadata());
    });

    it('denies anonymous reads when the parent event is missing regardless of object metadata', async () => {
        await seedFile(filePath, 'public');

        await assertFails(storageForUser().ref(filePath).getMetadata());
    });

    it('denies anonymous and other-user reads for source files under private events', async () => {
        await seedEventPrivacy('private');
        await seedFile(filePath, 'private');

        await assertFails(storageForUser().ref(filePath).getMetadata());
        await assertFails(storageForUser(otherUserId).ref(filePath).getMetadata());
    });

    it('keeps Google originals owner-only even if the corresponding event becomes public', async () => {
        const path = `users/${userId}/private-workouts/${eventId}/sources/hash/original.tcx`;
        await seedEventPrivacy('public');
        await seedFile(path, 'public');
        await assertFails(storageForUser().ref(path).getMetadata());
        await assertFails(storageForUser(otherUserId).ref(path).getMetadata());
        await assertSucceeds(storageForUser(userId).ref(path).getMetadata());
    });

    it('does not allow public reads outside the event source-file path', async () => {
        await seedFile(otherFilePath, 'public');

        await assertFails(storageForUser().ref(otherFilePath).getMetadata());
        await assertSucceeds(storageForUser(userId).ref(otherFilePath).getMetadata());
    });

    it('keeps client writes backend-only', async () => {
        const response = await fetch(`${storageEmulatorOrigin}/v0/b/${testBucketName}/o?name=${encodeURIComponent(filePath)}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'text/plain',
            },
            body: 'test',
        });

        expect(response.status).toBe(403);
    });
});
