import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { AppWindowService } from './app.window.service';

@Injectable({
    providedIn: 'root'
})
export class BrowserCompatibilityService {
    public static hasTransientUserActivation(): boolean {
        return globalThis.navigator?.userActivation?.isActive === true;
    }

    public static checkAbortControllerSupport(): boolean {
        return typeof AbortController === 'function';
    }

    public static checkResizeObserverSupport(): boolean {
        return typeof ResizeObserver !== 'undefined';
    }

    public static checkFullscreenSupport(element: HTMLElement | null | undefined): boolean {
        if (!element) return false;
        const host = element as HTMLElement & { webkitRequestFullscreen?: () => void };

        const documentRef = element.ownerDocument as Document & {
            webkitFullscreenEnabled?: boolean;
            webkitExitFullscreen?: () => void;
        };

        return (documentRef.fullscreenEnabled !== false && typeof host.requestFullscreen === 'function'
            && typeof documentRef.exitFullscreen === 'function')
            || (documentRef.webkitFullscreenEnabled !== false && typeof host.webkitRequestFullscreen === 'function'
                && typeof documentRef.webkitExitFullscreen === 'function');
    }

    public static checkWorkerSupport(): boolean {
        return typeof Worker !== 'undefined';
    }

    /** Optional Intl API: older browsers still get useful timezone choices. */
    public static getSupportedTimeZones(): string[] {
        const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };

        if (typeof intl.supportedValuesOf === 'function') return intl.supportedValuesOf('timeZone');

        return ['America/Los_Angeles', 'America/New_York', 'Asia/Kolkata', 'Asia/Tokyo',
            'Australia/Sydney', 'Europe/Berlin', 'Europe/Helsinki', 'Europe/London', 'Pacific/Auckland'];
    }

    /** Also used by framework-independent chart lifecycle helpers. */
    public static checkIntersectionObserverSupport(): boolean {
        return typeof IntersectionObserver === 'function'
            && ['observe', 'unobserve', 'disconnect'].every(
                method => typeof IntersectionObserver.prototype?.[method] === 'function',
            );
    }

    private dialog = inject(MatDialog);
    private windowService = inject(AppWindowService);

    /**
     * Checks if the browser supports CompressionStream and DecompressionStream.
     * If not supported, it can optionally show a dialog to the user.
     * @param showDialog Whether to show the upgrade dialog if unsupported.
     * @returns true if supported, false otherwise.
     */
    public checkCompressionSupport(showDialog: boolean = true): boolean {
        const isSupported = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

        if (!isSupported && showDialog) {
            this.openBrowserUpgradeDialog();
        }

        return isSupported;
    }

    public checkPushSupport(): boolean {
        try {
            const window = this.windowService.windowRef;

            return window.isSecureContext && 'Notification' in window && 'PushManager' in window
                && 'serviceWorker' in window.navigator;
        } catch { return false; }
    }

    public checkVibrationSupport(): boolean {
        try {
            return typeof this.windowService.windowRef.navigator?.vibrate === 'function';
        } catch {
            return false;
        }
    }

    public checkClipboardImageWriteSupport(): boolean {
        try {
            return typeof ClipboardItem !== 'undefined'
                && typeof this.windowService.windowRef.navigator?.clipboard?.write === 'function';
        } catch {
            return false;
        }
    }

    public canShareFile(file: File): boolean {
        try {
            const navigator = this.windowService.windowRef.navigator;

            return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true;
        } catch { return false; }
    }

    public checkWebCryptoSupport(): boolean {
        return typeof globalThis.crypto?.subtle?.digest === 'function';
    }

    public createRandomUUID(): string | null {
        try {
            return typeof globalThis.crypto?.randomUUID === 'function'
                ? globalThis.crypto.randomUUID()
                : null;
        } catch {
            return null;
        }
    }

    private openBrowserUpgradeDialog(): void {
        void import('../components/browser-upgrade-dialog/browser-upgrade-dialog.component')
            .then(({ BrowserUpgradeDialogComponent }) => {
                this.dialog.open(BrowserUpgradeDialogComponent, {
                    width: '400px',
                    maxWidth: '90vw'
                });
            })
            .catch((error: unknown) => {
                console.error('Failed to load the browser upgrade dialog.', error);
            });
    }
}
