import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface FirestoreIndexField {
    arrayConfig?: string;
    fieldPath?: string;
    order?: string;
    queryScope?: string;
}

interface FirestoreCompositeIndex {
    collectionGroup: string;
    density?: string;
    fields: FirestoreIndexField[];
    queryScope: string;
}

interface FirestoreFieldOverride {
    collectionGroup: string;
    fieldPath: string;
    indexes?: FirestoreIndexField[];
    ttl?: boolean;
}

interface FirestoreIndexesConfig {
    fieldOverrides: FirestoreFieldOverride[];
    indexes: FirestoreCompositeIndex[];
}

function loadFirestoreIndexes(): FirestoreIndexesConfig {
    const firestoreIndexesPath = resolve(__dirname, '../../firestore.indexes.json');

    return JSON.parse(readFileSync(firestoreIndexesPath, 'utf8')) as FirestoreIndexesConfig;
}

describe('firestore indexes', () => {
    it('keeps large Training history payloads unindexed and cleanup retries queryable', () => {
        const config = loadFirestoreIndexes();

        for (const [collectionGroup, fieldPath] of [
            ['scheduledWorkouts', 'structure'],
            ['revisions', 'snapshot'],
            ['chunks', 'payloadBase64'],
            ['trainingCleanupJobs', 'response'],
            ['planDeletionLocks', 'request'],
            ['planDeletionLocks', 'mcpAuthority'],
        ]) {
            expect(config.fieldOverrides).toContainEqual({ collectionGroup, fieldPath, ttl: false, indexes: [] });
        }

        for (const collectionGroup of ['trainingCleanupJobs', 'planDeletionLocks']) {
            expect(config.fieldOverrides.filter(field => field.collectionGroup === collectionGroup
                && field.fieldPath === 'nextAttemptAtMs')).toEqual([{
                collectionGroup,
                fieldPath: 'nextAttemptAtMs',
                ttl: false,
                indexes: [
                    { order: 'ASCENDING', queryScope: 'COLLECTION' },
                    { order: 'DESCENDING', queryScope: 'COLLECTION' },
                    { arrayConfig: 'CONTAINS', queryScope: 'COLLECTION' },
                    { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
                ],
            }]);
        }

        expect(config.indexes).toContainEqual({
            collectionGroup: 'scheduledWorkouts', queryScope: 'COLLECTION', density: 'SPARSE_ALL',
            fields: [
                { fieldPath: 'planId', order: 'ASCENDING' },
                { fieldPath: 'lifecycle', order: 'ASCENDING' },
                { fieldPath: '__name__', order: 'ASCENDING' },
            ],
        });
    });
    it('does not declare a composite for a single ascending or descending field with its implicit document path', () => {
        const config = loadFirestoreIndexes();

        for (const index of config.indexes) {
            const [field, documentPath] = index.fields;

            if (index.fields.length === 2 && documentPath.fieldPath === '__name__') {
                expect(field.order === documentPath.order && field.order !== undefined).toBe(false);
            }
        }
    });
    it('adds marketing recipient cleanup lookup without disabling default collection indexes', () => {
        const config = loadFirestoreIndexes();
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'recipients',
            fieldPath: 'uid',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION' },
                { order: 'DESCENDING', queryScope: 'COLLECTION' },
                { arrayConfig: 'CONTAINS', queryScope: 'COLLECTION' },
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
    });
    it('supports durable explicit-disconnect recovery without indexing cleanup payloads', () => {
        const config = loadFirestoreIndexes();
        expect(config.fieldOverrides).toContainEqual({ collectionGroup: 'serviceDisconnectCleanup', fieldPath: '*', indexes: [] });
        expect(config.fieldOverrides).toContainEqual({ collectionGroup: 'serviceDisconnectCleanup', fieldPath: 'nextAttemptAt', indexes: [
            { order: 'ASCENDING', queryScope: 'COLLECTION' },
        ] });
        expect(config.fieldOverrides).toContainEqual({ collectionGroup: 'serviceDisconnectCleanup', fieldPath: 'userID', indexes: [
            { order: 'ASCENDING', queryScope: 'COLLECTION' },
        ] });
    });
    it('indexes private note overlap without indexing free text', () => {
        const config = loadFirestoreIndexes();
        expect(config.indexes).toContainEqual({ collectionGroup: 'timelineNotes', queryScope: 'COLLECTION', density: 'SPARSE_ALL', fields: [
            { fieldPath: 'endDate', order: 'ASCENDING' }, { fieldPath: 'startDate', order: 'ASCENDING' }, { fieldPath: '__name__', order: 'ASCENDING' },
        ] });

        for (const fieldPath of ['title', 'details']) expect(config.fieldOverrides).toContainEqual({ collectionGroup: 'timelineNotes', fieldPath, indexes: [] });
    });
    it('indexes manual Health references by source type, metric, and date before the Training read cap', () => {
        expect(loadFirestoreIndexes().indexes).toContainEqual({
            collectionGroup: 'healthSourceRecords',
            queryScope: 'COLLECTION',
            fields: [
                { fieldPath: 'source.sourceRecordType', order: 'ASCENDING' },
                { fieldPath: 'metricIds', arrayConfig: 'CONTAINS' },
                { fieldPath: 'calendarDate', order: 'ASCENDING' },
                { fieldPath: '__name__', order: 'ASCENDING' },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('keeps canonical marketing consent queryable across user legal agreement documents', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'legal',
            fieldPath: 'acceptedMarketingPolicy',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
    });

    it('keeps aggregate admin dashboard history on the documented TTL without an expireAt index', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'adminDashboardSnapshots',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps unresolved route-original reservations queryable and out of TTL cleanup', () => {
        const config = loadFirestoreIndexes();

        const cleanupOverrides = config.fieldOverrides.filter(field => (
            field.collectionGroup === 'routeOriginalFileCleanup'
        ));

        expect(cleanupOverrides).toEqual([]);
    });

    it('keeps unresolved activity upload reservations on default collection indexes without TTL', () => {
        const config = loadFirestoreIndexes();
        expect(config.fieldOverrides.filter(field => field.collectionGroup === 'activitySendUploadCleanup')).toEqual([]);
    });

    it('expires durable Suunto Health webhook ingress envelopes', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'suuntoHealthWebhookIngress',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps Garmin Health backfill recovery independently queryable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'sleepSyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                { fieldPath: 'processed', order: 'ASCENDING' },
                { fieldPath: 'type', order: 'ASCENDING' },
                { fieldPath: 'dateCreated', order: 'ASCENDING' },
                { fieldPath: '__name__', order: 'ASCENDING' },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('keeps outbound activity echo fingerprints short-lived and unindexed', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'activitySyncOutboundFingerprints',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });

        for (const fieldPath of ['version', 'destinationServiceName', 'fingerprintKind', 'recordedAt']) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup: 'activitySyncOutboundFingerprints',
                fieldPath,
                ttl: false,
                indexes: [],
            });
        }
    });

    it('keeps exactly the Wahoo indexes required by token lookup, disconnect retry, queue operations, and TTL', () => {
        const config = loadFirestoreIndexes();

        const wahooIndexes = config.indexes.filter(index => (
            index.collectionGroup.startsWith('wahooAPI')
            || index.fields.some(field => field.fieldPath === 'wahooUserID')
        ));

        expect(wahooIndexes).toHaveLength(6);
        expect(wahooIndexes).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'tokens',
                queryScope: 'COLLECTION_GROUP',
                fields: [
                    { fieldPath: 'wahooUserID', order: 'ASCENDING' },
                    { fieldPath: 'serviceName', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'wahooAPIAccessTokens',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'disconnectManualReviewRequired', order: 'ASCENDING' },
                    { fieldPath: 'disconnectState', order: 'ASCENDING' },
                    { fieldPath: 'disconnectNextAttemptAt', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'wahooAPIWorkoutQueue',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'dispatchedToCloudTask', order: 'ASCENDING' },
                    { fieldPath: 'processed', order: 'ASCENDING' },
                    { fieldPath: 'retryCount', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'wahooAPIWorkoutQueue',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'processed', order: 'ASCENDING' },
                    { fieldPath: 'dateCreated', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'wahooAPIWorkoutQueue',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'processed', order: 'ASCENDING' },
                    { fieldPath: 'processedAt', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'wahooAPIWorkoutQueue',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'processed', order: 'ASCENDING' },
                    { fieldPath: 'retryCount', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
        ]));
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'wahooAPIWorkoutQueue',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'meta',
            fieldPath: 'wahooReconnectReleasePending',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'meta',
            fieldPath: 'healthLifecycleProjectionPending',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'meta',
            fieldPath: 'routeRestorePending',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'meta',
            fieldPath: 'pendingDisconnectQueueReleasePending',
            ttl: false,
            indexes: [
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ],
        });
        expect(config.fieldOverrides).not.toContainEqual(expect.objectContaining({
            collectionGroup: 'tokens',
            fieldPath: 'wahooUserID',
        }));
        expect(config.indexes.some(index => index.collectionGroup === 'wahooAPIUserMappings')).toBe(false);
        expect(config.fieldOverrides.some(index => index.collectionGroup === 'wahooAPIUserMappings')).toBe(false);
    });

    it.each(['ASCENDING', 'DESCENDING'])('supports saved benchmark comparisons in %s date order', (order) => {
        const { indexes } = loadFirestoreIndexes();
        expect(indexes).toContainEqual(expect.objectContaining({
            collectionGroup: 'events',
            queryScope: 'COLLECTION',
            fields: [
                { fieldPath: 'mergeType', order: 'ASCENDING' },
                { fieldPath: 'startDate', order },
                { fieldPath: '__name__', order },
            ],
        }));
    });

    it('keeps scoped dashboard Power Curve auto-tile eligibility query deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'events',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'stats.`Activity Types`',
                    arrayConfig: 'CONTAINS',
                },
                {
                    fieldPath: 'stats.PowerCurve',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('exempts event and activity payloads and internal metadata fields individually', () => {
        const { fieldOverrides } = loadFirestoreIndexes();

        const exemptions = {
            events: ['originalFile', 'originalFiles', 'powerCurve'],
            activities: ['creator', 'events', 'intensityZones', 'laps', 'powerCurve', 'swimLengths'],
            metaData: [
                'checkedAt', 'completedAt', 'loadRevision', 'parentFingerprint', 'processedAt', 'revision',
                'sourceDigest', 'sourceRevision', 'sourceWriteId', 'sourceWritePending', 'targetSportsLibVersion', 'version',
            ],
        };

        for (const [collectionGroup, fieldPaths] of Object.entries(exemptions)) {
            expect(fieldOverrides).not.toContainEqual(expect.objectContaining({ collectionGroup, fieldPath: '*' }));

            for (const fieldPath of fieldPaths) {
                expect(fieldOverrides).toContainEqual({ collectionGroup, fieldPath, indexes: [] });
            }
        }
    });

    it.each([
        { collectionGroup: 'events', fieldPaths: ['startDate'] },
        { collectionGroup: 'activities', fieldPaths: ['eventID', 'eventStartDate', 'type'] },
        { collectionGroup: 'metaData', fieldPaths: [
            'status', 'updatedAt', 'processingEntity', 'serviceName', 'serviceUserID',
            'serviceUserName', 'serviceWorkoutID', 'serviceActivityFileID',
        ] },
    ])('preserves collection-scoped lookups on $collectionGroup', ({ collectionGroup, fieldPaths }) => {
        const { fieldOverrides } = loadFirestoreIndexes();

        for (const fieldPath of fieldPaths) {
            const override = fieldOverrides.find(field => field.collectionGroup === collectionGroup && field.fieldPath === fieldPath);

            // Without an explicit index list these fields inherit the collection defaults.
            if (override?.indexes !== undefined) {
                expect(override.indexes, `${collectionGroup}.${fieldPath}`).toEqual(expect.arrayContaining([
                    { order: 'ASCENDING', queryScope: 'COLLECTION' },
                    { order: 'DESCENDING', queryScope: 'COLLECTION' },
                ]));
            }
        }
    });

    it('preserves collection-group metadata lookups used by reparse', () => {
        const { fieldOverrides, indexes } = loadFirestoreIndexes();
        expect(indexes).toContainEqual(expect.objectContaining({
            collectionGroup: 'metaData', queryScope: 'COLLECTION_GROUP',
            fields: [
                { fieldPath: 'processingEntity', order: 'ASCENDING' },
                { fieldPath: 'sportsLibVersionCode', order: 'ASCENDING' },
                { fieldPath: '__name__', order: 'ASCENDING' },
            ],
        }));
        expect(fieldOverrides).toContainEqual(expect.objectContaining({
            collectionGroup: 'metaData', fieldPath: 'sportsLibVersionCode',
            indexes: expect.arrayContaining([{ order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' }]),
        }));
    });

    it('keeps workout-backed Health Weight and VO2 range queries deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'events',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'startDate', order: 'ASCENDING' },
                    { fieldPath: 'stats.Weight', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'activities',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'startDate', order: 'ASCENDING' },
                    { fieldPath: 'stats.`VO2 Max`', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
        ]));
    });

    it('does not retain the retired AI Insights activity-type date index', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).not.toContainEqual({
            collectionGroup: 'events',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'stats.`Activity Types`',
                    arrayConfig: 'CONTAINS',
                },
                {
                    fieldPath: 'startDate',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('keeps route reparse job failure query and TTL config deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'sportsLibRouteReparseJobs',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'status',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'updatedAt',
                    order: 'DESCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'DESCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'sportsLibRouteReparseJobs',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps MCP OAuth TTL fields deployable without unnecessary automatic indexes', () => {
        const config = loadFirestoreIndexes();

        for (const collectionGroup of [
            'mcpOAuthAuthorizationRequests',
            'mcpOAuthAuthorizationCodes',
            'mcpOAuthAccessTokens',
            'mcpOAuthRefreshTokens',
            'mcpOAuthRateLimits',
            'mcpConnections',
        ]) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup,
                fieldPath: 'expireAt',
                ttl: true,
                indexes: [],
            });
        }
    });

    it('keeps private Assistant conversations short-lived and unindexed', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'assistantConversations',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });

        for (const fieldPath of [
            'version',
            'conversationId',
            'locationAccess',
            'messages',
            'pendingTurn',
            'replayReceipts',
            'createdAt',
            'updatedAt',
        ]) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup: 'assistantConversations',
                fieldPath,
                ttl: false,
                indexes: [],
            });
        }
    });

    it('indexes only the Assistant usage field used by an ordered admin fallback', () => {
        const config = loadFirestoreIndexes();

        for (const fieldPath of [
            'version',
            'role',
            'limit',
            'periodStart',
            'periodKind',
            'successfulRequestCount',
            'reservationMap',
            'lastSuccessfulRequestAt',
            'updatedAt',
        ]) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup: 'assistantUsage',
                fieldPath,
                ttl: false,
                indexes: [],
            });
        }

        expect(config.fieldOverrides).not.toContainEqual(expect.objectContaining({
            collectionGroup: 'assistantUsage',
            fieldPath: 'periodEnd',
        }));
    });

    it('keeps retired AI Insights data unindexed until the one-time purge drains it', () => {
        const config = loadFirestoreIndexes();

        for (const fieldPath of [
            'version',
            'role',
            'limit',
            'periodStart',
            'periodKind',
            'successfulRequestCount',
            'reservationMap',
            'lastSuccessfulRequestAt',
            'updatedAt',
        ]) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup: 'aiInsightsUsage',
                fieldPath,
                ttl: false,
                indexes: [],
            });
        }

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'aiInsightsPromptRepairs',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps the cleanup TTL active while retired prompt-repair records drain', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'aiInsightsPromptRepairs',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps event merge operation TTL deployable without an automatic index', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'eventMergeOperations',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('exempts every TTL-only expiration field from automatic indexing', () => {
        const config = loadFirestoreIndexes();

        for (const fieldOverride of config.fieldOverrides.filter(field => field.ttl === true)) {
            expect(fieldOverride.fieldPath).toBe('expireAt');
            expect(fieldOverride.indexes).toEqual([]);
        }
    });

    it('does not index MCP connection status because listing filters it in memory', () => {
        const config = loadFirestoreIndexes();

        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'mcpConnections',
            fieldPath: 'status',
            ttl: false,
            indexes: [],
        });
    });

    it('does not index internal MCP grant-coordination fields that are read only by document ID', () => {
        const config = loadFirestoreIndexes();

        const unindexedFields = [
            ['mcpOAuthAuthorizationCodes', 'clientName'],
            ['mcpOAuthAuthorizationCodes', 'redirectHost'],
            ['mcpConnections', 'audience'],
            ['mcpConnections', 'grantId'],
            ['mcpConnections', 'supersedesLegacy'],
            ['mcpConnections', 'pendingAuthorizationCodeHash'],
            ['mcpConnections', 'pendingAuthorizationApprovedAtMs'],
            ['mcpConnections', 'pendingAuthorizationExpiresAtMs'],
            ['mcpOAuthAccessTokens', 'grantId'],
        ];

        for (const [collectionGroup, fieldPath] of unindexedFields) {
            expect(config.fieldOverrides).toContainEqual({
                collectionGroup,
                fieldPath,
                ttl: false,
                indexes: [],
            });
        }
    });

    it('keeps dashboard route preview recency query deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'routes',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'previewReady',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'importedAt',
                    order: 'DESCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'DESCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('keeps route delivery sync queue dispatcher/admin query indexes and TTL config deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'routeDeliverySyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'userID',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'deferredReason',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'deferredServiceName',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
        expect(config.indexes).toContainEqual({
            collectionGroup: 'routeDeliverySyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'processed',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'dateCreated',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
        expect(config.indexes).toContainEqual({
            collectionGroup: 'routeDeliverySyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'processed',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'retryCount',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
        expect(config.indexes).toContainEqual({
            collectionGroup: 'routeDeliverySyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'resultStatus',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'successProcessedAt',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'routeDeliverySyncQueue',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
    });

    it('keeps deferred activity recovery queries deployable', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toContainEqual({
            collectionGroup: 'activitySyncQueue',
            queryScope: 'COLLECTION',
            fields: [
                {
                    fieldPath: 'userID',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'deferredReason',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: 'deferredServiceName',
                    order: 'ASCENDING',
                },
                {
                    fieldPath: '__name__',
                    order: 'ASCENDING',
                },
            ],
            density: 'SPARSE_ALL',
        });
    });

    it('keeps only the automatic health indexes needed for bounded date reads and disables TTL', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'healthSourceRecords',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'source.provider', order: 'ASCENDING' },
                    { fieldPath: 'calendarDate', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'healthSourceRecords',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'metricIds', arrayConfig: 'CONTAINS' },
                    { fieldPath: 'calendarDate', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'healthSampleChunks',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'provider', order: 'ASCENDING' },
                    { fieldPath: 'calendarDate', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'healthSampleChunks',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'metricId', order: 'ASCENDING' },
                    { fieldPath: 'calendarDate', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
        ]));
        expect(config.fieldOverrides).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'healthSourceRecords',
                fieldPath: '*',
                ttl: false,
                indexes: [],
            },
            {
                collectionGroup: 'healthSourceRecords',
                fieldPath: 'calendarDate',
                ttl: false,
                indexes: [
                    { order: 'ASCENDING', queryScope: 'COLLECTION' },
                    { order: 'DESCENDING', queryScope: 'COLLECTION' },
                ],
            },
            {
                collectionGroup: 'healthSampleChunks',
                fieldPath: '*',
                ttl: false,
                indexes: [],
            },
            {
                collectionGroup: 'healthSampleChunks',
                fieldPath: 'calendarDate',
                ttl: false,
                indexes: [
                    { order: 'ASCENDING', queryScope: 'COLLECTION' },
                    { order: 'DESCENDING', queryScope: 'COLLECTION' },
                ],
            },
            {
                collectionGroup: 'healthSyncState',
                fieldPath: '*',
                ttl: false,
                indexes: [],
            },
        ]));
        expect(config.fieldOverrides.some(override => (
            (override.collectionGroup === 'healthSourceRecords'
                || override.collectionGroup === 'healthSampleChunks'
                || override.collectionGroup === 'healthSyncState')
            && override.ttl === true
        ))).toBe(false);
    });

    it('exempts only Sleep payloads while retaining provider and time queries', () => {
        const config = loadFirestoreIndexes();
        const overrides = config.fieldOverrides.filter(field => field.collectionGroup === 'sleepSessions');

        const payloads = [
            'sportsLibData', 'stages', 'respirationSamples', 'spo2Samples', 'hrvSamples', 'providerFields', 'score',
        ];

        // Keep automatic ordering for startTimeMs, endTimeMs, sleepDate and source.provider.
        expect(overrides).toHaveLength(payloads.length);

        for (const fieldPath of payloads) {
            expect(overrides).toContainEqual({ collectionGroup: 'sleepSessions', fieldPath, ttl: false, indexes: [] });
        }

        expect(config.indexes).toContainEqual({
            collectionGroup: 'sleepSessions',
            queryScope: 'COLLECTION',
            fields: [
                { fieldPath: 'source.provider', order: 'ASCENDING' },
                { fieldPath: 'sleepDate', order: 'ASCENDING' },
                { fieldPath: '__name__', order: 'ASCENDING' },
            ],
        });
    });

    it('supports dated plan overlays, bounded indexing, deletion fencing, and expiring mutation receipts', () => {
        const config = loadFirestoreIndexes();

        expect(config.indexes).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'scheduledWorkouts',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'planId', order: 'ASCENDING' },
                    { fieldPath: 'localDate', order: 'ASCENDING' },
                    { fieldPath: 'lifecycle', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
            {
                collectionGroup: 'scheduledWorkouts',
                queryScope: 'COLLECTION',
                fields: [
                    { fieldPath: 'planId', order: 'ASCENDING' },
                    { fieldPath: 'lifecycle', order: 'ASCENDING' },
                    { fieldPath: '__name__', order: 'ASCENDING' },
                ],
                density: 'SPARSE_ALL',
            },
        ]));
        expect(config.fieldOverrides).toContainEqual({
            collectionGroup: 'mutationReceipts',
            fieldPath: 'expireAt',
            ttl: true,
            indexes: [],
        });
        expect(config.fieldOverrides).toEqual(expect.arrayContaining([
            {
                collectionGroup: 'scheduledWorkouts',
                fieldPath: 'structure',
                ttl: false,
                indexes: [],
            },
            {
                collectionGroup: 'revisions',
                fieldPath: 'snapshot',
                ttl: false,
                indexes: [],
            },
            {
                collectionGroup: 'chunks',
                fieldPath: 'payloadBase64',
                ttl: false,
                indexes: [],
            },
        ]));
    });

    it('supports bounded provider batch grouping on delivery queue leaves', () => {
        expect(loadFirestoreIndexes().indexes).toContainEqual({
            collectionGroup: 'trainingDeliveryQueue',
            queryScope: 'COLLECTION',
            fields: [
                { fieldPath: 'kind', order: 'ASCENDING' },
                { fieldPath: 'uid', order: 'ASCENDING' },
                { fieldPath: 'provider', order: 'ASCENDING' },
                { fieldPath: 'destinationKey', order: 'ASCENDING' },
                { fieldPath: 'operationKind', order: 'ASCENDING' },
                { fieldPath: 'dueAtMs', order: 'ASCENDING' },
            ],
        });
    });
});


describe('inactivity retention indexes', () => {
    it('declares due-episode collection-group scanning, retained receipts, and bounded billing/cleanup checks', () => {
        const configuration = loadFirestoreIndexes();
        expect(configuration.fieldOverrides).toEqual(expect.arrayContaining([
            expect.objectContaining({ collectionGroup: 'inactivityRetention', fieldPath: 'state', indexes: expect.arrayContaining([
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ]) }),
            expect.objectContaining({ collectionGroup: 'inactivityRetention', fieldPath: 'nextCheckAt', indexes: expect.arrayContaining([
                { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
            ]) }),
            { collectionGroup: 'inactivityRetention', fieldPath: 'expireAt', ttl: true, indexes: [] },
        ]));

        for (const [collectionGroup, fields] of [['stripeBillingJobs', ['uid', 'state']], ['userDeletionTombstones', ['source', 'cleanupStatus']]]) {
            expect(configuration.indexes).toContainEqual({ collectionGroup, queryScope: 'COLLECTION',
                fields: (fields as string[]).map(fieldPath => ({ fieldPath, order: 'ASCENDING' })) });
        }
    });
});
