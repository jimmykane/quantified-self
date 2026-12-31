import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { createEnvironmentInjector, DestroyRef, EnvironmentInjector, TransferState } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PUBLIC_RELEASES_SNAPSHOT_URL, PUBLIC_RELEASES_TRANSFER_STATE_KEY, type PublicReleasePost } from './public-releases-snapshot';
import { AppWhatsNewService, ChangelogPost, coerceChangelogPostDate } from './app.whats-new.service';
import { AppAuthService } from '../authentication/app.auth.service';
import { AppUserService } from './app.user.service';
import { Firestore, collectionData, Timestamp } from 'app/firebase/firestore';
import { LoggerService } from './logger.service';
import { of, BehaviorSubject, Subject, throwError } from 'rxjs';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { Privacy } from '@sports-alliance/sports-lib';
import { AppUserInterface } from '../models/app-user.interface';

import { AppWhatsNewLocalStorageService } from './storage/app.whats-new.local.storage.service';

// Mock Firestore functions
vi.mock('app/firebase/firestore', () => {
    class MockFirestore { }
    class MockTimestamp {
        constructor(
            public seconds = 0,
            public nanoseconds = 0
        ) { }

        toDate() {
            return new Date((this.seconds * 1000) + Math.floor(this.nanoseconds / 1_000_000));
        }
    }
    return {
        collection: vi.fn(),
        collectionData: vi.fn(() => of([])),
        query: vi.fn(() => ({})),
        orderBy: vi.fn(),
        where: vi.fn(),
        Firestore: MockFirestore,
        Timestamp: MockTimestamp
    };
});

describe('AppWhatsNewService', () => {
    let service: AppWhatsNewService;
    let authServiceMock: any;
    let userServiceMock: any;
    let firestoreMock: any;
    let loggerServiceMock: any;
    let localStorageMock: any;

    const userSubject = new BehaviorSubject<any>(null);
    const collectionDataMock = vi.mocked(collectionData);
    const getSnapshot = vi.fn();

    const publishedPosts: PublicReleasePost[] = [
        { id: 'release', title: 'Release', description: 'Changes', date: '2026-12-19T00:00:00Z', published: true, type: 'minor' },
    ];

    beforeEach(() => {
        userSubject.next(null);
        collectionDataMock.mockClear();
        collectionDataMock.mockReturnValue(of([]));
        getSnapshot.mockReset().mockReturnValue(throwError(() => new Error('Missing local snapshot')));
        authServiceMock = {
            user$: userSubject.asObservable(),
            user: () => userSubject.getValue()
        };

        userServiceMock = {
            updateUserProperties: vi.fn().mockResolvedValue(true)
        };

        firestoreMock = {};

        loggerServiceMock = {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        };

        localStorageMock = {
            getItem: vi.fn(),
            setItem: vi.fn()
        };

        TestBed.configureTestingModule({
            providers: [
                AppWhatsNewService,
                { provide: AppAuthService, useValue: authServiceMock },
                { provide: AppUserService, useValue: userServiceMock },
                { provide: Firestore, useValue: firestoreMock },
                { provide: HttpClient, useValue: { get: getSnapshot } },
                { provide: LoggerService, useValue: loggerServiceMock },
                { provide: AppWhatsNewLocalStorageService, useValue: localStorageMock }
            ]
        });
    });

    it('should be created', () => {
        service = TestBed.inject(AppWhatsNewService);
        expect(service).toBeTruthy();
    });

    it('hydrates the resolver and feed immediately, then refreshes published posts from Firestore', async () => {
        const posts: PublicReleasePost[] = [{ id: 'release', title: 'Release', description: 'Changes', date: '2026-11-04T00:00:00Z', published: true, type: 'minor' }];
        const transferState = TestBed.inject(TransferState);
        transferState.set(PUBLIC_RELEASES_TRANSFER_STATE_KEY, posts);
        const livePosts = new Subject<ChangelogPost[]>();
        collectionDataMock.mockReturnValue(livePosts);
        service = TestBed.inject(AppWhatsNewService);

        expect(service.changelogs()).toEqual(posts);
        expect(transferState.hasKey(PUBLIC_RELEASES_TRANSFER_STATE_KEY)).toBe(false);
        await expect(firstValueFrom(service.getChangelogsOnceLoaded())).resolves.toEqual(posts);
        TestBed.tick();
        expect(service.changelogs()).toEqual(posts);
        expect(collectionDataMock).toHaveBeenCalledOnce();

        livePosts.next([{ ...posts[0], title: 'Live update' }]);
        expect(service.changelogs()[0].title).toBe('Live update');
    });

    it('resolves an anonymous client navigation from published notes despite a denied live listener', async () => {
        getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts }));
        collectionDataMock.mockReturnValue(throwError(() => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })));
        service = TestBed.inject(AppWhatsNewService);
        const result = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(result).resolves.toEqual(publishedPosts);
        expect(service.changelogs()).toEqual(publishedPosts);
        expect(service.loadStatus()).toBe('snapshot');
        expect(getSnapshot).toHaveBeenCalledExactlyOnceWith(PUBLIC_RELEASES_SNAPSHOT_URL);
        expect(collectionDataMock).toHaveBeenCalledWith(expect.anything(), { idField: 'id', waitForServer: true });
        expect(loggerServiceMock.warn).toHaveBeenCalledOnce();
    });

    it('keeps a slow public listener open after its fallback deadline', async () => {
        vi.useFakeTimers();

        try {
            getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts }));
            const live = new Subject<ChangelogPost[]>();
            collectionDataMock.mockReturnValue(live);
            service = TestBed.inject(AppWhatsNewService);
            const first = firstValueFrom(service.getChangelogsOnceLoaded());
            TestBed.tick();
            await expect(first).resolves.toEqual(publishedPosts);

            vi.advanceTimersByTime(10_000);
            expect(service.changelogs()).toEqual(publishedPosts);
            expect(service.loadStatus()).toBe('snapshot');

            const recovered = [{ ...publishedPosts[0], title: 'Recovered release' }];
            live.next(recovered);
            expect(service.changelogs()).toEqual(recovered);
            expect(service.loadStatus()).toBe('live');
            expect(collectionDataMock).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('resolves an unavailable state at the deadline and accepts a subsequent signed-in server result', async () => {
        vi.useFakeTimers();

        try {
            const live = new Subject<ChangelogPost[]>();
            collectionDataMock.mockReturnValue(live);
            userSubject.next({ uid: '123' });
            service = TestBed.inject(AppWhatsNewService);
            const first = firstValueFrom(service.getChangelogsOnceLoaded());
            TestBed.tick();

            vi.advanceTimersByTime(10_000);
            await expect(first).resolves.toEqual([]);
            expect(service.loadStatus()).toBe('unavailable');

            live.next(publishedPosts);
            expect(service.changelogs()).toEqual(publishedPosts);
            expect(service.loadStatus()).toBe('live');
            expect(collectionDataMock).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a late snapshot from replacing a recovered live result', () => {
        vi.useFakeTimers();

        try {
            const snapshot = new Subject<unknown>();
            const live = new Subject<ChangelogPost[]>();
            getSnapshot.mockReturnValue(snapshot);
            collectionDataMock.mockReturnValue(live);
            userSubject.next({ uid: '123' });
            service = TestBed.inject(AppWhatsNewService);
            TestBed.tick();
            vi.advanceTimersByTime(10_000);
            expect(getSnapshot).toHaveBeenCalledOnce();

            const recovered = [{ ...publishedPosts[0], title: 'Current release' }];
            live.next(recovered);
            snapshot.next({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts });
            snapshot.complete();
            expect(service.changelogs()).toEqual(recovered);
            expect(service.loadStatus()).toBe('live');
        } finally {
            vi.useRealTimers();
        }
    });

    it('marks notes as read once the live result arrives, never while a snapshot is displayed', async () => {
        TestBed.inject(TransferState).set(PUBLIC_RELEASES_TRANSFER_STATE_KEY, publishedPosts);
        const live = new Subject<ChangelogPost[]>();
        collectionDataMock.mockReturnValue(live);
        service = TestBed.inject(AppWhatsNewService);
        service.ensureChangelogsLoaded();
        service.markAsReadWhenLive(TestBed.inject(DestroyRef));
        TestBed.tick();
        expect(service.loadStatus()).toBe('snapshot');
        expect(localStorageMock.setItem).not.toHaveBeenCalled();

        live.next(publishedPosts);
        expect(localStorageMock.setItem).toHaveBeenCalledOnce();
        live.next([{ ...publishedPosts[0], title: 'New release' }]);
        expect(localStorageMock.setItem).toHaveBeenCalledOnce();
    });

    it('does not mark updates as read if the view is destroyed before the live result', () => {
        TestBed.inject(TransferState).set(PUBLIC_RELEASES_TRANSFER_STATE_KEY, publishedPosts);
        const live = new Subject<ChangelogPost[]>();
        collectionDataMock.mockReturnValue(live);
        service = TestBed.inject(AppWhatsNewService);
        service.ensureChangelogsLoaded();

        const view = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
        service.markAsReadWhenLive(view.get(DestroyRef));
        TestBed.tick();
        view.destroy();
        live.next(publishedPosts);
        expect(localStorageMock.setItem).not.toHaveBeenCalled();
    });

    it('retries a denied public listener when release notes are requested again', async () => {
        getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts }));
        const recovered = [{ ...publishedPosts[0], title: 'Live release' }];
        collectionDataMock.mockReturnValueOnce(throwError(() => new Error('Missing or insufficient permissions.')))
            .mockReturnValueOnce(of(recovered));
        service = TestBed.inject(AppWhatsNewService);
        const first = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(first).resolves.toEqual(publishedPosts);
        expect(service.loadStatus()).toBe('snapshot');

        await expect(firstValueFrom(service.getChangelogsOnceLoaded())).resolves.toEqual(publishedPosts);
        TestBed.tick();
        expect(service.changelogs()).toEqual(recovered);
        expect(service.loadStatus()).toBe('live');
        expect(collectionDataMock).toHaveBeenCalledTimes(2);
        expect(getSnapshot).toHaveBeenCalledOnce();
    });

    it('retains hydrated notes or the latest live notes when a subsequent listener error occurs', async () => {
        TestBed.inject(TransferState).set(PUBLIC_RELEASES_TRANSFER_STATE_KEY, publishedPosts);
        const live = new Subject<ChangelogPost[]>();
        collectionDataMock.mockReturnValue(live);
        service = TestBed.inject(AppWhatsNewService);
        await expect(firstValueFrom(service.getChangelogsOnceLoaded())).resolves.toEqual(publishedPosts);
        TestBed.tick();
        const latest = [{ ...publishedPosts[0], title: 'Current release' }];
        live.next(latest);
        expect(service.loadStatus()).toBe('live');
        live.error(new Error('Missing or insufficient permissions.'));
        expect(service.changelogs()).toEqual(latest);
        expect(service.loadStatus()).toBe('cached');
        expect(getSnapshot).not.toHaveBeenCalled();
    });

    it('resolves rather than cancelling navigation when neither snapshot nor live data is available', async () => {
        getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: [{ ...publishedPosts[0], published: false }] }));
        collectionDataMock.mockReturnValue(throwError(() => new Error('Missing or insufficient permissions.')));
        service = TestBed.inject(AppWhatsNewService);
        const result = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(result).resolves.toEqual([]);
        expect(service.loadStatus()).toBe('unavailable');
        expect(getSnapshot).toHaveBeenCalledOnce();
    });

    it('keeps admin drafts out of the public feed and resolver immediately after leaving admin mode', async () => {
        getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts }));
        const drafts = [{ ...publishedPosts[0], published: false, title: 'Private draft' }];
        collectionDataMock.mockReturnValueOnce(of(drafts)).mockReturnValue(throwError(() => new Error('Missing or insufficient permissions.')));
        userSubject.next({ uid: 'admin' });
        service = TestBed.inject(AppWhatsNewService);
        const releaseAdminMode = service.requestAdminMode();
        TestBed.tick();
        expect(service.changelogs()).toEqual(drafts);
        expect(getSnapshot).not.toHaveBeenCalled();
        service.ensureChangelogsLoaded();
        releaseAdminMode();
        expect(service.changelogs()).toEqual([]);
        expect(service.loadStatus()).toBe('idle');
        const publicResult = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(publicResult).resolves.toEqual(publishedPosts);
        expect(service.changelogs()).toEqual(publishedPosts);
        expect(service.loadStatus()).toBe('snapshot');
    });

    it('clears admin rows immediately across account changes even while an admin view is still open', async () => {
        const draft = { ...publishedPosts[0], published: false, title: 'Private draft' };
        getSnapshot.mockReturnValue(of({ version: 1, generatedAt: '2026-12-19T00:00:00Z', posts: publishedPosts }));
        collectionDataMock.mockReturnValueOnce(of([draft])).mockReturnValue(throwError(() => new Error('Missing or insufficient permissions.')));
        userSubject.next({ uid: 'admin-a' });
        service = TestBed.inject(AppWhatsNewService);
        const release = service.requestAdminMode();
        TestBed.tick();
        expect(service.changelogs()).toEqual([draft]);

        userSubject.next({ uid: 'admin-b' });
        expect(service.changelogs()).toEqual([]);
        expect(service.loadStatus()).toBe('idle');
        const newAdminResult = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(newAdminResult).resolves.toEqual([]);

        userSubject.next(null);
        expect(service.changelogs()).toEqual([]);
        const publicResult = firstValueFrom(service.getChangelogsOnceLoaded());
        TestBed.tick();
        await expect(publicResult).resolves.toEqual(publishedPosts);
        expect(service.changelogs()).toEqual(publishedPosts);
        release();
    });

    it('retries a failed admin listener when an admin view opens again', () => {
        const draft = { ...publishedPosts[0], published: false, title: 'Draft' };
        collectionDataMock.mockReturnValueOnce(throwError(() => new Error('Missing or insufficient permissions.')))
            .mockReturnValueOnce(of([draft]));
        userSubject.next({ uid: 'admin' });
        service = TestBed.inject(AppWhatsNewService);
        service.setAdminMode(true);
        TestBed.tick();
        expect(service.loadStatus()).toBe('unavailable');

        const release = service.requestAdminMode();
        TestBed.tick();
        expect(service.changelogs()).toEqual([draft]);
        expect(service.loadStatus()).toBe('live');
        expect(getSnapshot).not.toHaveBeenCalled();
        release();
    });

    it('should not subscribe to changelogs for a signed-out user until requested', () => {
        service = TestBed.inject(AppWhatsNewService);
        TestBed.tick();

        expect(collectionDataMock).not.toHaveBeenCalled();

        service.ensureChangelogsLoaded();
        TestBed.tick();

        expect(collectionDataMock).toHaveBeenCalledOnce();
    });

    it('should wait for the first Firestore result without confusing it with the idle empty state', () => {
        const firestoreResult = new Subject<ChangelogPost[]>();
        collectionDataMock.mockReturnValue(firestoreResult);
        service = TestBed.inject(AppWhatsNewService);
        TestBed.tick();
        const results: ChangelogPost[][] = [];

        service.getChangelogsOnceLoaded().subscribe(changelogs => results.push(changelogs));
        TestBed.tick();

        expect(results).toEqual([]);
        expect(collectionDataMock).toHaveBeenCalledOnce();

        firestoreResult.next([]);

        expect(results).toEqual([[]]);
    });

    it('should subscribe to changelogs automatically when a user signs in', () => {
        service = TestBed.inject(AppWhatsNewService);
        TestBed.tick();

        userSubject.next({ uid: '123' });
        TestBed.tick();

        expect(collectionDataMock).toHaveBeenCalledOnce();
    });

    it('should not restart the changelog query for signed-in profile updates', () => {
        service = TestBed.inject(AppWhatsNewService);
        userSubject.next({ uid: '123', displayName: 'Before' });
        TestBed.tick();

        userSubject.next({ uid: '123', displayName: 'After' });
        TestBed.tick();

        expect(collectionDataMock).toHaveBeenCalledOnce();
    });

    it('should keep admin mode enabled while scoped requests are active', () => {
        service = TestBed.inject(AppWhatsNewService);

        expect(service.isAdminMode()).toBe(false);

        const releaseFirst = service.requestAdminMode();
        const releaseSecond = service.requestAdminMode();

        expect(service.isAdminMode()).toBe(true);

        releaseFirst();
        expect(service.isAdminMode()).toBe(true);

        releaseFirst();
        expect(service.isAdminMode()).toBe(true);

        releaseSecond();
        expect(service.isAdminMode()).toBe(false);

        service.setAdminMode(true);
        const releaseScoped = service.requestAdminMode();
        service.setAdminMode(false);
        expect(service.isAdminMode()).toBe(true);

        releaseScoped();
        expect(service.isAdminMode()).toBe(false);
    });

    it('markAsRead should call updateUserProperties for authenticated user', async () => {
        service = TestBed.inject(AppWhatsNewService);
        userSubject.next({ uid: '123' });
        await service.markAsRead();
        expect(userServiceMock.updateUserProperties).toHaveBeenCalled();
    });

    it('markAsRead should persist lastSeenChangelogDate in app settings for authenticated users', async () => {
        const user = { uid: '123', settings: { appSettings: {} } };
        service = TestBed.inject(AppWhatsNewService);

        userSubject.next(user);
        await service.markAsRead();

        expect(userServiceMock.updateUserProperties).toHaveBeenCalledWith(user, {
            settings: {
                appSettings: {
                    lastSeenChangelogDate: expect.any(Date)
                }
            }
        });
    });

    it('markAsRead should call localStorage for guest user', async () => {
        service = TestBed.inject(AppWhatsNewService);
        userSubject.next(null);
        await service.markAsRead();
        expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
        expect(localStorageMock.setItem).toHaveBeenCalledWith('whats_new_last_seen', expect.any(String));
    });

    it('unreadCount should be 0 for guest users even with changelogs', () => {
        const mockPost: ChangelogPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'First release',
            date: new Timestamp(0, 0),
            published: true,
            type: 'minor'
        };

        collectionDataMock.mockReturnValue(of([mockPost]));
        service = TestBed.inject(AppWhatsNewService);

        expect(service.unreadCount()).toBe(0);
    });

    it('should not mark changelogs before account creation as unread for first-time users', () => {
        const mockPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'First release',
            date: new Date('2026-01-10T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-02-01T00:00:00Z'),
            settings: { appSettings: {} }
        });
        TestBed.flushEffects();

        expect(service.isUnread(mockPost)).toBe(false);
    });

    it('should still mark changelogs after account creation as unread for first-time users', () => {
        const mockPost = {
            id: '1',
            title: 'Release 1.1',
            description: 'New feature',
            date: new Date('2026-03-01T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-02-01T00:00:00Z'),
            settings: { appSettings: {} }
        });
        TestBed.flushEffects();

        expect(service.isUnread(mockPost)).toBe(true);
    });

    it('should prefer an explicit lastSeenChangelogDate over creationDate', () => {
        const olderPost = {
            id: '1',
            title: 'Release 1.1',
            description: 'Older release',
            date: new Date('2026-03-01T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        const newerPost = {
            id: '2',
            title: 'Release 1.2',
            description: 'Newer release',
            date: new Date('2026-03-10T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-02-01T00:00:00Z'),
            settings: {
                appSettings: {
                    lastSeenChangelogDate: { seconds: Date.parse('2026-03-05T00:00:00Z') / 1000 }
                }
            }
        });
        TestBed.flushEffects();

        expect(service.isUnread(olderPost)).toBe(false);
        expect(service.isUnread(newerPost)).toBe(true);
    });

    it('should fall back to creationDate when stored lastSeenChangelogDate is invalid', () => {
        const beforeCreationPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'Before signup',
            date: new Date('2026-01-15T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        const afterCreationPost = {
            id: '2',
            title: 'Release 1.1',
            description: 'After signup',
            date: new Date('2026-02-15T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-02-01T00:00:00Z'),
            settings: {
                appSettings: {
                    lastSeenChangelogDate: 'not-a-date'
                }
            }
        });
        TestBed.flushEffects();

        expect(service.isUnread(beforeCreationPost)).toBe(false);
        expect(service.isUnread(afterCreationPost)).toBe(true);
    });

    it('should fall back to a Firestore Timestamp creationDate when no lastSeenChangelogDate exists', () => {
        const beforeCreationPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'Before signup',
            date: new Date('2026-01-15T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        const afterCreationPost = {
            id: '2',
            title: 'Release 1.1',
            description: 'After signup',
            date: new Date('2026-02-15T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Timestamp(Date.parse('2026-02-01T00:00:00Z') / 1000, 0),
            settings: { appSettings: {} }
        });
        TestBed.flushEffects();

        expect(service.isUnread(beforeCreationPost)).toBe(false);
        expect(service.isUnread(afterCreationPost)).toBe(true);
    });

    it('should evaluate multiple changelogs consistently against the explicit lastSeenChangelogDate', () => {
        const seenPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'Already seen',
            date: new Date('2026-02-01T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        const firstUnreadPost = {
            id: '2',
            title: 'Release 1.1',
            description: 'Unread',
            date: new Date('2026-02-20T00:00:00Z'),
            published: true,
            type: 'minor'
        } as ChangelogPost;

        const secondUnreadPost = {
            id: '3',
            title: 'Release 1.2',
            description: 'Unread',
            date: new Date('2026-03-01T00:00:00Z'),
            published: true,
            type: 'major'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-01-01T00:00:00Z'),
            settings: {
                appSettings: {
                    lastSeenChangelogDate: '2026-02-15T00:00:00Z'
                }
            }
        });
        TestBed.flushEffects();

        expect(service.isUnread(seenPost)).toBe(false);
        expect(service.isUnread(firstUnreadPost)).toBe(true);
        expect(service.isUnread(secondUnreadPost)).toBe(true);
    });

    it('should treat plain Firestore timestamp-like changelog dates as unread when newer than last seen', () => {
        const timestampLikePost = {
            id: '1',
            title: 'Release 1.3',
            description: 'Timestamp-like payload',
            date: {
                seconds: Date.parse('2026-03-01T12:00:00Z') / 1000,
                nanoseconds: 0
            },
            published: true,
            type: 'minor'
        } as ChangelogPost;

        service = TestBed.inject(AppWhatsNewService);

        userSubject.next({
            uid: '123',
            creationDate: new Date('2026-01-01T00:00:00Z'),
            settings: {
                appSettings: {
                    lastSeenChangelogDate: '2026-02-15T00:00:00Z'
                }
            }
        });
        TestBed.flushEffects();

        expect(service.isUnread(timestampLikePost)).toBe(true);
    });

    it('unreadCount should count plain Firestore timestamp-like changelog dates as unread', () => {
        const seenPost: ChangelogPost = {
            id: '1',
            title: 'Release 1.0',
            description: 'Seen',
            date: {
                seconds: Date.parse('2026-02-01T00:00:00Z') / 1000,
                nanoseconds: 0
            },
            published: true,
            type: 'minor'
        };

        const unreadPost: ChangelogPost = {
            id: '2',
            title: 'Release 1.1',
            description: 'Unread',
            date: {
                seconds: Date.parse('2026-03-01T00:00:00Z') / 1000,
                nanoseconds: 0
            },
            published: true,
            type: 'minor'
        };

        collectionDataMock.mockReturnValue(of([seenPost, unreadPost]));

        const user: AppUserInterface = {
            uid: '123',
            privacy: Privacy.Private,
            acceptedDataPolicy: true,
            acceptedPrivacyPolicy: true,
            acceptedTrackingPolicy: true,
            acceptedDiagnosticsPolicy: true,
            creationDate: new Date('2026-01-01T00:00:00Z'),
            settings: {
                appSettings: {
                    lastSeenChangelogDate: '2026-02-15T00:00:00Z'
                }
            }
        };

        userSubject.next(user);
        service = TestBed.inject(AppWhatsNewService);
        TestBed.tick();

        expect(service.unreadCount()).toBe(1);
    });

    it('should coerce numeric zero to the Unix epoch', () => {
        expect(coerceChangelogPostDate(0)).toEqual(new Date(0));
    });
});
