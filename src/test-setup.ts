import 'zone.js';
import 'zone.js/testing';
import { vi } from 'vitest';
import { getTestBed } from '@angular/core/testing';
import {
    BrowserDynamicTestingModule,
    platformBrowserDynamicTesting,
} from '@angular/platform-browser-dynamic/testing';

// Rendering specs have no layout viewport. Test visible charts immediately;
// ChartViewportQueue's own tests drive its real observer and frame scheduling.
vi.mock('./app/helpers/chart-viewport-queue', async importOriginal => {
    const actual = await importOriginal<typeof import('./app/helpers/chart-viewport-queue')>();
    return { ...actual, chartViewportQueue: {
        wait: vi.fn(() => ({ ready: Promise.resolve(true), cancel: vi.fn() })),
    } };
});


getTestBed().initTestEnvironment(
    BrowserDynamicTestingModule,
    platformBrowserDynamicTesting(),
);

// Mock Google Maps globally for component tests
(globalThis as any).google = {
    maps: {
        Map: class {
            setOptions() { }
            fitBounds() { }
            panTo() { }
            setZoom() { }
        },
        LatLng: class {
            constructor(public lat: number, public lng: number) { }
        },
        LatLngBounds: class {
            extend() { }
            getCenter() { return { lat: 0, lng: 0 }; }
        },
        Marker: class {
            setMap() { }
            addListener() { return { remove: () => { } }; }
            setPosition() { }
            setIcon() { }
            setTitle() { }
            setLabel() { }
        },
        MapTypeId: {
            ROADMAP: 'roadmap',
            SATELLITE: 'satellite',
            HYBRID: 'hybrid',
            TERRAIN: 'terrain'
        },
        SymbolPath: {
            CIRCLE: 0,
            FORWARD_CLOSED_ARROW: 1,
            FORWARD_OPEN_ARROW: 2,
            BACKWARD_CLOSED_ARROW: 3,
            BACKWARD_OPEN_ARROW: 4
        },
        visualization: {
            HeatmapLayer: class {
                setData() { }
                setMap() { }
            }
        },
        event: {
            addListener: () => ({ remove: () => { } }),
            addListenerOnce: () => ({ remove: () => { } }),
            clearInstanceListeners: () => { },
            trigger: () => { }
        }
    }
};

// Mock matchMedia
Object.defineProperty(globalThis, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation(query => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(), // deprecated
        removeListener: vi.fn(), // deprecated
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
    })),
});

if (!('IntersectionObserver' in globalThis)) {
    class MockIntersectionObserver implements IntersectionObserver {
        readonly root: Element | null;
        readonly rootMargin: string;
        readonly thresholds: ReadonlyArray<number>;
        constructor(
            public callback: IntersectionObserverCallback,
            public options: IntersectionObserverInit = {},
        ) {
            this.root = options.root ?? null;
            this.rootMargin = options.rootMargin ?? '';
            this.thresholds = Array.isArray(options.threshold)
                ? options.threshold
                : options.threshold !== undefined
                    ? [options.threshold]
                    : [];
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
        takeRecords = vi.fn(() => []);
    }

    Object.defineProperty(globalThis, 'IntersectionObserver', {
        writable: true,
        configurable: true,
        value: MockIntersectionObserver,
    });
}
