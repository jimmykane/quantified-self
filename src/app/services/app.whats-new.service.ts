import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, TransferState, computed, inject, signal } from '@angular/core';
import { Firestore, collection, collectionData, query, orderBy, where, Timestamp, addDoc, doc, updateDoc, deleteDoc } from 'app/firebase/firestore';
import { AppWhatsNewLocalStorageService } from './storage/app.whats-new.local.storage.service';
import { toSignal, toObservable } from '@angular/core/rxjs-interop';
import { catchError, filter, map, shareReplay, startWith, switchMap, take, tap, timeout } from 'rxjs/operators';
import { EMPTY, Observable, concat, defer, of } from 'rxjs';
import { AppUserService } from './app.user.service';
import { AppAuthService } from '../authentication/app.auth.service';
import { LoggerService } from './logger.service';
import { AppDateValue } from '../models/app-date-value.type';
import { parsePublicReleasesSnapshot, PUBLIC_RELEASES_SNAPSHOT_URL, PUBLIC_RELEASES_TRANSFER_STATE_KEY } from './public-releases-snapshot';

export type ChangelogPostDate = AppDateValue;

export function coerceChangelogPostDate(value: unknown): Date | null {
    if (value === null || value === undefined) {
        return null;
    }

    if (value instanceof Timestamp) {
        return value.toDate();
    }

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }

    if (typeof value === 'string' || typeof value === 'number') {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    if (typeof value === 'object') {
        if ('toDate' in value && typeof value.toDate === 'function') {
            const parsed = value.toDate();
            return parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : null;
        }

        if ('seconds' in value && typeof value.seconds === 'number') {
            const nanoseconds = 'nanoseconds' in value && typeof value.nanoseconds === 'number'
                ? value.nanoseconds
                : 0;
            const parsed = new Date((value.seconds * 1000) + Math.floor(nanoseconds / 1_000_000));
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        }
    }

    return null;
}

export interface ChangelogPost {
    id: string;
    title: string;
    description: string;
    date: ChangelogPostDate;
    published: boolean;
    image?: string;
    version?: string;
    type: 'major' | 'minor' | 'patch' | 'announcement';
}

interface ChangelogLoadState {
    status: 'idle' | 'snapshot' | 'live' | 'cached' | 'unavailable';
    changelogs: ChangelogPost[];
}

const IDLE_CHANGELOGS: ChangelogLoadState = { status: 'idle', changelogs: [] };
const UNAVAILABLE_CHANGELOGS: ChangelogLoadState = { status: 'unavailable', changelogs: [] };

@Injectable({
    providedIn: 'root'
})
export class AppWhatsNewService {
    private authService = inject(AppAuthService);
    private userService = inject(AppUserService);
    private firestore = inject(Firestore);
    private http = inject(HttpClient);
    private logger = inject(LoggerService);
    private localStorage = inject(AppWhatsNewLocalStorageService);
    private injector = inject(Injector);
    private readonly transferState = inject(TransferState, { optional: true });
    private readonly transferredPosts = this.transferState?.get(PUBLIC_RELEASES_TRANSFER_STATE_KEY, null) ?? null;
    private readonly initialLoadState: ChangelogLoadState = this.transferredPosts !== null
        ? { status: 'snapshot', changelogs: this.transferredPosts }
        : IDLE_CHANGELOGS;
    private lastPublishedState = this.initialLoadState;
    private publicRefreshFailed = false;
    private readonly publicRefreshRevision = signal(0);

    private readonly changelogsCollection = collection(this.firestore, 'changelogs');
    private readonly user = toSignal(this.authService.user$, { initialValue: null });
    private readonly hasAuthenticatedUser = computed(() => !!this.user());

    private _isAdminMode = signal(false);
    private _adminModeRequestCount = signal(0);
    private _changelogsRequested = signal(false);
    public readonly isAdminMode = computed(() => this._isAdminMode() || this._adminModeRequestCount() > 0);

    // Derived query that changes based on admin mode.
    private changelogsQuery = computed(() => {
        this.publicRefreshRevision();

        if (!this.hasAuthenticatedUser() && !this.isAdminMode() && !this._changelogsRequested()) {
            return null;
        }

        if (this.isAdminMode()) {
            // Admin mode: Show all, ordered by date
            return { admin: true, query: query(this.changelogsCollection, orderBy('date', 'desc')) };
        } else {
            // User mode: Show only published
            return { admin: false, query: query(this.changelogsCollection, where('published', '==', true), orderBy('date', 'desc')) };
        }
    });

    private readonly changelogLoadState$ = toObservable(this.changelogsQuery, { injector: this.injector }).pipe(
        switchMap(request => {
            if (!request) return of(this.initialLoadState);

            // Only server-confirmed published results can replace the snapshot or mark notes as read.
            const live$ = defer(() => collectionData(request.query, { idField: 'id', waitForServer: !request.admin })).pipe(
                timeout({ first: 10_000 }),
                // SAFETY: The changelogs query uses the app's stored ChangelogPost schema; collectionData supplies each document ID.
                map(changelogs => ({ status: 'live', changelogs: changelogs as ChangelogPost[] }) satisfies ChangelogLoadState),
            );

            if (request.admin) {
                return live$.pipe(
                    startWith(IDLE_CHANGELOGS),
                    catchError(error => {
                        this.logger.error('[AppWhatsNewService] Could not load admin changelogs.', error);

                        return of(UNAVAILABLE_CHANGELOGS);
                    }),
                );
            }

            return this.loadPublishedChangelogs(live$);
        }),
        startWith(this.initialLoadState),
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    private readonly loadState = toSignal(this.changelogLoadState$, { initialValue: this.initialLoadState });
    public readonly changelogs$ = this.changelogLoadState$.pipe(map(state => state.changelogs));
    public readonly changelogs = computed(() => this.loadState().changelogs);
    public readonly loadStatus = computed(() => this.loadState().status);
    private _localStorageTrigger = signal(0);

    constructor() {
        this.transferState?.remove(PUBLIC_RELEASES_TRANSFER_STATE_KEY);
    }

    private loadPublishedChangelogs(live$: Observable<ChangelogLoadState>): Observable<ChangelogLoadState> {
        this.publicRefreshFailed = false;

        const snapshot$ = defer(() => this.http.get<unknown>(PUBLIC_RELEASES_SNAPSHOT_URL)).pipe(
            timeout({ first: 2_000 }),
            map((value): ChangelogLoadState => ({ status: 'snapshot', changelogs: parsePublicReleasesSnapshot(value).posts })),
            catchError(() => of(null)),
            shareReplay({ bufferSize: 1, refCount: false }),
        );

        // Guests opening the public route can render the published build snapshot before App Check completes.
        // Signed-in background subscribers retain their live-first unread behavior.
        const initial$ = this.lastPublishedState.status === 'idle' && !this.hasAuthenticatedUser()
            ? snapshot$.pipe(filter((state): state is ChangelogLoadState => state !== null))
            : EMPTY;

        return concat(initial$, live$.pipe(catchError(error => {
            this.publicRefreshFailed = true;
            this.logger.warn('[AppWhatsNewService] Could not refresh published changelogs.', error);

            if (this.lastPublishedState.status !== 'idle') {
                return of({
                    ...this.lastPublishedState,
                    status: this.lastPublishedState.status === 'live' ? 'cached' : this.lastPublishedState.status,
                } satisfies ChangelogLoadState);
            }

            return snapshot$.pipe(map(state => state ?? UNAVAILABLE_CHANGELOGS));
        }))).pipe(
            startWith(this.lastPublishedState),
            tap(state => {
                if (state.status !== 'idle' && state.status !== 'unavailable') this.lastPublishedState = state;
            }),
        );
    }

    public ensureChangelogsLoaded(): void {
        if (this.publicRefreshFailed && !this.isAdminMode()) {
            this.publicRefreshFailed = false;
            this.publicRefreshRevision.update(revision => revision + 1);
        }

        this._changelogsRequested.set(true);
    }

    public getChangelogsOnceLoaded(): Observable<ChangelogPost[]> {
        this.ensureChangelogsLoaded();
        return this.changelogLoadState$.pipe(
            filter(state => state.status !== 'idle'),
            map(state => state.changelogs),
            take(1),
        );
    }

    // Get the current user's last seen date from appSettings
    // defaulting to account creation for first-time users
    private userLastSeenDate = computed(() => {
        // Trigger dependency on local storage updates
        this._localStorageTrigger();

        const user = this.user();
        if (!user) {
            // Fallback for guest users
            const local = this.localStorage.getItem('whats_new_last_seen');
            return coerceChangelogPostDate(local) ?? new Date(0);
        }

        // Check nested generic settings first, if we move it there as per plan
        const settings = user.settings?.appSettings;
        if (settings && settings.lastSeenChangelogDate) {
            const lastSeenDate = coerceChangelogPostDate(settings.lastSeenChangelogDate);
            if (lastSeenDate) {
                return lastSeenDate;
            }
        }

        const creationDate = coerceChangelogPostDate(user.creationDate);
        if (creationDate) {
            return creationDate;
        }

        return new Date(0); // Never seen
    });

    public isUnread(log: ChangelogPost): boolean {
        const lastSeen = this.userLastSeenDate();
        const logDate = coerceChangelogPostDate(log.date);
        if (!logDate) {
            return false;
        }
        return logDate > lastSeen;
    }

    public readonly unreadCount = computed(() => {
        const logs = this.changelogs();
        const user = this.user();

        if (!logs.length) return 0;
        if (!user) return 0;

        const lastSeen = this.userLastSeenDate();

        return logs.filter(log => {
            const logDate = coerceChangelogPostDate(log.date);
            if (!logDate) {
                return false;
            }
            return logDate > lastSeen;
        }).length;
    });

    public async markAsRead() {
        const now = new Date();
        this.logger.info('[AppWhatsNewService] Marking changelogs as read', now);

        const user = this.user();
        if (!user) {
            this.localStorage.setItem('whats_new_last_seen', now.toISOString());
            // For guests, we need to trigger re-evaluation. 
            this._localStorageTrigger.set(this._localStorageTrigger() + 1);
            return;
        }

        const settingsUpdate = {
            appSettings: {
                lastSeenChangelogDate: now
            }
        };

        await this.userService.updateUserProperties(user, { settings: settingsUpdate });
    }

    // Admin Methods
    public setAdminMode(isAdmin: boolean) {
        this._isAdminMode.set(isAdmin);
    }

    public requestAdminMode(): () => void {
        let released = false;
        this._adminModeRequestCount.update(count => count + 1);

        return () => {
            if (released) {
                return;
            }
            released = true;
            this._adminModeRequestCount.update(count => Math.max(0, count - 1));
        };
    }

    public async createChangelog(post: Omit<ChangelogPost, 'id'>) {
        await addDoc(this.changelogsCollection, post);
    }

    public async updateChangelog(id: string, data: Partial<ChangelogPost>) {
        const docRef = doc(this.firestore, 'changelogs', id);
        await updateDoc(docRef, data);
    }

    public async deleteChangelog(id: string) {
        const docRef = doc(this.firestore, 'changelogs', id);
        await deleteDoc(docRef);
    }
}
