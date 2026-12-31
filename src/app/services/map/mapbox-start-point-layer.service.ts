import { Injectable } from '@angular/core';
import { LoggerService } from '../logger.service';
import { buildReadableActivityMarkerPaint } from './map-activity-color.utils';
import { isStyleReady as isMapboxStyleReady, shouldDeferForMapboxStyle } from './mapbox-style-ready.utils';

export interface MapboxStartPointRenderPoint {
  lng: number;
  lat: number;
  properties?: Record<string, string | number | boolean | null>;
}

export interface MapboxStartPointLayerRenderConfig {
  sourceId: string;
  layerId: string;
  hitLayerId: string;
  points: MapboxStartPointRenderPoint[];
  minzoom?: number;
  visibility?: 'visible' | 'none';
  beforeLayerId?: string;
  markerColor?: string;
  markerStrokeColor?: string;
}

export interface MapboxStartPointSelection {
  pointId: string | null;
  lng: number;
  lat: number;
  feature: any;
}

export interface MapboxStartPointInteractionConfig {
  hitLayerId: string;
  interactionLayerId?: string;
  onSelect: (selection: MapboxStartPointSelection) => void;
  onClear: () => void;
  onHover?: (selection: Pick<MapboxStartPointSelection, 'pointId' | 'lng' | 'lat' | 'feature'> | null) => void;
}

interface BoundInteractionHandlers {
  layerId: string;
  onLayerClick: (event: any) => void;
  onMapClick: (event: any) => void;
  onMouseMove: (event: any) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

interface DeferredRenderRegistration {
  callback: () => void;
  tryRun: () => void;
}

@Injectable({
  providedIn: 'root'
})
export class MapboxStartPointLayerService {
  private pendingRendersByMap = new WeakMap<any, Map<string, DeferredRenderRegistration>>();
  private interactionHandlersByMap = new WeakMap<any, BoundInteractionHandlers>();

  constructor(private logger: LoggerService) { }

  public renderStartPoints(map: any, config: MapboxStartPointLayerRenderConfig): void {
    if (!map || !config) return;
    const pendingRenderKey = `${config.sourceId}:${config.layerId}:${config.hitLayerId}`;

    if (!Array.isArray(config.points) || !config.points.length) {
      this.clear(map, config);

      return;
    }

    if (!this.isStyleReady(map)) {
      this.logger.log('[MapboxStartPointLayerService] Start-point render deferred; style not ready.', {
        layerId: config.layerId
      });
      this.deferRender(map, pendingRenderKey, () => this.renderStartPoints(map, config));

      return;
    }

    const sourceData = {
      type: 'FeatureCollection',
      features: config.points.map((point) => ({
        type: 'Feature',
        properties: point.properties || {},
        geometry: {
          type: 'Point',
          coordinates: [point.lng, point.lat]
        }
      }))
    };

    try {
      const source = this.getSourceSafely(map, config.sourceId);

      if (!source) {
        map.addSource(config.sourceId, {
          type: 'geojson',
          data: sourceData
        });
      } else if (typeof source.setData === 'function') {
        source.setData(sourceData);
      }

      const visibility = config.visibility ?? 'visible';
      const minzoom = this.normalizeMinZoom(config.minzoom);

      const markerLayer = {
        id: config.layerId,
        type: 'circle',
        source: config.sourceId,
        minzoom,
        layout: { visibility },
        paint: buildReadableActivityMarkerPaint({
          colorExpression: ['coalesce', ['get', 'markerColor'], config.markerColor || '#2ca3ff'],
          strokeColor: config.markerStrokeColor || '#f5f8ff',
          radiusExpression: ['coalesce', ['get', 'markerRadius'], 6],
          strokeWidthExpression: ['interpolate', ['linear'], ['zoom'], minzoom, 2.6, 18, 3.4],
        })
      };

      this.ensureLayer(map, markerLayer, config.beforeLayerId);
      // Ensure any legacy hit layer is removed so it cannot appear as a visual artifact.
      this.removeLayerIfPresent(map, config.hitLayerId);
      this.cancelDeferredRender(map, pendingRenderKey);
    } catch (error) {
      if (shouldDeferForMapboxStyle(map, error)) {
        this.logger.log('[MapboxStartPointLayerService] Start-point render deferred after Mapbox style error.', {
          layerId: config.layerId,
          error
        });
        this.deferRender(
          map,
          pendingRenderKey,
          () => this.renderStartPoints(map, config),
          { runImmediately: false }
        );

        return;
      }

      throw error;
    }
  }

  public bindInteraction(map: any, config: MapboxStartPointInteractionConfig): void {
    if (!map?.on || !config) return;
    this.unbindInteraction(map);
    const layerId = config.interactionLayerId || config.hitLayerId;

    const onLayerClick = (event: any) => {
      const feature = event?.features?.[0];

      if (!feature) {
        config.onClear();

        return;
      }

      const coordinates = feature?.geometry?.coordinates;
      const lng = Array.isArray(coordinates) ? Number(coordinates[0]) : NaN;
      const lat = Array.isArray(coordinates) ? Number(coordinates[1]) : NaN;

      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        config.onClear();

        return;
      }

      const pointIdRaw = feature?.properties?.pointId;
      const pointId = pointIdRaw === undefined || pointIdRaw === null ? null : String(pointIdRaw);
      config.onSelect({ pointId, lng, lat, feature });
    };

    const onMapClick = (event: any) => {
      if (typeof map.queryRenderedFeatures !== 'function') return;
      const features = map.queryRenderedFeatures(event?.point, { layers: [layerId] }) || [];

      if (Array.isArray(features) && features.length > 0) return;
      config.onClear();
    };

    const onMouseEnter = () => {
      const canvas = map.getCanvas?.();

      if (canvas?.style) {
        canvas.style.cursor = 'pointer';
      }
    };

    const onMouseMove = (event: any) => {
      if (!config.onHover) return;
      const feature = event?.features?.[0];

      if (!feature) {
        config.onHover(null);

        return;
      }

      const coordinates = feature?.geometry?.coordinates;
      const lng = Array.isArray(coordinates) ? Number(coordinates[0]) : NaN;
      const lat = Array.isArray(coordinates) ? Number(coordinates[1]) : NaN;

      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        config.onHover(null);

        return;
      }

      const pointIdRaw = feature?.properties?.pointId;
      const pointId = pointIdRaw === undefined || pointIdRaw === null ? null : String(pointIdRaw);
      config.onHover({ pointId, lng, lat, feature });
    };

    const onMouseLeave = () => {
      const canvas = map.getCanvas?.();

      if (canvas?.style) {
        canvas.style.cursor = '';
      }

      config.onHover?.(null);
    };

    map.on('click', layerId, onLayerClick);
    map.on('click', onMapClick);
    map.on('mousemove', layerId, onMouseMove);
    map.on('mouseenter', layerId, onMouseEnter);
    map.on('mouseleave', layerId, onMouseLeave);

    this.interactionHandlersByMap.set(map, {
      layerId,
      onLayerClick,
      onMapClick,
      onMouseMove,
      onMouseEnter,
      onMouseLeave
    });
  }

  public unbindInteraction(map: any): void {
    if (!map?.off) return;
    const handlers = this.interactionHandlersByMap.get(map);

    if (!handlers) return;

    map.off('click', handlers.layerId, handlers.onLayerClick);
    map.off('click', handlers.onMapClick);
    map.off('mousemove', handlers.layerId, handlers.onMouseMove);
    map.off('mouseenter', handlers.layerId, handlers.onMouseEnter);
    map.off('mouseleave', handlers.layerId, handlers.onMouseLeave);
    this.interactionHandlersByMap.delete(map);
  }

  public clear(
    map: any,
    ids: Pick<MapboxStartPointLayerRenderConfig, 'sourceId' | 'layerId' | 'hitLayerId'>
  ): void {
    if (!map || !ids) return;
    this.cancelDeferredRender(map, `${ids.sourceId}:${ids.layerId}:${ids.hitLayerId}`);
    this.unbindInteraction(map);

    this.removeLayerIfPresent(map, ids.hitLayerId);
    this.removeLayerIfPresent(map, ids.layerId);
    this.removeSourceIfPresent(map, ids.sourceId);
  }

  private ensureLayer(map: any, layer: any, beforeLayerId?: string): void {
    if (!this.getLayerSafely(map, layer.id)) {
      if (beforeLayerId) {
        map.addLayer(layer, beforeLayerId);
      } else {
        map.addLayer(layer);
      }

      return;
    }

    if (typeof map.moveLayer === 'function') {
      if (beforeLayerId) {
        map.moveLayer(layer.id, beforeLayerId);
      } else {
        // Keep start markers on top when no explicit insertion target is provided.
        map.moveLayer(layer.id);
      }
    }

    if (typeof map.setLayoutProperty === 'function') {
      map.setLayoutProperty(layer.id, 'visibility', layer.layout?.visibility || 'visible');
    }

    if (layer.paint && typeof map.setPaintProperty === 'function') {
      Object.entries(layer.paint).forEach(([property, value]) => {
        map.setPaintProperty(layer.id, property, value);
      });
    }
  }

  private isStyleReady(map: any): boolean {
    return isMapboxStyleReady(map);
  }

  private deferRender(
    map: any,
    key: string,
    callback: () => void,
    options: { runImmediately?: boolean } = {}
  ): void {
    if (!map?.on || !key) return;
    const pendingRenders = this.getPendingRenderMap(map);
    const existingRegistration = pendingRenders.get(key);

    if (existingRegistration) {
      existingRegistration.callback = callback;

      return;
    }

    const registration: DeferredRenderRegistration = {
      callback,
      tryRun: () => {
        if (!this.isStyleReady(map)) return;
        const activeRegistration = this.getPendingRenderMap(map).get(key);

        if (activeRegistration !== registration) {
          return;
        }

        this.detachDeferredRenderListeners(map, registration.tryRun);
        this.getPendingRenderMap(map).delete(key);
        registration.callback();
      }
    };

    pendingRenders.set(key, registration);

    map.on('style.load', registration.tryRun);
    map.on('styledata', registration.tryRun);
    map.on('load', registration.tryRun);
    map.on('idle', registration.tryRun);

    if (options.runImmediately !== false) {
      registration.tryRun();
    }
  }

  private cancelDeferredRender(map: any, key: string): void {
    if (!map || !key) return;
    const pendingRenders = this.pendingRendersByMap.get(map);
    const registration = pendingRenders?.get(key);

    if (!registration) {
      return;
    }

    this.detachDeferredRenderListeners(map, registration.tryRun);
    pendingRenders?.delete(key);
  }

  private detachDeferredRenderListeners(map: any, tryRun: () => void): void {
    if (!map?.off) return;
    map.off('style.load', tryRun);
    map.off('styledata', tryRun);
    map.off('load', tryRun);
    map.off('idle', tryRun);
  }

  private getPendingRenderMap(map: any): Map<string, DeferredRenderRegistration> {
    let renderMap = this.pendingRendersByMap.get(map);

    if (!renderMap) {
      renderMap = new Map<string, DeferredRenderRegistration>();
      this.pendingRendersByMap.set(map, renderMap);
    }

    return renderMap;
  }

  private normalizeMinZoom(minzoom: number | undefined): number {
    if (typeof minzoom !== 'number' || !Number.isFinite(minzoom)) {
      return 10;
    }

    if (minzoom < 0) return 0;

    if (minzoom > 24) return 24;

    return minzoom;
  }

  private getLayerSafely(map: any, layerId: string): any {
    if (!map?.getLayer || !layerId) return null;

    try {
      return map.getLayer(layerId);
    } catch {
      // Mapbox can throw here during style teardown/reload.
      return null;
    }
  }

  private getSourceSafely(map: any, sourceId: string): any {
    if (!map?.getSource || !sourceId) return null;

    try {
      return map.getSource(sourceId);
    } catch {
      // Mapbox can throw here during style teardown/reload.
      return null;
    }
  }

  private removeLayerIfPresent(map: any, layerId: string): void {
    if (!map?.removeLayer || !layerId) return;

    if (!this.getLayerSafely(map, layerId)) return;

    try {
      map.removeLayer(layerId);
    } catch {
      // Ignore teardown races; cleanup is best-effort.
    }
  }

  private removeSourceIfPresent(map: any, sourceId: string): void {
    if (!map?.removeSource || !sourceId) return;

    if (!this.getSourceSafely(map, sourceId)) return;

    try {
      map.removeSource(sourceId);
    } catch {
      // Ignore teardown races; cleanup is best-effort.
    }
  }
}
