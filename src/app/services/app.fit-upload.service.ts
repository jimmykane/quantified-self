import { Injectable, InjectionToken, inject } from '@angular/core';
import { mobilePocPorts, mobilePocProject } from 'app/firebase/local-emulator-profile';
import { FirebaseApp } from 'app/firebase/app';
import { Auth, type FirebaseUserType } from 'app/firebase/auth';
import { doc, docData, type DocumentData, Firestore } from 'app/firebase/firestore';
import { combineLatest, filter, firstValueFrom, fromEvent, NEVER, Observable, takeUntil, timeout } from 'rxjs';
import { isSupportedActivityFileBaseExtension } from '@shared/activity-file-formats';
import { FUNCTIONS_MANIFEST } from '@shared/functions-manifest';
import { AppCheckReadinessService } from './app-check-readiness.service';
import { decompressGzipForHash, hasGzipMagic, sha256Hex } from '../helpers/file-content-hash.helper';
import { environment } from '../../environments/environment';
import { createHttpUploadError, UploadError } from './upload-error';
import { BrowserCompatibilityService } from './browser.compatibility.service';

export interface UploadActivityFromFitResponse {
    eventId: string;
    activitiesCount?: number;
    uploadLimit?: number | null;
    uploadCountAfterWrite?: number | null;
}

type ManualUploadDocuments = [event: DocumentData | undefined, receipt: DocumentData | undefined];

export const OBSERVE_MANUAL_UPLOAD = new InjectionToken<(uid: string, eventId: string) => Observable<ManualUploadDocuments>>(
    'Observe server-confirmed manual upload documents',
    {
        providedIn: 'root',
        factory: () => {
            const db = inject(Firestore);

            return (uid, eventId) => {
                const event = doc(db, 'users', uid, 'events', eventId);
                const receipt = doc(event, 'metaData', 'manualUploadOrigin');

                return combineLatest([
                    docData(event, { waitForServer: true }),
                    docData(receipt, { waitForServer: true }),
                ]);
            };
        },
    },
);

function canUsePlainHeaderValue(value: string): boolean {
    for (const char of value) {
        const codePoint = char.codePointAt(0) ?? 0;
        const isControlCharacter = codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);

        if (isControlCharacter || codePoint > 0xff) {
            return false;
        }
    }

    return true;
}

function mapFallbackUploadErrorMessage(statusCode: number): string {
    if (statusCode >= 500) {
        return 'Upload service is temporarily unavailable. Please try again shortly.';
    }

    if (statusCode === 429) {
        return 'Upload limit reached for your current plan.';
    }

    if (statusCode === 401) {
        return 'Upload is not authorized. Please sign in again.';
    }

    if (statusCode === 400) {
        return 'Could not process uploaded file. Check file format and try again.';
    }

    return `Upload failed (${statusCode}).`;
}

@Injectable({
    providedIn: 'root'
})
export class AppFitUploadService {
    private static readonly CONFIRMATION_TIMEOUT_MS = 10_000;
    // Keep recovery on mobile bounded to the normal upload size. Larger
    // inflated files can still use the server's ordinary upload path.
    private static readonly MAX_CONFIRMATION_PAYLOAD_BYTES = 30 * 1024 * 1024;
    private static readonly UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
    private static readonly LOCAL_FUNCTIONS_EMULATOR_HOST = 'localhost';
    private static readonly LOCAL_FUNCTIONS_EMULATOR_PORT = 5001;
    private app = inject(FirebaseApp);
    private auth = inject(Auth);
    private observeManualUpload = inject(OBSERVE_MANUAL_UPLOAD);
    private browser = inject(BrowserCompatibilityService);
    private appCheckReadiness = inject(AppCheckReadinessService);

    async uploadActivityFile(
        fileBytes: ArrayBuffer,
        fileExtension: string,
        originalFilename?: string,
    ): Promise<UploadActivityFromFitResponse> {
        const controller = BrowserCompatibilityService.checkAbortControllerSupport() ? new AbortController() : undefined;

        const timeoutError = new UploadError(
            'Upload timed out. Processing may still finish. Check your activities before uploading this file again.',
            408,
            'upload_timeout',
        );

        let expired = false;
        let timeoutId: ReturnType<typeof setTimeout>;

        const deadline = new Promise<never>((_resolve, reject) => {
            timeoutId = setTimeout(() => {
                expired = true;
                // Settle the deadline before aborting so callers get the recovery guidance,
                // rather than a transport-specific AbortError. Aborting cannot undo a server write.
                reject(timeoutError);
                controller?.abort();
            }, AppFitUploadService.UPLOAD_TIMEOUT_MS);
        });

        const throwIfExpired = () => { if (expired) throw timeoutError; };

        try {
            return await Promise.race([
                this.uploadActivityFileRequest(fileBytes, fileExtension, originalFilename, controller?.signal, throwIfExpired),
                deadline,
            ]);
        } finally {
            clearTimeout(timeoutId);
        }
    }

    private async uploadActivityFileRequest(
        fileBytes: ArrayBuffer,
        fileExtension: string,
        originalFilename: string | undefined,
        signal: AbortSignal | undefined,
        throwIfExpired: () => void,
    ): Promise<UploadActivityFromFitResponse> {
        const owner = this.auth.currentUser;

        if (!owner) {
            throw new UploadError('User must be authenticated to upload activities.', 401, 'unauthenticated');
        }

        const idToken = await owner.getIdToken();
        throwIfExpired();

        const appCheckToken = this.app.options.projectId === mobilePocProject && this.shouldUseFunctionsEmulator()
            ? undefined
            : await this.appCheckReadiness.getToken();

        throwIfExpired();

        const projectID = this.app.options.projectId;

        if (!projectID) {
            throw new Error('Firebase project ID is not configured.');
        }

        const normalizedExtension = fileExtension.trim().toLowerCase();

        if (!normalizedExtension) {
            throw new UploadError('File extension is required.', 400, 'invalid_extension');
        }

        const config = FUNCTIONS_MANIFEST.uploadActivity;
        const functionURL = this.resolveUploadFunctionUrl(config.region, config.name, projectID);

        const attemptId = this.browser.createRandomUUID();

        const headers = new Headers({
            'Authorization': `Bearer ${idToken}`,
            'X-File-Extension': normalizedExtension,
            'Content-Type': 'application/octet-stream',
        });

        if (appCheckToken) headers.set('X-Firebase-AppCheck', appCheckToken);

        if (attemptId) headers.set('X-Upload-Attempt-Id', attemptId);

        const trimmedOriginalFilename = originalFilename?.trim();

        if (trimmedOriginalFilename) {
            headers.set('X-Original-Filename-Encoded', encodeURIComponent(trimmedOriginalFilename));

            if (canUsePlainHeaderValue(trimmedOriginalFilename)) {
                headers.set('X-Original-Filename', trimmedOriginalFilename);
            }
        }

        const recover = async (failure: Error): Promise<UploadActivityFromFitResponse> => {
            throwIfExpired();

            if (!attemptId) throw failure;

            const eventId = await this.confirmSavedUpload(fileBytes, normalizedExtension, owner, attemptId, signal);
            throwIfExpired();

            if (eventId) return { eventId };

            throw failure;
        };

        let response: Response;

        try {
            response = await fetch(functionURL, { method: 'POST', headers, body: fileBytes, signal });
        } catch (error) {
            if (error instanceof TypeError) return recover(error);
            throw error;
        }

        const payload: unknown = await response.json().catch(() => null);
        const data = payload instanceof Object ? payload : null;
        throwIfExpired();

        if (!response.ok) {
            const backendMessage = data && 'error' in data && data.error ? String(data.error) : '';
            throw createHttpUploadError(
                backendMessage || mapFallbackUploadErrorMessage(response.status),
                response.status,
                payload,
            );
        }

        const reportedId = data && 'eventId' in data ? data.eventId : null;
        const eventId = String(reportedId ?? '').trim();

        if (eventId && eventId === reportedId) return { ...data, eventId };

        return recover(new UploadError(
            'Upload could not be confirmed. Check your activities before uploading this file again.',
            0,
            'upload_confirmation_unavailable',
        ));
    }

    private async confirmSavedUpload(
        fileBytes: ArrayBuffer,
        extension: string,
        owner: FirebaseUserType,
        attemptId: string,
        signal?: AbortSignal,
    ): Promise<string | null> {
        const current = () => this.auth.currentUser === owner && !signal?.aborted;
        const baseExtension = extension.replace(/^\./, '').replace(/\.gz$/, '');
        const maxBytes = AppFitUploadService.MAX_CONFIRMATION_PAYLOAD_BYTES;

        if (!current() || !owner.uid || !isSupportedActivityFileBaseExtension(baseExtension) ||
            !fileBytes.byteLength || fileBytes.byteLength > maxBytes || !globalThis.crypto?.subtle) return null;

        try {
            const bytes = new Uint8Array(fileBytes);

            const payload = extension.endsWith('.gz') || hasGzipMagic(bytes)
                ? await decompressGzipForHash(bytes, maxBytes) : bytes;

            if (!payload?.byteLength || !current()) return null;

            // uploadActivity derives this ID from the account, base extension
            // and decompressed bytes, independently of filename or compression.
            const eventId = await sha256Hex([baseExtension, ':', owner.uid, ':', payload]);

            if (!eventId || !current()) return null;

            // Repeat uploads share the event ID. Only this POST's receipt confirms its write.
            const confirmed = await firstValueFrom(this.observeManualUpload(owner.uid, eventId).pipe(
                filter(([saved, origin]) => !!saved && origin?.['kind'] === 'manualUpload'
                    && origin['version'] === 1 && origin['attemptId'] === attemptId),
                timeout({ first: AppFitUploadService.CONFIRMATION_TIMEOUT_MS }),
                takeUntil(signal ? fromEvent(signal, 'abort') : NEVER),
            ), { defaultValue: null });

            return confirmed && current() ? eventId : null;
        } catch {
            // A failed observation leaves the original upload outcome unknown.
            return null;
        }
    }

    async uploadFitFile(fileBytes: ArrayBuffer, originalFilename?: string): Promise<UploadActivityFromFitResponse> {
        return this.uploadActivityFile(fileBytes, 'fit', originalFilename);
    }

    private resolveUploadFunctionUrl(region: string, functionName: string, projectID: string): string {
        if (this.shouldUseFunctionsEmulator()) {
            const port = projectID === mobilePocProject
                ? mobilePocPorts.functions
                : AppFitUploadService.LOCAL_FUNCTIONS_EMULATOR_PORT;

            return `http://${AppFitUploadService.LOCAL_FUNCTIONS_EMULATOR_HOST}:${port}/${projectID}/${region}/${functionName}`;
        }

        return `https://${region}-${projectID}.cloudfunctions.net/${functionName}`;
    }

    private shouldUseFunctionsEmulator(): boolean {
        return environment.localhost === true && environment.useFunctionsEmulator === true;
    }
}
