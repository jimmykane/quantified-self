import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { BrowserCompatibilityService } from './browser.compatibility.service';
import { BrowserUpgradeDialogComponent } from '../components/browser-upgrade-dialog/browser-upgrade-dialog.component';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { AppWindowService } from './app.window.service';

describe('BrowserCompatibilityService', () => {
    let service: BrowserCompatibilityService;
    let dialog: MatDialog;
    const originalClipboardItem = globalThis.ClipboardItem;

    const mockDialog = {
        open: vi.fn()
    };

    const mockWindowService = {
        windowRef: {
            navigator: {}
        }
    };

    beforeEach(() => {
        mockWindowService.windowRef.navigator = {};
        TestBed.configureTestingModule({
            imports: [MatDialogModule],
            providers: [
                BrowserCompatibilityService,
                { provide: MatDialog, useValue: mockDialog },
                { provide: AppWindowService, useValue: mockWindowService }
            ]
        });
        service = TestBed.inject(BrowserCompatibilityService);
        dialog = TestBed.inject(MatDialog);
    });

    afterEach(() => {
        if (originalClipboardItem) {
            globalThis.ClipboardItem = originalClipboardItem;
        } else {
            delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
        }

        vi.clearAllMocks();
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('detects request cancellation without requiring it on older browsers', () => {
        expect(BrowserCompatibilityService.checkAbortControllerSupport()).toBe(true);
        vi.stubGlobal('AbortController', undefined);

        try {
            expect(BrowserCompatibilityService.checkAbortControllerSupport()).toBe(false);
            expect(dialog.open).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('allows layout observation only when the browser supplies ResizeObserver', () => {
        const original = globalThis.ResizeObserver;

        try {
            Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: undefined });
            expect(BrowserCompatibilityService.checkResizeObserverSupport()).toBe(false);
            Object.defineProperty(globalThis, 'ResizeObserver', { value: class {} });
            expect(BrowserCompatibilityService.checkResizeObserverSupport()).toBe(true);
        } finally {
            Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: original });
        }
    });

    it.each([undefined, { isActive: false }, { isActive: true }])('checks transient user activation (%#)', userActivation => {
        try {
            vi.stubGlobal('navigator', { userActivation });
            expect(BrowserCompatibilityService.hasTransientUserActivation()).toBe(userActivation?.isActive === true);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('requires a callable intersection observer with all viewport lifecycle methods', () => {
        class CompleteObserver { observe() {} unobserve() {} disconnect() {} }

        try {
            vi.stubGlobal('IntersectionObserver', CompleteObserver);
            expect(BrowserCompatibilityService.checkIntersectionObserverSupport()).toBe(true);
            expect(dialog.open).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each([undefined, {}, () => undefined, class {}, class { disconnect() {} },
        class { observe() {} disconnect() {} }, class { observe() {} unobserve() {} },
    ])('rejects an unavailable or incomplete intersection observer (%#)', observer => {
        try {
            vi.stubGlobal('IntersectionObserver', observer);
            expect(BrowserCompatibilityService.checkIntersectionObserverSupport()).toBe(false);
            expect(dialog.open).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each([false, true])('detects a complete fullscreen API and respects its policy flag (prefixed: %s)', legacy => {
        const documentRef = document.implementation.createHTMLDocument('Fullscreen support');
        const element = documentRef.createElement('section');
        expect(BrowserCompatibilityService.checkFullscreenSupport(element)).toBe(false);
        Object.defineProperty(element, legacy ? 'webkitRequestFullscreen' : 'requestFullscreen', { value: vi.fn() });
        expect(BrowserCompatibilityService.checkFullscreenSupport(element)).toBe(false);
        Object.defineProperty(documentRef, legacy ? 'webkitExitFullscreen' : 'exitFullscreen', { value: vi.fn() });
        expect(BrowserCompatibilityService.checkFullscreenSupport(element)).toBe(true);
        Object.defineProperty(documentRef, legacy ? 'webkitFullscreenEnabled' : 'fullscreenEnabled', { value: false });
        expect(BrowserCompatibilityService.checkFullscreenSupport(element)).toBe(false);
        expect(dialog.open).not.toHaveBeenCalled();
    });

    it('does not offer fullscreen before its host exists', () => {
        expect(BrowserCompatibilityService.checkFullscreenSupport(null)).toBe(false);
        expect(BrowserCompatibilityService.checkFullscreenSupport(undefined)).toBe(false);
    });

    it('offers timezone choices when the optional Intl API is unavailable', () => {
        const descriptor = Object.getOwnPropertyDescriptor(Intl, 'supportedValuesOf');

        try {
            Object.defineProperty(Intl, 'supportedValuesOf', { value: undefined, configurable: true, writable: true });
            expect(BrowserCompatibilityService.getSupportedTimeZones()).toContain('Europe/Helsinki');
        } finally {
            if (descriptor) Object.defineProperty(Intl, 'supportedValuesOf', descriptor);
            else delete (Intl as typeof Intl & { supportedValuesOf?: unknown }).supportedValuesOf;
        }

        expect(BrowserCompatibilityService.getSupportedTimeZones()).toContain('Europe/Helsinki');
    });

    it('detects Web Crypto without prompting when it is unavailable', () => {
        expect(service.checkWebCryptoSupport()).toBe(true);
        vi.stubGlobal('crypto', undefined);

        try {
            expect(service.checkWebCryptoSupport()).toBe(false);
            expect(dialog.open).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    describe('checkCompressionSupport', () => {
        const originalCompressionStream = globalThis.CompressionStream;
        const originalDecompressionStream = globalThis.DecompressionStream;

        afterEach(() => {
            globalThis.CompressionStream = originalCompressionStream;
            globalThis.DecompressionStream = originalDecompressionStream;
        });

        it('should return true if both APIs are supported', () => {
            // @ts-ignore
            globalThis.CompressionStream = class { };
            // @ts-ignore
            globalThis.DecompressionStream = class { };

            const result = service.checkCompressionSupport(false);
            expect(result).toBe(true);
            expect(dialog.open).not.toHaveBeenCalled();
        });

        it('should return false and NOT open dialog if showDialog is false', () => {
            // @ts-ignore
            globalThis.CompressionStream = undefined;
            // @ts-ignore
            globalThis.DecompressionStream = undefined;

            const result = service.checkCompressionSupport(false);
            expect(result).toBe(false);
            expect(dialog.open).not.toHaveBeenCalled();
        });

        it('should return false and open dialog if APIs are missing and showDialog is true', async () => {
            // @ts-ignore
            globalThis.CompressionStream = undefined;
            // @ts-ignore
            globalThis.DecompressionStream = undefined;

            const result = service.checkCompressionSupport(true);
            expect(result).toBe(false);
            await vi.waitFor(() => {
                expect(dialog.open).toHaveBeenCalledWith(BrowserUpgradeDialogComponent, expect.any(Object));
            });
        });

        it('should return false if only one API is missing', () => {
            // @ts-ignore
            globalThis.CompressionStream = class { };
            // @ts-ignore
            globalThis.DecompressionStream = undefined;

            const result = service.checkCompressionSupport(false);
            expect(result).toBe(false);
        });
    });

    describe('checkVibrationSupport', () => {
        it('should return true when navigator.vibrate is supported', () => {
            mockWindowService.windowRef.navigator.vibrate = vi.fn();
            expect(service.checkVibrationSupport()).toBe(true);
        });

        it('should return false when navigator.vibrate is not supported', () => {
            mockWindowService.windowRef.navigator.vibrate = undefined;
            expect(service.checkVibrationSupport()).toBe(false);
        });
    });

    describe('checkClipboardImageWriteSupport', () => {
        it('should return true when ClipboardItem and rich clipboard write are supported', () => {
            globalThis.ClipboardItem = class ClipboardItemMock { } as typeof ClipboardItem;
            mockWindowService.windowRef.navigator = {
                clipboard: {
                    write: vi.fn()
                }
            };

            expect(service.checkClipboardImageWriteSupport()).toBe(true);
        });

        it('should return false when ClipboardItem is missing', () => {
            delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
            mockWindowService.windowRef.navigator = {
                clipboard: {
                    write: vi.fn()
                }
            };

            expect(service.checkClipboardImageWriteSupport()).toBe(false);
        });

        it('should return false when rich clipboard write is missing', () => {
            globalThis.ClipboardItem = class ClipboardItemMock { } as typeof ClipboardItem;
            mockWindowService.windowRef.navigator = {
                clipboard: {}
            };

            expect(service.checkClipboardImageWriteSupport()).toBe(false);
        });
    });

    describe('createRandomUUID', () => {
        it('returns a standards-compliant UUID when the browser supports it', () => {
            expect(service.createRandomUUID()).toMatch(
                /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
            );
        });
    });

    it('detects optional Worker support without opening a compatibility dialog', () => {
        const openCount = mockDialog.open.mock.calls.length;
        vi.stubGlobal('Worker', class { });
        expect(BrowserCompatibilityService.checkWorkerSupport()).toBe(true);
        vi.stubGlobal('Worker', undefined);
        expect(BrowserCompatibilityService.checkWorkerSupport()).toBe(false);
        vi.unstubAllGlobals();
        expect(mockDialog.open).toHaveBeenCalledTimes(openCount);
    });
});
