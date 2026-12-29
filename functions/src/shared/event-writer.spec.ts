import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventWriter, FirestoreAdapter, LogAdapter } from './event-writer';
import { ProviderImportDuplicateError } from './provider-import-duplicate';

function containsKeyRecursively(value: unknown, targetKey: string): boolean {
    if (value === null || value === undefined) {
        return false;
    }

    if (Array.isArray(value)) {
        return value.some(item => containsKeyRecursively(item, targetKey));
    }

    if (typeof value !== 'object') {
        return false;
    }

    const record = value as Record<string, unknown>;

    if (Object.prototype.hasOwnProperty.call(record, targetKey)) {
        return true;
    }

    return Object.values(record).some(item => containsKeyRecursively(item, targetKey));
}




describe('EventWriter', () => {
    let adapter: FirestoreAdapter;
    let storageAdapter: any;
    let writer: EventWriter;
    let eventMock: any;
    let activityMock: any;
    let streamMock: any;

    beforeEach(() => {
        adapter = {
            setDoc: vi.fn().mockResolvedValue(undefined),
            createBlob: vi.fn((data) => data), // Simple pass-through for mock
            generateID: vi.fn().mockReturnValue('generated-id'),
        };
        storageAdapter = {
            uploadFile: vi.fn().mockResolvedValue(undefined),
            getBucketName: vi.fn().mockReturnValue('quantified-self-io'),
        };
        writer = new EventWriter(adapter, storageAdapter);

        streamMock = {
            type: 'heartrate',
            data: [1, 2, 3],
            toJSON: () => ({ type: 'heartrate', data: [1, 2, 3] }),
        };

        activityMock = {
            getID: vi.fn().mockReturnValue('activity-1'),
            setID: vi.fn(),
            toJSON: vi.fn().mockReturnValue({ id: 'activity-1', streams: {} }),
            getAllExportableStreams: vi.fn().mockReturnValue([streamMock]),
        };

        eventMock = {
            getID: vi.fn().mockReturnValue('event-1'),
            setID: vi.fn(),
            getActivities: vi.fn().mockReturnValue([activityMock]),
            toJSON: vi.fn().mockReturnValue({ id: 'event-1', activities: [] }),
            startDate: new Date(),
        };
    });

    it('leaves source documents and original files untouched for a verified provider duplicate', async () => {
        const duplicate = new ProviderImportDuplicateError('event-1');
        adapter.prepareTrainingLoad = vi.fn().mockRejectedValue(duplicate);
        const logger: LogAdapter = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const guardedWriter = new EventWriter(adapter, storageAdapter, undefined, logger);
        await expect(guardedWriter.writeAllEventData('user-1', eventMock, {
            data: Buffer.from('synthetic'), extension: 'fit', startDate: new Date(0),
        })).rejects.toBe(duplicate);
        expect(adapter.setDoc).not.toHaveBeenCalled();
        expect(storageAdapter.uploadFile).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('does not launch source writes when the original-file upload fails', async () => {
        storageAdapter.uploadFile.mockRejectedValue(new Error('upload interrupted'));
        await expect(writer.writeAllEventData('user', eventMock, {
            data: new Uint8Array([1]), extension: 'fit', startDate: new Date(),
        })).rejects.toThrow('upload interrupted');
        expect(adapter.setDoc).not.toHaveBeenCalled();
    });

    it('freezes load identity before source writes and propagates a final metadata failure', async () => {
        const persist = vi.fn(async () => {
            expect(adapter.setDoc).toHaveBeenCalled();
            throw new Error('source changed');
        });

        adapter.prepareTrainingLoad = vi.fn(async parsed => {
            expect(adapter.setDoc).not.toHaveBeenCalled();
            expect(parsed).toBe(eventMock);

            return persist;
        });
        await expect(writer.writeAllEventData('user-1', eventMock)).rejects.toThrow('source changed');
        expect(adapter.prepareTrainingLoad).toHaveBeenCalledOnce();
        expect(persist).toHaveBeenCalledOnce();
    });
    it.each(['prepare', 'source', 'finalize'] as const)('preserves a history lifecycle skip during %s without logging a write failure', async phase => {
        const skipped = Object.assign(new Error('History import was superseded'), { name: 'HistoryLifecycleChangedError' });
        const logger: LogAdapter = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const guardedWriter = new EventWriter(adapter, storageAdapter, undefined, logger);

        if (phase === 'source') adapter.setDoc = vi.fn().mockRejectedValue(skipped);
        adapter.prepareTrainingLoad = vi.fn(async () => {
            if (phase === 'prepare') throw skipped;

            return async () => { if (phase === 'finalize') throw skipped; };
        });
        await expect(guardedWriter.writeAllEventData('user-1', eventMock)).rejects.toBe(skipped);
        expect(logger.error).not.toHaveBeenCalled();

        if (phase === 'prepare') expect(adapter.setDoc).not.toHaveBeenCalled();
    });

    it('never starts private activity writes if the parent loses authorization', async () => {
        const denied = new Error('Removed during import');
        denied.name = 'HistoryLifecycleChangedError';
        vi.mocked(adapter.setDoc).mockImplementation(async path => {
            if (path[2] === 'events') throw denied;
        });
        await expect(writer.writeAllEventData('user-1', eventMock, {
            data: Buffer.from('synthetic'), extension: 'tcx', startDate: new Date(0), privateWorkout: true,
        })).rejects.toBe(denied);
        expect(adapter.setDoc).toHaveBeenCalledExactlyOnceWith(
            ['users', 'user-1', 'events', 'event-1'], expect.objectContaining({ privateWorkout: true }),
        );
    });

    it('should write activities, streams, and event in order', async () => {
        await writer.writeAllEventData('user-1', eventMock);

        // Verify calls
        const setDocFn = adapter.setDoc as any;

        // 1. Activity write
        expect(setDocFn).toHaveBeenCalledWith(
            ['users', 'user-1', 'activities', 'activity-1'],
            expect.objectContaining({
                id: 'activity-1',
                userID: 'user-1',
                eventID: 'event-1'
            })
        );

        // 2. Stream write
        // 2. Stream write - SHOULD NOT BE CALLED ANYMORE
        expect(setDocFn).not.toHaveBeenCalledWith(
            expect.arrayContaining(['streams']),
            expect.anything()
        );

        // 3. Event write
        expect(setDocFn).toHaveBeenCalledWith(
            ['users', 'user-1', 'events', 'event-1'],
            expect.objectContaining({ id: 'event-1' })
        );
    });

    it('should include shared app event tags that sports-lib omits from toJSON', async () => {
        eventMock.tags = [' Race ', 'race', '2026'];
        eventMock.benchmarkReviewTags = ['Legacy'];
        eventMock.toJSON.mockReturnValue({
            id: 'event-1',
            benchmarkReviewTags: ['Serialized legacy'],
        });

        await writer.writeAllEventData('user-1', eventMock);

        const eventWrite = vi.mocked(adapter.setDoc).mock.calls.find(([path]) => path[2] === 'events');
        expect(eventWrite).toEqual([
            ['users', 'user-1', 'events', 'event-1'],
            expect.objectContaining({ tags: ['Race', '2026'] }),
        ]);
        expect(eventWrite?.[1]).not.toHaveProperty('benchmarkReviewTags');
    });

    it('should strip malformed serialized tag fields', async () => {
        eventMock.toJSON.mockReturnValue({
            id: 'event-1',
            tags: { injected: true },
            benchmarkReviewTags: 'not-a-list',
        });

        await writer.writeAllEventData('user-1', eventMock);

        const eventWrite = vi.mocked(adapter.setDoc).mock.calls.find(([path]) => path[2] === 'events');
        expect(eventWrite?.[1]).not.toHaveProperty('tags');
        expect(eventWrite?.[1]).not.toHaveProperty('benchmarkReviewTags');
    });

    it.each([undefined, 'users/user-1/events/event-1/sources/digest/original.fit'])('retains the uploaded original location (%s)', async retainedPath => {
        const originalFile = {
            data: Buffer.from('test'),
            extension: 'fit',
            startDate: new Date(),
            originalFilename: 'test.fit',
        };

        storageAdapter.uploadFile.mockResolvedValueOnce({ path: retainedPath, generation: '101' });
        const saved = await writer.writeAllEventData('user-1', eventMock, originalFile);
        expect(saved[0].path).toBe(retainedPath ?? 'users/user-1/events/event-1/original.fit');

        expect(storageAdapter.uploadFile).toHaveBeenCalledWith(
            'users/user-1/events/event-1/original.fit',
            originalFile.data
        );

        const setDocFn = adapter.setDoc as any;
        expect(setDocFn).toHaveBeenCalledWith(
            ['users', 'user-1', 'events', 'event-1'],
            expect.objectContaining({
                originalFile: expect.objectContaining({
                    path: retainedPath ?? 'users/user-1/events/event-1/original.fit',
                    bucket: 'quantified-self-io',
                    generation: '101',
                    startDate: originalFile.startDate,
                    originalFilename: 'test.fit',
                }),
                originalFiles: expect.arrayContaining([
                    expect.objectContaining({
                        path: retainedPath ?? 'users/user-1/events/event-1/original.fit',
                        bucket: 'quantified-self-io',
                        generation: '101',
                        startDate: originalFile.startDate,
                        originalFilename: 'test.fit',
                    })
                ])
            })
        );
    });

    it('should upload multiple files with indexed naming', async () => {
        const file1: any = { data: 'data1', extension: 'fit', startDate: new Date() };
        const file2: any = { data: 'data2', extension: 'gpx', startDate: new Date() };
        storageAdapter.uploadFile
            .mockResolvedValueOnce({ generation: 201 })
            .mockResolvedValueOnce({ generation: '202' });

        await writer.writeAllEventData('user-1', eventMock, [file1, file2]);

        // Check first file upload
        expect(storageAdapter.uploadFile).toHaveBeenCalledWith(
            'users/user-1/events/event-1/original_0.fit',
            'data1'
        );
        // Check second file upload
        expect(storageAdapter.uploadFile).toHaveBeenCalledWith(
            'users/user-1/events/event-1/original_1.gpx',
            'data2'
        );

        const setDocFn = adapter.setDoc as any;
        expect(setDocFn).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({
                originalFiles: expect.arrayContaining([
                    expect.objectContaining({
                        path: 'users/user-1/events/event-1/original_0.fit',
                        generation: '201',
                    }),
                    expect.objectContaining({
                        path: 'users/user-1/events/event-1/original_1.gpx',
                        generation: '202',
                    })
                ])
            })
        );
    });

    it('should preserve existing originalFile/originalFiles metadata when not uploading new files', async () => {
        const existingOriginalFile = {
            path: 'path/to/existing.fit',
            bucket: 'bucket',
            startDate: new Date(),
            originalFilename: 'existing.fit'
        };

        const existingOriginalFiles = [existingOriginalFile];

        eventMock.toJSON.mockReturnValue({
            id: 'event-1',
            originalFile: existingOriginalFile,
            originalFiles: existingOriginalFiles,
            activities: []
        });

        // Mock accessing properties on the event object itself as well (since the writer checks event.originalFiles)
        eventMock.originalFile = existingOriginalFile;
        eventMock.originalFiles = existingOriginalFiles;

        await writer.writeAllEventData('user-1', eventMock);
        // Important: Pass undefined for originalFiles argument

        const setDocFn = adapter.setDoc as any;
        expect(setDocFn).toHaveBeenCalledWith(
            ['users', 'user-1', 'events', 'event-1'],
            expect.objectContaining({
                originalFile: existingOriginalFile,
                originalFiles: existingOriginalFiles
            })
        );
    });

    it('should generate IDs if missing', async () => {
        eventMock.getID.mockReturnValue(null);
        activityMock.getID.mockReturnValue(null);

        await writer.writeAllEventData('user-1', eventMock);

        expect(adapter.generateID).toHaveBeenCalled();
        expect(eventMock.setID).toHaveBeenCalledWith('generated-id');
        expect(activityMock.setID).toHaveBeenCalledWith('generated-id');
    });

    it('should NOT write streams even if large', async () => {
        // Streams are no longer written, so this test just ensures no stream writes occur
        await writer.writeAllEventData('user-1', eventMock);
        const setDocFn = adapter.setDoc as any;
        const streamCall = setDocFn.mock.calls.find((call: any) => call[0].includes('streams'));
        expect(streamCall).toBeUndefined();
    });

    it('should strip streams from activity document', async () => {
        activityMock.toJSON.mockReturnValue({
            id: 'activity-1',
            streams: [{ type: 'Power', values: [100, 200] }],
            laps: [{ split: 1, streams: [{ type: 'Pace', values: [1, 2] }] }],
            nested: {
                deep: {
                    streams: [{ type: 'HR', values: [150, 151] }],
                },
            },
        });

        await writer.writeAllEventData('user-1', eventMock);
        const setDocFn = adapter.setDoc as any;

        // Find the activity write call
        const activityCall = setDocFn.mock.calls.find((call: any) =>
            call[0].includes('activities') && !call[0].includes('streams')
        );

        expect(activityCall).toBeTruthy();
        const activityData = activityCall[1];
        expect(containsKeyRecursively(activityData, 'streams')).toBe(false);
        expect(activityData.id).toBe('activity-1');
    });

    it('should overwrite conflicting activity ownership fields with the trusted write context', async () => {
        activityMock.toJSON.mockReturnValue({
            id: 'activity-1',
            userID: 'spoofed-user',
            eventID: 'spoofed-event',
            eventStartDate: new Date('2020-01-01T00:00:00.000Z'),
            streams: [{ type: 'Power', values: [100, 200] }],
        });

        await writer.writeAllEventData('user-1', eventMock);
        const setDocFn = adapter.setDoc as any;

        const activityCall = setDocFn.mock.calls.find((call: any) =>
            call[0][0] === 'users' && call[0][1] === 'user-1' && call[0][2] === 'activities'
        );

        expect(activityCall).toBeTruthy();
        expect(activityCall[1]).toEqual(expect.objectContaining({
            id: 'activity-1',
            userID: 'user-1',
            eventID: 'event-1',
            eventStartDate: eventMock.startDate,
        }));
        expect(activityCall[1]).not.toEqual(expect.objectContaining({
            userID: 'spoofed-user',
            eventID: 'spoofed-event',
        }));
    });

    it('writes only validated source provenance bound to the final saved activity ID', async () => {
        const sourceIdentity = { version: 1, activityId: 'activity-1', startMs: 1000, endMs: 61000, importedType: 'Yoga' };
        activityMock.sourceIdentity = sourceIdentity;
        activityMock.toJSON.mockReturnValue({ id: 'activity-1', sourceIdentity: { privateCanary: 'untrusted' } });
        await writer.writeAllEventData('user-1', eventMock);
        const activityWrite = vi.mocked(adapter.setDoc).mock.calls.find(([path]) => path[2] === 'activities')![1];
        expect(activityWrite).toHaveProperty('sourceIdentity', sourceIdentity);
        expect(JSON.stringify(activityWrite)).not.toContain('untrusted');
        vi.mocked(adapter.setDoc).mockClear();
        activityMock.sourceIdentity = { ...sourceIdentity, activityId: 'foreign-id' };
        await writer.writeAllEventData('user-1', eventMock);
        expect(vi.mocked(adapter.setDoc).mock.calls.find(([path]) => path[2] === 'activities')![1]).not.toHaveProperty('sourceIdentity');
    });

    it('should persist sourceActivityKey when available on activity instance', async () => {
        activityMock.sourceActivityKey = 'sha256:signature:0';
        activityMock.toJSON.mockReturnValue({
            id: 'activity-1',
            streams: [{ type: 'Power', values: [100, 200] }],
        });

        await writer.writeAllEventData('user-1', eventMock);
        const setDocFn = adapter.setDoc as any;

        const activityCall = setDocFn.mock.calls.find((call: any) =>
            call[0][0] === 'users' && call[0][1] === 'user-1' && call[0][2] === 'activities'
        );

        expect(activityCall).toBeTruthy();
        expect(activityCall[1]).toEqual(expect.objectContaining({
            sourceActivityKey: 'sha256:signature:0',
        }));
    });

    it('should strip activities from event document', async () => {
        // Ensure the mock returns activities initially so we can verify they are removed
        eventMock.toJSON.mockReturnValue({
            id: 'event-1',
            activities: [{ id: 'activity-1' }],
            details: {
                streams: [{ type: 'Power', values: [100, 200] }],
            },
        });

        await writer.writeAllEventData('user-1', eventMock);
        const setDocFn = adapter.setDoc as any;

        // Find the event write call (shortest path ending in event-1)
        const eventCall = setDocFn.mock.calls.find((call: any) =>
            call[0].length === 4 && call[0][3] === 'event-1'
        );

        expect(eventCall).toBeTruthy();
        const eventData = eventCall[1];
        expect(eventData).not.toHaveProperty('activities');
        expect(containsKeyRecursively(eventData, 'streams')).toBe(false);
        expect(eventData.id).toBe('event-1');
    });

    describe('LogAdapter', () => {
        let mockLogger: LogAdapter;

        beforeEach(() => {
            mockLogger = {
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
        });

        it('should use custom logger when provided', async () => {
            const writerWithLogger = new EventWriter(adapter, storageAdapter, undefined, mockLogger);
            await writerWithLogger.writeAllEventData('user-1', eventMock);

            expect(mockLogger.info).toHaveBeenCalled();
        });

        it('should log info on successful write', async () => {
            const writerWithLogger = new EventWriter(adapter, storageAdapter, undefined, mockLogger);
            await writerWithLogger.writeAllEventData('user-1', eventMock);

            // Should log at start
            expect(mockLogger.info).toHaveBeenCalledWith(
                'writeAllEventData called',
                expect.objectContaining({ userID: 'user-1', eventID: 'event-1' })
            );
        });

        it('should log info during file upload', async () => {
            const writerWithLogger = new EventWriter(adapter, storageAdapter, undefined, mockLogger);

            const originalFile = {
                data: Buffer.from('test'),
                extension: 'fit',
                startDate: new Date(),
            };

            await writerWithLogger.writeAllEventData('user-1', eventMock, originalFile);

            // Should log upload progress
            expect(mockLogger.info).toHaveBeenCalledWith(
                expect.stringContaining('Uploading file'),
                expect.any(String)
            );
            // Should log upload complete
            expect(mockLogger.info).toHaveBeenCalledWith(
                expect.stringContaining('All uploads complete')
            );
        });

        it('should log info when no storage adapter is provided', async () => {
            const writerWithoutStorage = new EventWriter(adapter, undefined, undefined, mockLogger);

            const originalFile = {
                data: Buffer.from('test'),
                extension: 'fit',
                startDate: new Date(),
            };

            await writerWithoutStorage.writeAllEventData('user-1', eventMock, originalFile);

            expect(mockLogger.info).toHaveBeenCalledWith(
                expect.stringContaining('Skipping file upload'),
                expect.any(String),
                expect.any(Boolean)
            );
            expect(mockLogger.warn).not.toHaveBeenCalled();
        });

        it.each([true, false])('logs skipped uploads at info when no new files are supplied (storage adapter: %s)', async hasStorageAdapter => {
            const writerWithoutFiles = new EventWriter(adapter, hasStorageAdapter ? storageAdapter : undefined, undefined, mockLogger);

            await writerWithoutFiles.writeAllEventData('user-1', eventMock);

            expect(mockLogger.info).toHaveBeenCalledWith('Skipping file upload.', 'storageAdapter:', hasStorageAdapter);
            expect(mockLogger.warn).not.toHaveBeenCalled();
            expect(storageAdapter.uploadFile).not.toHaveBeenCalled();
        });

        it('should log error when write fails', async () => {
            const failingAdapter: FirestoreAdapter = {
                setDoc: vi.fn().mockRejectedValue(new Error('Firestore write failed')),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithFailingAdapter = new EventWriter(failingAdapter, undefined, undefined, mockLogger);

            await expect(writerWithFailingAdapter.writeAllEventData('user-1', eventMock))
                .rejects.toThrow('Could not write event data');

            expect(mockLogger.error).toHaveBeenCalled();
        });

        it.each(['EventWriteSkippedForDeletedUserError', 'EventWriteSkippedForDeletedEventError'])(
            'should rethrow deletion write aborts without wrapping them (%s)', async name => {
            const deletionSkipError = Object.assign(new Error('deleted'), {
                name,
            });

            const failingAdapter: FirestoreAdapter = {
                setDoc: vi.fn().mockRejectedValue(deletionSkipError),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithFailingAdapter = new EventWriter(failingAdapter, undefined, undefined, mockLogger);

            await expect(writerWithFailingAdapter.writeAllEventData('user-1', eventMock))
                .rejects.toBe(deletionSkipError);

            expect(mockLogger.error).not.toHaveBeenCalled();
        });

        it('waits for sibling writes to settle before surfacing a deletion-guard rejection', async () => {
            const deletionSkipError = Object.assign(new Error('deletion started'), {
                name: 'EventWriteSkippedForDeletedUserError',
            });

            let resolveActivityWrite: (() => void) | undefined;

            const activityWrite = new Promise<void>((resolve) => {
                resolveActivityWrite = resolve;
            });

            const adapterWithLateActivityWrite: FirestoreAdapter = {
                setDoc: vi.fn((path: string[]) => (
                    path[2] === 'activities'
                        ? activityWrite
                        : Promise.reject(deletionSkipError)
                )),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithLateActivityWrite = new EventWriter(
                adapterWithLateActivityWrite,
                undefined,
                undefined,
                mockLogger,
            );

            const writePromise = writerWithLateActivityWrite.writeAllEventData('user-1', eventMock);

            await Promise.resolve();
            let settled = false;
            void writePromise.then(
                () => { settled = true; },
                () => { settled = true; },
            );
            await Promise.resolve();
            expect(settled).toBe(false);

            resolveActivityWrite?.();
            await expect(writePromise).rejects.toBe(deletionSkipError);
        });

        it('should warn with document path and undefined fields when Firestore rejects undefined values', async () => {
            const firestoreUndefinedError = new Error(
                'Value for argument "data" is not a valid Firestore document. Cannot use "undefined" as a Firestore value.'
            );

            const conditionalFailingAdapter: FirestoreAdapter = {
                setDoc: vi.fn().mockImplementation(async (path: string[]) => {
                    if (path[2] === 'events') {
                        throw firestoreUndefinedError;
                    }

                    return undefined;
                }),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithLogger = new EventWriter(conditionalFailingAdapter, undefined, undefined, mockLogger);

            eventMock.toJSON.mockReturnValue({
                id: 'event-1',
                activities: [],
                events: {
                    6: {
                        'Jump Event': {
                            jumpData: {
                                height: undefined,
                            },
                        },
                    },
                },
            });

            let errorMessage = '';

            try {
                await writerWithLogger.writeAllEventData('user-1', eventMock);
            } catch (error) {
                errorMessage = (error as Error).message;
            }

            expect(errorMessage).toContain('Firestore write failed for users/user-1/events/event-1');
            expect(errorMessage).toContain('events.6.Jump Event.jumpData.height');
            expect(mockLogger.warn).toHaveBeenCalledWith(
                'Firestore write payload contains undefined values',
                expect.objectContaining({
                    documentPath: 'users/user-1/events/event-1',
                    undefinedFieldPaths: expect.arrayContaining(['events.6.Jump Event.jumpData.height']),
                })
            );
        });

        it('should not append undefined field paths when Firestore error is DEADLINE_EXCEEDED', async () => {
            const deadlineExceededError = new Error(
                '4 DEADLINE_EXCEEDED: Deadline exceeded after 65.218s'
            );

            const conditionalFailingAdapter: FirestoreAdapter = {
                setDoc: vi.fn().mockImplementation(async (path: string[]) => {
                    if (path[2] === 'events') {
                        throw deadlineExceededError;
                    }

                    return undefined;
                }),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithLogger = new EventWriter(conditionalFailingAdapter, undefined, undefined, mockLogger);

            eventMock.toJSON.mockReturnValue({
                id: 'event-1',
                activities: [],
                events: {
                    6: {
                        'Jump Event': {
                            jumpData: {
                                height: undefined,
                            },
                        },
                    },
                },
            });

            let errorMessage = '';

            try {
                await writerWithLogger.writeAllEventData('user-1', eventMock);
            } catch (error) {
                errorMessage = (error as Error).message;
            }

            expect(errorMessage).toContain('Could not write event data: Firestore write failed for users/user-1/events/event-1: 4 DEADLINE_EXCEEDED: Deadline exceeded after 65.218s.');
            expect(errorMessage).not.toContain('Undefined field paths:');
        });

        it('should not append undefined field paths for unrelated errors that mention undefined', async () => {
            const unrelatedUndefinedError = new Error('Invalid argument: undefined is not allowed by downstream service');

            const conditionalFailingAdapter: FirestoreAdapter = {
                setDoc: vi.fn().mockImplementation(async (path: string[]) => {
                    if (path[2] === 'events') {
                        throw unrelatedUndefinedError;
                    }

                    return undefined;
                }),
                createBlob: vi.fn((data) => data),
                generateID: vi.fn().mockReturnValue('generated-id'),
            };

            const writerWithLogger = new EventWriter(conditionalFailingAdapter, undefined, undefined, mockLogger);

            eventMock.toJSON.mockReturnValue({
                id: 'event-1',
                activities: [],
                events: {
                    6: {
                        'Jump Event': {
                            jumpData: {
                                height: undefined,
                            },
                        },
                    },
                },
            });

            let errorMessage = '';

            try {
                await writerWithLogger.writeAllEventData('user-1', eventMock);
            } catch (error) {
                errorMessage = (error as Error).message;
            }

            expect(errorMessage).toContain('Could not write event data: Firestore write failed for users/user-1/events/event-1: Invalid argument: undefined is not allowed by downstream service.');
            expect(errorMessage).not.toContain('Undefined field paths:');
            expect(mockLogger.warn).toHaveBeenCalledWith(
                'Firestore write payload contains undefined values',
                expect.objectContaining({
                    documentPath: 'users/user-1/events/event-1',
                    undefinedFieldPaths: expect.arrayContaining(['events.6.Jump Event.jumpData.height']),
                })
            );
        });

        it('should use default console logger when no logger is provided', async () => {
            // Spy on console methods
            const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => { });

            const writerWithDefaultLogger = new EventWriter(adapter, storageAdapter);
            await writerWithDefaultLogger.writeAllEventData('user-1', eventMock);

            // Default logger should use console.log for info
            expect(consoleSpy).toHaveBeenCalled();

            consoleSpy.mockRestore();
        });
    });
});
