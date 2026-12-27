import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, BaseRouteReuseStrategy } from '@angular/router';

const COMPARISON_PATHS = new Set(['tools/compare', 'tools/compare/saved']);

/** Keep one comparison workspace across its two URLs, including route data and the active draft. */
@Injectable()
export class ComparisonRouteReuseStrategy extends BaseRouteReuseStrategy {
  override shouldReuseRoute(future: ActivatedRouteSnapshot, current: ActivatedRouteSnapshot): boolean {
    return super.shouldReuseRoute(future, current)
      || (future.component === current.component
        && COMPARISON_PATHS.has(future.routeConfig?.path ?? '')
        && COMPARISON_PATHS.has(current.routeConfig?.path ?? ''));
  }
}
