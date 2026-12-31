import { Injectable } from '@angular/core';
import { AppThemes } from '@sports-alliance/sports-lib';
import { LoggerService } from './logger.service';
import {
  MapStyleName,
  MapStyleOption,
  MapStyleState,
  MapStyleServiceInterface,
  SUPPORTED_MAP_STYLES
} from './map/map-style.types';
import { MapboxStyleSynchronizer } from './map/mapbox-style-synchronizer';

@Injectable({
  providedIn: 'root'
})
export class MapStyleService implements MapStyleServiceInterface {
  // Canonical style URLs
  readonly standard = 'mapbox://styles/mapbox/standard';
  readonly standardSatellite = 'mapbox://styles/mapbox/standard-satellite';
  readonly outdoors = 'mapbox://styles/mapbox/outdoors-v12';
  private readonly supportedStyles: readonly MapStyleName[] = SUPPORTED_MAP_STYLES;
  private readonly supportedStyleSet = new Set<MapStyleName>(this.supportedStyles);
  private readonly supportedStyleOptions: readonly MapStyleOption[] = [
    { value: 'default', label: 'Default' },
    { value: 'satellite', label: 'Satellite' },
    { value: 'outdoors', label: 'Outdoors' },
  ];

  constructor(private logger: LoggerService) { }

  public createSynchronizer(map: any, initialState?: MapStyleState): MapboxStyleSynchronizer {
    return new MapboxStyleSynchronizer(map, this, this.logger, initialState);
  }

  public getDefaultStyle(): MapStyleName {
    return 'default';
  }

  public getSupportedStyles(): readonly MapStyleName[] {
    return this.supportedStyles;
  }

  public getSupportedStyleOptions(): readonly MapStyleOption[] {
    return this.supportedStyleOptions;
  }

  public normalizeStyle(mapStyle: string | null | undefined): MapStyleName {
    if (typeof mapStyle !== 'string') {
      return this.getDefaultStyle();
    }

    const normalizedStyle = mapStyle.trim().toLowerCase() as MapStyleName;

    return this.supportedStyleSet.has(normalizedStyle) ? normalizedStyle : this.getDefaultStyle();
  }

  /**
   * Resolve the style URL (and preset, if applicable) given a logical style + theme.
   */
  public resolve(mapStyle: MapStyleName | undefined, theme: AppThemes): MapStyleState {
    const style = this.normalizeStyle(mapStyle);

    switch (style) {
      case 'satellite':
        // User requested no dark style for satellite
        return { styleUrl: this.standardSatellite, preset: 'day' };
      case 'outdoors':
        return { styleUrl: this.outdoors };
      case 'default':
      default:
        return { styleUrl: this.standard, preset: this.getPreset(theme) };
    }
  }

  public isStandard(styleUrl?: string): boolean {
    return styleUrl === this.standard || styleUrl === this.standardSatellite;
  }

  public getPreset(theme: AppThemes): 'day' | 'night' {
    return theme === AppThemes.Dark ? 'night' : 'day';
  }

  /**
   * Apply the Standard preset if applicable. No retries; logs success/failure.
   */
  public applyStandardPreset(map: any, styleUrl: string | undefined, preset: 'day' | 'night' | undefined) {
    if (!map || typeof map.setConfigProperty !== 'function' || typeof map.getConfigProperty !== 'function') {
      if (!map || typeof map.setConfigProperty !== 'function') {
        this.logger.warn('[MapStyleService] setConfigProperty unavailable; cannot apply preset');
      }

      return;
    }

    if (!this.isStandard(styleUrl) || !preset) return;

    try {
      const current = map.getConfigProperty('basemap', 'lightPreset');

      if (current === preset) {
        // Already set, avoid redundant call which triggers 'styledata' and causes infinite loops
        return;
      }

      map.setConfigProperty('basemap', 'lightPreset', preset);
      this.logger.info('[MapStyleService] Applied standard lightPreset', { preset, styleUrl });
    } catch (error) {
      this.logger.error('[MapStyleService] Failed to apply standard lightPreset', { preset, styleUrl, error });
    }
  }

  /**
   * Attach listeners to re-apply preset when the style finishes loading.
   * Should be called once per map instance.
   */
  public enforcePresetOnStyleEvents(map: any, getState: () => { styleUrl?: string, preset?: 'day' | 'night' }) {
    if (!map || !map.on) return;

    const handler = () => {
      const { styleUrl, preset } = getState();
      this.applyStandardPreset(map, styleUrl, preset);
    };

    map.on('style.load', handler);
    map.on('styledata', handler);
  }

  /**
   * Lighten the activity color in dark theme to keep polylines visible.
   */
  public adjustColorForTheme(color: string, theme: AppThemes): string {
    if (theme !== AppThemes.Dark) return color;

    if (!color) return color;
    let hex = color.trim().toLowerCase();

    if (hex.startsWith('#')) hex = hex.slice(1);

    if (hex.length === 3) hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;

    // Simple check for "black" or "white" names if they slip through
    if (hex === 'black') hex = '000000';

    if (hex === 'white') hex = 'ffffff';

    if (hex.length !== 6 || !/^[0-9a-f]{6}$/.test(hex)) {
      // Fallback for invalid/unsupported formats in Dark Mode to ensure visibility
      return '#aaaaaa';
    }

    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    let l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }

      h /= 6;
    }

    const targetL = 0.65; // Balanced for Mapbox Standard Night visibility
    const targetS = 0.8; // High saturation to contrast with dark map

    if (l < targetL) {
      l = targetL;
      // Neutral device colors must stay neutral, including the Okabe–Ito black.
      s = max === min ? 0 : targetS;
    }

    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;

      if (t > 1) t -= 1;

      if (t < 1 / 6) return p + (q - p) * 6 * t;

      if (t < 1 / 2) return q;

      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;

      return p;
    };

    let nr: number, ng: number, nb: number;

    if (s === 0) {
      nr = ng = nb = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      nr = hue2rgb(p, q, h + 1 / 3);
      ng = hue2rgb(p, q, h);
      nb = hue2rgb(p, q, h - 1 / 3);
    }

    const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');

    return `#${toHex(nr)}${toHex(ng)}${toHex(nb)}`;
  }
}
