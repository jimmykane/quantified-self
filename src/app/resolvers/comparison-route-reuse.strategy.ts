import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, BaseRouteReuseStrategy } from '@angular/router';
import { BENCHMARK_ANALYSIS_PATH, BENCHMARK_REPORT_PATH } from '../helpers/benchmark-report-route.helper';

const COMPARISON_PATHS = new Set(['tools/compare', 'tools/compare/saved']);
const BENCHMARK_PATHS = new Set([BENCHMARK_REPORT_PATH, BENCHMARK_ANALYSIS_PATH]);

/** Keep one comparison workspace across its views and retain a benchmark context only for the same owner and event. */
@Injectable()
export class ComparisonRouteReuseStrategy extends BaseRouteReuseStrategy {
  override shouldReuseRoute(future: ActivatedRouteSnapshot, current: ActivatedRouteSnapshot): boolean {
    if (BENCHMARK_PATHS.has(future.routeConfig?.path ?? '') && BENCHMARK_PATHS.has(current.routeConfig?.path ?? '')) {
      return future.component === current.component
        && future.paramMap.get('userID') === current.paramMap.get('userID')
        && future.paramMap.get('eventID') === current.paramMap.get('eventID');
    }

    return super.shouldReuseRoute(future, current)
      || (future.component === current.component
        && COMPARISON_PATHS.has(future.routeConfig?.path ?? '')
        && COMPARISON_PATHS.has(current.routeConfig?.path ?? ''));
  }
}
