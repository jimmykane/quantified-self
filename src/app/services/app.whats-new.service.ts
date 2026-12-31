import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, Injector, TransferState, computed, inject, signal } from '@angular/core';
import { Firestore, collection, collectionData, query, orderBy, where, Timestamp, addDoc, doc, updateDoc, deleteDoc } from 'app/firebase/firestore';
import { AppWhatsNewLocalStorageService } from './storage/app.whats-new.local.storage.service';
import { takeUntilDestroyed, toSignal, toObservable } from '@angular/core/rxjs-interop';
import { catchError, filter, map, shareReplay, startWith, switchMap, take, takeUntil, tap, timeout } from 'rxjs/operators';
import { EMPTY, Observable, concat, defer, merge, of, timer } from 'rxjs';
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

type ChangelogScope = 'published' | 'admin';

export type ChangelogLoadStatus = 'idle' | 'snapshot' | 'live' | 'cached' | 'unavailable';

interface ChangelogLoadState {
    scope: ChangelogScope;
    adminUid?: string;
    status: ChangelogLoadStatus;
    changelogs: ChangelogPost[];
}

const IDLE_CHANGELOGS: ChangelogLoadState = { scope: 'published', status: 'idle', changelogs: [] };
const UNAVAILABLE_CHANGELOGS: ChangelogLoadState = { scope: 'published', status: 'unavailable', changelogs: [] };
const ADMIN_IDLE_CHANGELOGS: ChangelogLoadState = { ...IDLE_CHANGELOGS, scope: 'admin' };
const ADMIN_UNAVAILABLE_CHANGELOGS: ChangelogLoadState = { ...UNAVAILABLE_CHANGELOGS, scope: 'admin' };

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
        ? { scope: 'published', status: 'snapshot', changelogs: this.transferredPosts }
        : IDLE_CHANGELOGS;
    private lastPublishedState = this.initialLoadState;
    private failedScope: ChangelogScope | null = null;
    private readonly refreshRevision = signal(0);

    private readonly changelogsCollection = collection(this.firestore, 'changelogs');
    private readonly user = toSignal(this.authService.user$, { initialValue: null });
    private readonly hasAuthenticatedUser = computed(() => !!this.user());

    private _isAdminMode = signal(false);
    private _adminModeRequestCount = signal(0);
    private _changelogsRequested = signal(false);
    public readonly isAdminMode = computed(() => this._isAdminMode() || this._adminModeRequestCount() > 0);
    private readonly currentAdminUid = computed(() => this.isAdminMode() ? this.user()?.uid ?? null : null);
    private readonly currentScope = computed<ChangelogScope>(() => this.currentAdminUid() ? 'admin' : 'published');

    // Derived query that changes based on admin mode.
    private changelogsQuery = computed(() => {
        this.refreshRevision();

        if (!this.hasAuthenticatedUser() && !this._changelogsRequested()) {
            return null;
        }

        const adminUid = this.currentAdminUid();

        if (adminUid) {
            // Admin mode: Show all, ordered by date
            return { scope: 'admin' as const, adminUid, query: query(this.changelogsCollection, orderBy('date', 'desc')) };
        } else {
            // User mode: Show only published
            return { scope: 'published' as const, query: query(this.changelogsCollection, where('published', '==', true), orderBy('date', 'desc')) };
        }
    });

    private readonly changelogLoadState$ = toObservable(this.changelogsQuery, { injector: this.injector }).pipe(
        switchMap(request => {
            this.failedScope = null;

            if (!request) return of(this.initialLoadState);

            // A cached result cannot replace published notes or certify an unread marker.
            const live$ = defer(() => collectionData(request.query, { idField: 'id', waitForServer: true })).pipe(
                // SAFETY: The changelogs query uses the app's stored ChangelogPost schema; collectionData supplies each document ID.
                map(changelogs => ({
                    scope: request.scope,
                    adminUid: request.scope === 'admin' ? request.adminUid : undefined,
                    status: 'live',
                    changelogs: changelogs as ChangelogPost[],
                }) satisfies ChangelogLoadState),
            );

            if (request.scope === 'admin') {
                const unavailable = { ...ADMIN_UNAVAILABLE_CHANGELOGS, adminUid: request.adminUid };

                const admin$ = live$.pipe(catchError(error => {
                    this.failedScope = 'admin';
                    this.logger.error('[AppWhatsNewService] Could not load admin changelogs.', error);

                    return of(unavailable);
                }));

                return this.withFirstResultFallback(admin$, () => of(unavailable)).pipe(
                    startWith({ ...ADMIN_IDLE_CHANGELOGS, adminUid: request.adminUid }),
                );
            }

            return this.loadPublishedChangelogs(live$);
        }),
        startWith(this.initialLoadState),
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    private readonly loadState = toSignal(this.changelogLoadState$, { initialValue: this.initialLoadState });
    private readonly visibleState = computed(() => {
        const state = this.loadState();
        const scope = this.currentScope();

        if (this.isCurrentState(state)) return state;

        return scope === 'admin' ? ADMIN_IDLE_CHANGELOGS : IDLE_CHANGELOGS;
    });
    public readonly changelogs$ = this.changelogLoadState$.pipe(map(state => this.isCurrentState(state) ? state.changelogs : []));
    public readonly changelogs = computed(() => this.visibleState().changelogs);
    public readonly loadStatus = computed(() => this.visibleState().status);
    private _localStorageTrigger = signal(0);

    constructor() {
        this.transferState?.remove(PUBLIC_RELEASES_TRANSFER_STATE_KEY);
    }

    private isCurrentState(state: ChangelogLoadState): boolean {
        return state.scope === this.currentScope() && (state.scope !== 'admin' || state.adminUid === this.currentAdminUid());
    }

    private withFirstResultFallback(
        live$: Observable<ChangelogLoadState>,
        fallback: () => Observable<ChangelogLoadState>,
    ): Observable<ChangelogLoadState> {
        // A slow first result must not close a real-time listener that can recover when connectivity returns.
        const shared$ = live$.pipe(shareReplay({ bufferSize: 1, refCount: true }));

        const deadline$ = timer(10_000).pipe(
            switchMap(fallback),
            takeUntil(shared$),
        );

        return merge(shared$, deadline$);
    }

    private retainedPublishedState(): ChangelogLoadState {
        const state = this.lastPublishedState;

        return state.status === 'live' ? { ...state, status: 'cached' } : state;
    }

    private loadPublishedChangelogs(live$: Observable<ChangelogLoadState>): Observable<ChangelogLoadState> {
        const snapshot$ = defer(() => this.http.get<unknown>(PUBLIC_RELEASES_SNAPSHOT_URL)).pipe(
            timeout({ first: 2_000 }),
            map((value): ChangelogLoadState => ({ scope: 'published', status: 'snapshot', changelogs: parsePublicReleasesSnapshot(value).posts })),
            catchError(() => of(null)),
            shareReplay({ bufferSize: 1, refCount: false }),
        );

        // Guests opening the public route can render the published build snapshot before App Check completes.
        // Signed-in background subscribers retain their live-first unread behavior.
        const initial$ = this.lastPublishedState.status === 'idle' && !this.hasAuthenticatedUser()
            ? snapshot$.pipe(filter((state): state is ChangelogLoadState => state !== null))
            : EMPTY;

        const fallback = () => this.lastPublishedState.status === 'idle'
            ? snapshot$.pipe(map(state => state ?? UNAVAILABLE_CHANGELOGS))
            : of(this.retainedPublishedState());

        const refresh$ = live$.pipe(catchError(error => {
            this.failedScope = 'published';
            this.logger.warn('[AppWhatsNewService] Could not refresh published changelogs.', error);

            return fallback();
        }));

        return concat(initial$, this.withFirstResultFallback(refresh$, fallback)).pipe(
            startWith(this.retainedPublishedState()),
            tap(state => {
                if (state.status !== 'idle' && state.status !== 'unavailable') this.lastPublishedState = state;
            }),
        );
    }

    private retryFailedQuery(): void {
        if (this.failedScope !== this.currentScope()) return;

        this.failedScope = null;
        this.refreshRevision.update(revision => revision + 1);
    }

    public ensureChangelogsLoaded(): void {
        this.retryFailedQuery();
        this._changelogsRequested.set(true);
    }

    public getChangelogsOnceLoaded(): Observable<ChangelogPost[]> {
        this.ensureChangelogsLoaded();

        return this.changelogLoadState$.pipe(
            filter(state => this.isCurrentState(state) && state.status !== 'idle'),
            map(state => state.changelogs),
            take(1),
        );
    }

    public markAsReadWhenLive(destroyRef: DestroyRef): void {
        this.changelogLoadState$.pipe(
            filter(state => this.isCurrentState(state) && state.status === 'live'),
            take(1),
            takeUntilDestroyed(destroyRef),
        ).subscribe(() => {
            void this.markAsRead().catch(error => {
                this.logger.warn('[AppWhatsNewService] Could not mark release notes as read.', error);
            });
        });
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
        this.retryFailedQuery();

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
