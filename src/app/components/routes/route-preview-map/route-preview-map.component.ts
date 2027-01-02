import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
  effect,
  computed,
  signal,
  output,
} from '@angular/core';
import { Router } from '@angular/router';
import type { Map as MapboxMap } from 'mapbox-gl';
import { AppThemes, User } from '@sports-alliance/sports-lib';
import type { FirestoreRouteJSON } from '@shared/app-route.interface';
import {
  buildRoutePreviewMapTracks,
  type RoutePreviewMapBuildOptions,
  type RoutePreviewMapTrackMetadata,
} from '../../../helpers/route-preview-map.helper';
import { buildRouteSummaryMetrics } from '../../../helpers/route-detail.helper';
import { AppMapStyleName } from '../../../models/app-user.interface';
import { SharedModule } from '../../../modules/shared.module';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import type { SavedRouteActionSource } from '../../../services/app.analytics.service';
import { LoggerService } from '../../../services/logger.service';
import { MarkerFactoryService } from '../../../services/map/marker-factory.service';
import { MapboxAutoResizeService } from '../../../services/map/mapbox-auto-resize.service';
import { MapboxStyleSynchronizer } from '../../../services/map/mapbox-style-synchronizer';
import { deferStyleDataHandler, isStyleReady } from '../../../services/map/mapbox-style-ready.utils';
import { resolveTrackMapInitialCamera } from '../../../services/map/track-map-view-state.helper';
import { TrackMapClickEvent, TrackMapManager, TrackMapRenderData } from '../../../services/map/track-map.manager';
import { MapStyleName } from '../../../services/map/map-style.types';
import { AppColors } from '../../../services/color/app.colors';
import { MapStyleService } from '../../../services/map-style.service';
import { MapboxLoaderService } from '../../../services/mapbox-loader.service';
import { MapAbstractDirective } from '../../map/map-abstract.directive';
import { SummaryPrimaryInfoMetric } from '../../shared/summary-primary-info/summary-primary-info.component';

const ROUTE_PREVIEW_ENDPOINT_MARKER_TRACK_LIMIT = 24;
const ROUTE_PREVIEW_FIT_BOUNDS_DEBOUNCE_MS = 500;

@Component({
  selector: 'app-route-preview-map',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './route-preview-map.component.html',
  styleUrls: ['./route-preview-map.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RoutePreviewMapComponent extends MapAbstractDirective implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('mapDiv', { static: false }) mapDiv?: ElementRef<HTMLDivElement>;

  @Input() routes: FirestoreRouteJSON[] = [];
  @Input() user?: User | null;
  @Input() showEndpointMarkers = true;
  @Input() featured = false;
  @Input() analyticsSource: Extract<SavedRouteActionSource, 'dashboard_route_map' | 'routes_page_map'> = 'dashboard_route_map';

  @Input() set mapStyle(value: AppMapStyleName | MapStyleName | undefined) {
    this.mapStyleSignal.set(this.mapStyleService.normalizeStyle(value));
  }

  public get mapStyle(): MapStyleName {
    return this.mapStyleSignal();
  }

  public apiLoaded = signal(false);
  readonly loadFailed = output<void>();
  public mapLoadFailed = false;
  public noMapData = false;
  public selectedRoute = signal<FirestoreRouteJSON | null>(null);
  public selectedRouteMetrics = signal<SummaryPrimaryInfoMetric[]>([]);
  public selectedRouteTitle = computed(() => `${this.selectedRoute()?.name || 'Route'}`.trim() || 'Route');
  public selectedRouteDate = computed(() => this.resolveRouteDate(this.selectedRoute()));
  public selectedRouteSourceLabel = computed(() => this.resolveRouteSourceLabel(this.selectedRoute()));

  private readonly mapStyleSignal = signal<MapStyleName>('default');
  private readonly mapManager: TrackMapManager;
  private mapInstance = signal<any | null>(null);
  private mapStyleSynchronizer = signal<MapboxStyleSynchronizer | undefined>(undefined);
  private mapReady = false;
  private hasAppliedInitialBounds = false;
  private pendingFitBoundsTimeout: ReturnType<typeof setTimeout> | null = null;
  private pendingFitBoundsFingerprint: string | null = null;
  private lastAppliedFitBoundsFingerprint: string | null = null;
  private cachedRoutesInput: FirestoreRouteJSON[] | null = null;
  private cachedRouteTracks: TrackMapRenderData[] = [];
  private readonly decodedRoutePreviewSegmentCache: NonNullable<RoutePreviewMapBuildOptions['decodedSegmentCache']>
    = new WeakMap();
  private mapLifecycleHandlers: Array<{ eventName: string; handler: () => void }> = [];
  private destroyed = false;

  constructor(
    private zone: NgZone,
    private changeDetectorRef: ChangeDetectorRef,
    private markerFactory: MarkerFactoryService,
    private mapboxLoader: MapboxLoaderService,
    private mapboxAutoResizeService: MapboxAutoResizeService,
    private mapStyleService: MapStyleService,
    private router: Router,
    private analyticsService: AppAnalyticsService,
    protected logger: LoggerService,
  ) {
    super(changeDetectorRef, logger);
    this.mapManager = new TrackMapManager(this.markerFactory, this.logger, {
      layerPrefix: 'route-preview',
      logPrefix: 'RoutePreviewMapManager',
      combineTrackLayers: true,
    });

    effect(() => {
      const map = this.mapInstance();
      const synchronizer = this.mapStyleSynchronizer();
      const mapStyle = this.mapStyleSignal();
      const theme = this.appTheme();

      if (!map || !synchronizer) {
        return;
      }

      synchronizer.update(this.mapStyleService.resolve(mapStyle, theme));
      this.renderRoutePreviews(true);
      this.changeDetectorRef.markForCheck();
    });
  }

  async ngAfterViewInit(): Promise<void> {
    await this.initializeMap();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.routes || changes.showEndpointMarkers || changes.featured) {
      this.renderRoutePreviews(!!changes.routes);
    }
  }

  public clearSelectedRoute(): void {
    this.selectedRoute.set(null);
    this.selectedRouteMetrics.set([]);
    this.changeDetectorRef.markForCheck();
  }

  public openSelectedRoute(): void {
    const route = this.selectedRoute();
    const routeID = `${route?.id || ''}`.trim();
    const userID = `${route?.userID || this.user?.uid || ''}`.trim();

    if (!routeID || !userID) {
      return;
    }

    this.analyticsService.logSavedRouteAction('open_details', {
      fileType: this.resolvePrimaryRouteFileType(route),
      source: this.analyticsSource,
    });
    void this.router.navigate(['/user', userID, 'route', routeID]);
  }

  @HostListener('window:resize')
  onResize(): void {
    this.fitBoundsToRoutes(false);
  }

  ngOnDestroy(): void {
    this.destroyed = true;

    if (this.pendingFitBoundsTimeout) {
      clearTimeout(this.pendingFitBoundsTimeout);
      this.pendingFitBoundsTimeout = null;
    }

    const map = this.mapInstance();

    try {
      this.mapManager.clearAll({ mapWillBeRemoved: true });
      this.mapboxAutoResizeService.unbind(map);
      this.detachMapLifecycleHandlers(map);
    } finally {
      if (map?.remove) {
        map.remove();
      }
    }

    this.mapInstance.set(null);
    this.mapStyleSynchronizer.set(undefined);
    this.cachedRoutesInput = null;
    this.cachedRouteTracks = [];
  }

  private async initializeMap(): Promise<void> {
    if (!this.mapDiv?.nativeElement || this.mapInstance()) {
      return;
    }

    const mapElement = this.mapDiv.nativeElement;

    if (!this.hasRenderableMapContainer(mapElement)) {
      window.setTimeout(() => {
        if (!this.destroyed) {
          void this.initializeMap();
        }
      }, 100);

      return;
    }

    try {
      const resolvedStyle = this.mapStyleService.resolve(this.mapStyle, this.appTheme());
      const initialCamera = this.resolveInitialCamera();

      const mapOptions: any = {
        center: initialCamera.center,
        zoom: initialCamera.zoom,
        style: resolvedStyle.styleUrl,
      };

      if (this.mapStyleService.isStandard(resolvedStyle.styleUrl) && resolvedStyle.preset) {
        mapOptions.config = { basemap: { lightPreset: resolvedStyle.preset } };
      }

      const map = await this.mapboxLoader.createMap(mapElement, mapOptions);

      if (this.destroyed) {
        if (map?.remove) {
          map.remove();
        }

        return;
      }

      this.mapInstance.set(map);
      // Only fade the map canvas. Markers, controls and attribution stay fully visible.
      map.getCanvas().style.maskImage = 'var(--featured-map-mask, none)';

      // A failed root style request emits an error after construction, before a stylesheet exists.
      // Source, tile and imported-style errors can recover without replacing the map.
      const onError = (event?: { error: unknown; style?: unknown; tile?: unknown; source?: unknown }) => {
        if (this.destroyed || this.mapInstance() !== map || this.mapReady || map.style?.stylesheet) return;

        if (!event?.style || event.style !== map.style || event.tile || event.source) return;
        this.zone.run(() => this.failMapInitialization(map));
      };

      this.mapLifecycleHandlers.push({ eventName: 'error', handler: onError });
      map.on('error', onError);

      const mapboxgl = await this.mapboxLoader.loadMapbox();

      if (this.destroyed || this.mapInstance() !== map) return;
      this.mapManager.setMap(map, mapboxgl);
      this.mapboxAutoResizeService.bind(map, {
        container: mapElement,
        onResize: () => this.zone.run(() => this.fitBoundsToRoutes(false)),
        throttleMs: 150,
      });
      map.addControl(new mapboxgl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');

      const applyReadyState = (rerenderWhenReady = false) => {
        if (this.destroyed || this.mapInstance() !== map || !isStyleReady(map)) {
          return;
        }

        const wasReady = this.mapReady;

        if (wasReady && !rerenderWhenReady) {
          return;
        }

        if (!wasReady) {
          this.mapReady = true;
          this.apiLoaded.set(true);
        }

        this.renderRoutePreviews(true);
        this.changeDetectorRef.markForCheck();
      };

      [
        { eventName: 'style.load', rerenderWhenReady: true },
        { eventName: 'style.import.load', rerenderWhenReady: false },
        { eventName: 'styledata', rerenderWhenReady: false },
        { eventName: 'idle', rerenderWhenReady: false },
        { eventName: 'load', rerenderWhenReady: false },
      ].forEach(({ eventName, rerenderWhenReady }) => {
        const apply = () => this.zone.run(() => applyReadyState(rerenderWhenReady));
        const handler = eventName === 'styledata' ? deferStyleDataHandler(apply) : apply;
        this.mapLifecycleHandlers.push({ eventName, handler });
        map.on(eventName, handler);
      });

      this.mapStyleSynchronizer.set(this.mapStyleService.createSynchronizer(map, resolvedStyle));
      applyReadyState();
    } catch (error) {
      this.logger.error('[RoutePreviewMapComponent] Failed to initialize Mapbox map.', error);
      this.failMapInitialization(this.mapInstance());
    }
  }

  private failMapInitialization(map: MapboxMap | null): void {
    this.cleanupFailedMapInitialization(map);

    if (this.destroyed || this.mapLoadFailed) return;
    this.mapLoadFailed = true;
    this.apiLoaded.set(true);
    this.loadFailed.emit();
    this.changeDetectorRef.markForCheck();
  }

  private cleanupFailedMapInitialization(map: MapboxMap | null): void {
    if (!map) {
      return;
    }

    if (this.pendingFitBoundsTimeout) {
      clearTimeout(this.pendingFitBoundsTimeout);
      this.pendingFitBoundsTimeout = null;
    }

    try {
      this.mapboxAutoResizeService.unbind(map);
      this.detachMapLifecycleHandlers(map);
      this.mapManager.clearAll({ mapWillBeRemoved: true });
    } finally {
      if (map?.remove) {
        map.remove();
      }
    }

    if (this.mapInstance() === map) {
      this.mapInstance.set(null);
    }

    this.mapStyleSynchronizer.set(undefined);
    this.mapReady = false;
  }

  private renderRoutePreviews(shouldFitBounds: boolean): void {
    const map = this.mapInstance();

    if (!this.mapReady || !map || !isStyleReady(map)) {
      return;
    }

    const tracks = this.buildTracks();
    this.noMapData = tracks.length === 0;
    this.mapManager.renderTrackData(tracks, {
      showArrows: false,
      showEndpointMarkers: this.showEndpointMarkers !== false
        && tracks.length <= ROUTE_PREVIEW_ENDPOINT_MARKER_TRACK_LIMIT,
      endpointMarkerStyle: 'dots',
      strokeWidth: this.featured ? 4.5 : 2.75,
      onTrackClick: (event) => this.zone.run(() => this.selectRouteFromTrackClick(event)),
    });
    this.reconcileSelectedRoute();
    this.changeDetectorRef.markForCheck();

    if (shouldFitBounds && tracks.length) {
      this.scheduleFitBounds(this.buildTrackBoundsFingerprint(tracks));
    }
  }

  private buildTracks(): TrackMapRenderData[] {
    if (this.cachedRoutesInput !== this.routes) {
      this.cachedRoutesInput = this.routes;
      this.cachedRouteTracks = buildRoutePreviewMapTracks(this.routes, {
        decodedSegmentCache: this.decodedRoutePreviewSegmentCache,
      });
    }

    const theme = this.appTheme();
    const featuredColor = theme === AppThemes.Dark ? AppColors.LightBlue : AppColors.DeepBlue;

    return this.cachedRouteTracks
      .map(track => ({
        ...track,
        strokeColor: this.featured && this.cachedRouteTracks.length === 1
          ? featuredColor : this.mapStyleService.adjustColorForTheme(track.strokeColor, theme),
      }));
  }

  private selectRouteFromTrackClick(event: TrackMapClickEvent): void {
    const routeId = this.getTrackRouteId(event.track);

    if (!routeId) {
      return;
    }

    const route = (this.routes || []).find(candidate => `${candidate?.id || ''}` === routeId);

    if (!route) {
      return;
    }

    this.selectedRoute.set(route);
    this.selectedRouteMetrics.set(this.buildPopupMetrics(route));
    this.changeDetectorRef.markForCheck();
  }

  private reconcileSelectedRoute(): void {
    const selectedRoute = this.selectedRoute();
    const selectedRouteID = `${selectedRoute?.id || ''}`.trim();

    if (!selectedRouteID) {
      return;
    }

    const currentRoute = (this.routes || []).find(route => `${route?.id || ''}` === selectedRouteID);

    if (!currentRoute) {
      this.clearSelectedRoute();

      return;
    }

    if (currentRoute !== selectedRoute) {
      this.selectedRoute.set(currentRoute);
      this.selectedRouteMetrics.set(this.buildPopupMetrics(currentRoute));
    }
  }

  private getTrackRouteId(track: TrackMapRenderData | null | undefined): string {
    const metadata = track?.metadata as Partial<RoutePreviewMapTrackMetadata> | undefined;

    return typeof metadata?.routeId === 'string' ? metadata.routeId.trim() : '';
  }

  private buildPopupMetrics(route: FirestoreRouteJSON): SummaryPrimaryInfoMetric[] {
    return buildRouteSummaryMetrics(route, this.user?.settings?.unitSettings || null)
      .filter(metric => ['Distance', 'Ascent', 'Descent'].includes(metric.label))
      .slice(0, 3);
  }

  private scheduleFitBounds(fingerprint: string): void {
    if (fingerprint === this.lastAppliedFitBoundsFingerprint) {
      return;
    }

    if (this.pendingFitBoundsTimeout && this.pendingFitBoundsFingerprint === fingerprint) {
      return;
    }

    if (this.pendingFitBoundsTimeout) {
      clearTimeout(this.pendingFitBoundsTimeout);
    }

    this.pendingFitBoundsFingerprint = fingerprint;
    this.pendingFitBoundsTimeout = setTimeout(() => {
      this.pendingFitBoundsTimeout = null;
      this.pendingFitBoundsFingerprint = null;
      this.fitBoundsToRoutes(false, fingerprint);
    }, ROUTE_PREVIEW_FIT_BOUNDS_DEBOUNCE_MS);
  }

  private fitBoundsToRoutes(animate = false, fingerprint: string | null = null): void {
    if (!this.mapReady) {
      return;
    }

    const didFit = this.mapManager.fitBoundsToTracks(animate && this.hasAppliedInitialBounds);

    if (didFit) {
      this.hasAppliedInitialBounds = true;
      this.lastAppliedFitBoundsFingerprint = fingerprint || this.lastAppliedFitBoundsFingerprint;
    }
  }

  private buildTrackBoundsFingerprint(tracks: readonly TrackMapRenderData[]): string {
    return (tracks || []).map(track => {
      const bounds = (track.positions || []).reduce<{
        minLatitude: number;
        maxLatitude: number;
        minLongitude: number;
        maxLongitude: number;
      } | null>((currentBounds, position) => {
        if (!Number.isFinite(position?.latitudeDegrees) || !Number.isFinite(position?.longitudeDegrees)) {
          return currentBounds;
        }

        if (!currentBounds) {
          return {
            minLatitude: position.latitudeDegrees,
            maxLatitude: position.latitudeDegrees,
            minLongitude: position.longitudeDegrees,
            maxLongitude: position.longitudeDegrees,
          };
        }

        return {
          minLatitude: Math.min(currentBounds.minLatitude, position.latitudeDegrees),
          maxLatitude: Math.max(currentBounds.maxLatitude, position.latitudeDegrees),
          minLongitude: Math.min(currentBounds.minLongitude, position.longitudeDegrees),
          maxLongitude: Math.max(currentBounds.maxLongitude, position.longitudeDegrees),
        };
      }, null);

      return bounds
        ? [track.id, bounds.minLatitude, bounds.maxLatitude, bounds.minLongitude, bounds.maxLongitude].join(':')
        : `${track.id}:empty`;
    }).sort().join('|');
  }

  private resolveInitialCamera(): { center: [number, number]; zoom: number } {
    return resolveTrackMapInitialCamera(this.buildTracks().flatMap(track => track.positions), { fallbackZoom: 2 });
  }

  private resolveRouteDate(route: FirestoreRouteJSON | null): Date | number | null {
    return this.toDateLike(route?.importedAt)
      || this.toDateLike(route?.createdAt)
      || this.toDateLike(route?.originalFiles?.[0]?.startDate)
      || this.toDateLike(route?.originalFile?.startDate);
  }

  private toDateLike(value: unknown): Date | number | null {
    if (value instanceof Date || typeof value === 'number') {
      return value;
    }

    if (typeof (value as { toDate?: unknown })?.toDate === 'function') {
      return (value as { toDate: () => Date }).toDate();
    }

    return null;
  }

  private resolveRouteSourceLabel(route: FirestoreRouteJSON | null): string {
    return `${route?.srcFileType || route?.sourceSummary?.sourceServiceName || 'Route'}`.trim().toUpperCase();
  }

  private resolvePrimaryRouteFileType(route: FirestoreRouteJSON): string | undefined {
    return `${route.srcFileType || route.originalFiles?.[0]?.extension || route.originalFile?.extension || ''}`.trim() || undefined;
  }

  private hasRenderableMapContainer(mapElement: HTMLElement): boolean {
    const rect = mapElement.getBoundingClientRect();

    return rect.width > 0 && rect.height > 0;
  }

  private detachMapLifecycleHandlers(map: any | null): void {
    if (!map?.off || !this.mapLifecycleHandlers.length) {
      this.mapLifecycleHandlers = [];

      return;
    }

    this.mapLifecycleHandlers.forEach(({ eventName, handler }) => {
      map.off(eventName, handler);
    });
    this.mapLifecycleHandlers = [];
  }
}
