/**
 * Routes that present public content instead of an authenticated workspace.
 * The shell uses this registry to keep public content visible while browser
 * authentication resolves.
 */
const PUBLIC_CONTENT_PATHS = new Set([
  '/',
  '/pricing',
  '/help',
  '/releases',
  '/press',
  '/policies',
  '/privacy',
  '/terms',
  '/tools',
  '/tools/compare',
  '/tools/compare/saved',
  '/integrations',
  '/integrations/garmin',
  '/integrations/suunto',
  '/integrations/coros',
  '/integrations/wahoo',
  '/features',
  '/features/workout-data-comparison',
  // Keep legacy comparison URLs public while the client performs local redirects.
  // Firebase Hosting handles production requests with permanent redirects.
  '/features/workout-file-comparison',
  '/features/sports-watch-benchmark',
  '/features/supported-activities',
  '/features/activity-calendar',
  '/features/training-analysis',
  '/features/training-plans',
  '/features/training-dashboard',
  '/features/activity-map',
  '/features/health',
  '/features/mcp-server',
  '/features/ai-insights',
  '/features/fit-gpx-tcx-file-analyzer',
  '/features/fit-gpx-route-files',
  '/guides',
  '/guides/strava-to-suunto',
  '/guides/strava-to-garmin',
  '/guides/strava-to-wahoo',
  '/guides/strava-to-coros',
  '/guides/sync-garmin-to-suunto',
  '/guides/sync-garmin-to-wahoo',
  '/guides/sync-coros-to-suunto',
  '/guides/sync-wahoo-to-suunto',
  '/guides/wahoo-garmin-training-data',
  '/guides/compare-garmin-suunto-gps',
  '/guides/garmin-data-chatgpt',
  '/guides/import-activities-to-suunto',
  '/guides/import-activities-to-wahoo',
  '/guides/sync-suunto-routes-to-garmin-courses',
  '/guides/centralize-garmin-suunto-coros-workout-data',
]);

const AUTH_SENSITIVE_PUBLIC_STARTUP_PATHS = new Set([
  '/tools/compare',
  '/tools/compare/saved',
]);

const PUBLIC_STARTUP_PREFIXES = [
  '/share/event/',
  '/share/comparison/',
] as const;

export function hasAngularServerContext(documentRef: Document | null | undefined): boolean {
  return !!documentRef?.querySelector('app-root[ng-server-context]');
}

export function isReturningCompareStartupDocument(documentRef: Document | null | undefined): boolean {
  return documentRef?.body?.dataset.qsCompareStartup === 'returning' && documentRoutePath(documentRef) === '/tools/compare';
}

/**
 * Google Translate serves pages through `*.translate.goog` and may rewrite text
 * nodes before Angular boots. Hydration requires the client DOM to match the
 * prerendered DOM exactly, so translated proxy documents must client-render.
 */
export function shouldProvideClientHydrationForRuntime(
  documentRef: Document | null | undefined,
  hasBrowserWindow: boolean,
): boolean {
  if (!hasBrowserWindow) return true;

  if (isGoogleTranslateProxyDocument(documentRef) || !hasAngularServerContext(documentRef)) return false;

  // Hydrating the guest header can leave its Login button beside Dashboard until Angular stabilizes.
  // Rebuild Compare behind the returning visitor's startup screen while the resolver checks the session.
  return !isReturningCompareStartupDocument(documentRef);
}

export function documentRoutePath(documentRef: Document | null | undefined): string {
  const location = documentRef?.location;

  return normalizeRoutePath(location ? `${location.pathname}${location.search}${location.hash}` : '/');
}

export function isPublicStartupPath(path: string): boolean {
  return isPublicContentPath(path);
}

export function isPublicContentPath(path: string): boolean {
  const normalizedPath = normalizeRoutePath(path);

  return PUBLIC_CONTENT_PATHS.has(normalizedPath)
    || PUBLIC_STARTUP_PREFIXES.some(prefix => normalizedPath.startsWith(prefix));
}

export function isPublicStartupDocument(documentRef: Document | null | undefined): boolean {
  return isPublicStartupPath(documentRoutePath(documentRef));
}

export function isRouteLoaderSuppressedStartupPath(path: string): boolean {
  return PUBLIC_CONTENT_PATHS.has(normalizeRoutePath(path));
}

export function isRouteLoaderSuppressedStartupDocument(documentRef: Document | null | undefined): boolean {
  return isRouteLoaderSuppressedStartupPath(documentRoutePath(documentRef));
}

export function isAuthSensitivePublicStartupPath(path: string): boolean {
  return AUTH_SENSITIVE_PUBLIC_STARTUP_PATHS.has(normalizeRoutePath(path));
}

export function isAuthSensitivePublicStartupDocument(documentRef: Document | null | undefined): boolean {
  return isAuthSensitivePublicStartupPath(documentRoutePath(documentRef));
}

export function isSameDocumentRoutePath(documentRef: Document | null | undefined, nextUrl: string): boolean {
  return documentRoutePath(documentRef) === normalizeRoutePath(nextUrl, documentRef);
}

function normalizeRoutePath(rawUrl: string, documentRef?: Document | null): string {
  const baseUrl = resolveBaseUrl(documentRef);

  try {
    const parsedUrl = new URL(rawUrl || '/', baseUrl);

    return normalizePathname(parsedUrl.pathname);
  } catch {
    return normalizePathname((rawUrl || '/').split(/[?#]/, 1)[0] || '/');
  }
}

function resolveBaseUrl(documentRef?: Document | null): string {
  const origin = documentRef?.location?.origin;

  return origin && origin !== 'null' ? origin : 'http://localhost';
}

function isGoogleTranslateProxyDocument(documentRef: Document | null | undefined): boolean {
  const hostname = documentRef?.location?.hostname?.toLowerCase();

  return hostname === 'translate.goog' || !!hostname?.endsWith('.translate.goog');
}

function normalizePathname(pathname: string): string {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;

  return normalized === '/' ? normalized : normalized.replace(/\/+$/, '');
}
