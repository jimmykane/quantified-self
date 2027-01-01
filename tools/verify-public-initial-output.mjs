import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';
import {
  ACTIVITY_MAP_PRERENDER_METADATA,
  COROS_INTEGRATION_PRERENDER_METADATA,
  GARMIN_CHATGPT_PRERENDER_METADATA,
  HOME_PRERENDER_METADATA,
  PRESS_PRERENDER_METADATA,
  PRICING_PRERENDER_METADATA,
  RELEASES_PRERENDER_METADATA,
  GUIDE_PRERENDER_METADATA,
  TOOLS_COMPARE_PRERENDER_METADATA,
  TRAINING_PLANS_PRERENDER_METADATA,
} from './public-prerender-metadata.mjs';

const outputDirectory = path.resolve(process.argv[2] ?? 'dist/browser');
const indexPath = path.join(outputDirectory, 'index.html');
const prerenderManifestPath = path.join(path.dirname(outputDirectory), 'prerendered-routes.json');
const sourceMapCache = new Map();

// Moving account-only initialization out of startup also moves shared chart code
// into the preview. Bound both its first use and the combined page journey.
const HOME_SIGNAL_PREVIEW_INCREMENTAL_STATIC_BUDGET_BYTES = 192 * 1024;

// The Android PR's production startup measures 3175.1 KiB with the signal preview.
// The shared UI style refactor has an approved additional 12 KiB margin.
const HOME_WITH_SIGNAL_PREVIEW_STATIC_BUDGET_BYTES = 3192 * 1024;
const TRAINING_PLANS_ROUTE = '/features/training-plans';

const TRAINING_PLANS_SOCIAL_IMAGE_PATH = path.join(
  outputDirectory,
  'assets/images/training-plans-social.png',
);

const prerenderedPageSourcePatterns = [
  /^src\/app\/components\/home\/home\.component\.ts$/,
  /^src\/app\/components\/help\/help-page\.component\.ts$/,
  /^src\/app\/components\/policies\/policies\.component\.ts$/,
  /^src\/app\/components\/public-pricing\/public-pricing\.component\.ts$/,
  /^src\/app\/components\/whats-new\/whats-new-page\.component\.ts$/,
  /^src\/app\/components\/press\/press-page\.component\.ts$/,
  /^src\/app\/components\/integrations\/integrations-hub-page\.component\.ts$/,
  /^src\/app\/components\/integrations\/provider-integration-page\.component\.ts$/,
  /^src\/app\/components\/features\/workout-data-comparison-page\.component\.ts$/,
  /^src\/app\/components\/features\/supported-activities-page\.component\.ts$/,
  /^src\/app\/components\/public-seo\/public-seo-page\.component\.ts$/,
  /^src\/app\/components\/public-seo\/garmin-chatgpt-guide\.component\.ts$/,
  /^src\/app\/components\/tools\/tools-hub-page\.component\.ts$/,
  /^src\/app\/components\/tools\/tools-compare-page\.component\.ts$/,
];

if (!fs.existsSync(indexPath)) {
  throw new Error(`Expected a production browser output at ${indexPath}. Run the production build first.`);
}

const indexHtml = fs.readFileSync(indexPath, 'utf8');
const indexedJavaScriptAssets = collectAssets(indexHtml, '.js');
const initialStylesheets = collectAssets(indexHtml, '.css');
const applicationAssets = findAssetsContainingSource(/^src\/app\/app\.module\.ts$/);
const homeRouteAssets = findAssetsContainingSource(/^src\/app\/components\/home\/home\.component\.ts$/);

const homeSignalPreviewAssets = findAssetsContainingSource(
  /^src\/app\/components\/home\/home-signal-charts-preview\.component\.ts$/,
);

const prerenderedRouteAssets = prerenderedPageSourcePatterns.flatMap(findAssetsContainingSource);

const homeStartupJavaScriptAssets = collectStaticDependencyGraph([
  ...indexedJavaScriptAssets,
  ...applicationAssets,
  ...homeRouteAssets,
]);

const publicStartupJavaScriptAssets = collectStaticDependencyGraph([
  ...indexedJavaScriptAssets,
  ...applicationAssets,
  ...prerenderedRouteAssets,
]);

const homeStartupSourceRecords = uniqueSourceRecords(homeStartupJavaScriptAssets.flatMap(readSourceRecords));
const publicStartupSourceRecords = uniqueSourceRecords(publicStartupJavaScriptAssets.flatMap(readSourceRecords));
const signInRouteAssets = findAssetsContainingSource(/^src\/app\/modules\/login\.module\.ts$/);

if (signInRouteAssets.length === 0) {
  throw new Error('Expected the sign-in module in the release output.');
}

const signInStartupAssets = collectStaticDependencyGraph(signInRouteAssets);
const signInSourceRecords = uniqueSourceRecords(signInStartupAssets.flatMap(readSourceRecords));

assertNoSourceRecords(
  'activity-data services or broad UI modules',
  signInSourceRecords,
  /^src\/app\/(?:services\/(?:app\.(?:event|original-file-hydration)|activity-send)\.service|modules\/(?:shared|material)\.module)\.ts$/,
  'sign-in startup graph',
);

const homeSignalPreviewJavaScriptAssets = collectStaticDependencyGraph(homeSignalPreviewAssets);

const homeSignalPreviewSourceRecords = uniqueSourceRecords(
  homeSignalPreviewJavaScriptAssets.flatMap(readSourceRecords),
);

const homeStartupAssetSet = new Set(homeStartupJavaScriptAssets);

const homeSignalPreviewIncrementalStaticAssets = homeSignalPreviewJavaScriptAssets.filter(
  asset => !homeStartupAssetSet.has(asset),
);

assertNoHomeStartupSource(
  'route-only public page content',
  /^src\/app\/components\/(?:features\/(?:workout-data-comparison-page|supported-activities-page)|integrations\/integration-pages|public-seo\/(?:public-seo-pages|training-plans-page))\.content\.ts$/,
);

assertNoHomeStartupSource(
  'unused event data runtime',
  /^src\/app\/services\/app\.event\.service\.ts$/,
);

assertNoHomeStartupSource(
  'signed-in activity delivery tracking',
  /^src\/app\/services\/activity-send\.service\.ts$/,
);

assertNoHomeStartupSource(
  'route-only legal policy content',
  /^src\/app\/shared\/policies\.content\.ts$/,
);

assertNoHomeStartupSource(
  'private route-detail hydration runtime',
  /^src\/app\/(?:resolvers\/route\.resolver|services\/app\.(?:file|original-file-hydration|route|route-hydration)\.service)\.ts$/,
);

assertNoHomeStartupSource(
  'admin-only service runtime',
  /^src\/app\/services\/admin\.service\.ts$/,
);

assertNoStartupSource('Mapbox', /(?:^|\/)(?:mapbox-gl|mapbox-loader)(?:[./]|$)/);

assertNoStartupSource(
  'native Android listeners',
  /^src\/app\/(?:authentication\/android-(?:email-link|provider-return)|services\/android-(?:activity-share|notification))\.service\.ts$/,
);

assertNoHomeStartupSource(
  'account settings normalization or chart metric catalogs',
  /^src\/app\/(?:utils\/app\.user\.utilities|helpers\/app-chart-data-types\.helper)\.ts$/,
);

assertNoSourceRecords(
  'account settings normalization or chart metric catalogs',
  uniqueSourceRecords(collectStaticDependencyGraph(findAssetsContainingSource(
    /^src\/app\/components\/public-seo\/public-seo-page\.component\.ts$/,
  )).flatMap(readSourceRecords)),
  /^src\/app\/(?:utils\/app\.user\.utilities|helpers\/app-chart-data-types\.helper)\.ts$/,
  'public guide/feature page startup graph',
);

assertNoStartupSource(
  'eager regional locale catalog',
  /node_modules\/(?:dayjs\/locale|@angular\/common\/locales)\//,
);

assertNoStartupSource(
  'deferred Training examples and charts',
  /^src\/app\/components\/(?:public-seo\/training-explorer-preview\.(?:component|data)|training\/training-(?:readiness-trend|power-systems-trend|durability-trajectory)-chart\.component)\.ts$/,
);

assertNoStartupSource('training plan scheduling and workout prescriptions', /^shared\/(?:training-plan-templates|foundational-running-plan)\.ts$/);

assertNoStartupSource(
  'deferred Training Plans preview',
  /^src\/app\/components\/public-seo\/training-plans-preview\.(?:component|data)\.ts$/,
);

const trainingPreviewAssets = findAssetsContainingSource(/^src\/app\/components\/public-seo\/training-explorer-preview\.component\.ts$/);

assertNoSourceRecords(
  'authenticated Training data loading',
  uniqueSourceRecords(collectStaticDependencyGraph(trainingPreviewAssets).flatMap(readSourceRecords)),
  /^src\/app\/(?:components\/training\/training-workspace\.component|modules\/training\.module|services\/dashboard-derived-metrics\.service)\.ts$/,
  'deferred public Training preview graph',
);

const trainingPlansPreviewAssets = findAssetsContainingSource(
  /^src\/app\/components\/public-seo\/training-plans-preview\.component\.ts$/,
);

const trainingPlansPreviewSourceRecords = uniqueSourceRecords(
  collectStaticDependencyGraph(trainingPlansPreviewAssets).flatMap(readSourceRecords),
);

assertNoSourceRecords(
  'authenticated Training Plans or provider-delivery runtime',
  trainingPlansPreviewSourceRecords,
  /^src\/app\/(?:components\/plans\/(?:plans-workspace|training-delivery-(?:button|dialog))\.component|services\/training-(?:plans|delivery)\.service|helpers\/training-delivery-(?:display|rollout|summary)\.helper)\.ts$/,
  'deferred public Training Plans preview graph',
);

assertNoSourceRecords(
  'authentication, Firebase, or account-data runtime',
  trainingPlansPreviewSourceRecords,
  /(?:^|\/)(?:src\/app\/(?:authentication|firebase)\/|src\/app\/services\/app\.(?:functions|user)\.service\.ts$|shared\/user-profile-firestore\.ts$|node_modules\/(?:@angular\/fire|@firebase|firebase)\/)/,
  'deferred public Training Plans preview graph',
);

assertNoSourceRecords(
  'broad shared or Material module',
  trainingPlansPreviewSourceRecords,
  /^src\/app\/modules\/(?:shared|material)\.module\.ts$/,
  'deferred public Training Plans preview graph',
);

assertNoStartupSource('dashboard upload UI', /\/components\/(?:dashboard\/dashboard-header-upload|upload\/upload-activities)\//);

assertNoStartupSource(
  'broad shared or Material module',
  /^src\/app\/modules\/(?:shared|material)\.module\.ts$/,
);

assertNoStartupSource(
  'route-only onboarding and pricing UI',
  /\/components\/(?:onboarding\/onboarding|pricing\/pricing)\.component\.ts$/,
);

assertNoStartupSource(
  "interaction-only What's New UI",
  /\/components\/whats-new\/whats-new-dialog\.component\.ts$/,
);

assertNoHomeStartupSource(
  'release-note feed UI',
  /\/components\/whats-new\/whats-new-(?:page|feed|item)\.component\.ts$/,
);

assertNoStartupSource(
  'capability-failure browser upgrade UI',
  /\/components\/browser-upgrade-dialog\/browser-upgrade-dialog\.component\.ts$/,
);

assertNoStartupSource(
  'interaction-only comparison UI',
  /\/components\/(?:benchmark\/benchmark-(?:bottom-sheet|selection-dialog)|confirmation-dialog\/confirmation-dialog|event-tags\/event-tags-dialog|tools\/device-color-preferences-dialog)\.component\.ts$/,
);

assertNoSourceRecords(
  'broad chart dependencies',
  homeSignalPreviewSourceRecords,
  /^src\/app\/(?:services\/app\.event\.service|modules\/(?:app-charts|material|shared)\.module)\.ts$/,
  'deferred home signal preview graph',
);

assertNoInitialStylesheet('Mapbox', /mapboxgl-/);

assertTrainingPlansSocialImage();

assertPrerenderedDocuments();

const homeStartupBytes = homeStartupJavaScriptAssets.reduce((total, asset) => (
  total + fs.statSync(path.join(outputDirectory, asset)).size
), 0);

const publicStartupBytes = publicStartupJavaScriptAssets.reduce((total, asset) => (
  total + fs.statSync(path.join(outputDirectory, asset)).size
), 0);

const homeSignalPreviewIncrementalStaticBytes = homeSignalPreviewIncrementalStaticAssets.reduce((total, asset) => (
  total + fs.statSync(path.join(outputDirectory, asset)).size
), 0);

const homeWithSignalPreviewStaticBytes = homeStartupBytes + homeSignalPreviewIncrementalStaticBytes;

if (homeWithSignalPreviewStaticBytes > HOME_WITH_SIGNAL_PREVIEW_STATIC_BUDGET_BYTES) {
  throw new Error(`Home plus its signal preview exceeded its ${formatBytes(HOME_WITH_SIGNAL_PREVIEW_STATIC_BUDGET_BYTES)} static budget: ${formatBytes(homeWithSignalPreviewStaticBytes)}.`);
}

if (homeSignalPreviewIncrementalStaticBytes > HOME_SIGNAL_PREVIEW_INCREMENTAL_STATIC_BUDGET_BYTES) {
  throw new Error(
    `Deferred home signal preview exceeded its ${formatBytes(HOME_SIGNAL_PREVIEW_INCREMENTAL_STATIC_BUDGET_BYTES)} incremental static budget: `
    + `${formatBytes(homeSignalPreviewIncrementalStaticBytes)} across ${homeSignalPreviewIncrementalStaticAssets.length} JS assets.`,
  );
}

const sportsLibBaseline = sourceBaseline(homeStartupSourceRecords, /@sports-alliance\/sports-lib/);

const authBaseline = sourceBaseline(
  homeStartupSourceRecords,
  /(?:^|\/)(?:src\/app\/authentication|node_modules\/(?:@angular\/fire|@firebase|firebase))(?:\/|$)/,
);

console.log(`Verified prerendered public startup union: ${publicStartupJavaScriptAssets.length} JS assets, ${formatBytes(publicStartupBytes)} raw.`);

console.log(`Home startup baseline: ${homeStartupJavaScriptAssets.length} JS assets, ${formatBytes(homeStartupBytes)} raw.`);

console.log(`Home plus signal preview: ${formatBytes(homeWithSignalPreviewStaticBytes)} raw.`);

console.log(`Home Sports Lib baseline: ${sportsLibBaseline.count} source module(s), ${formatBytes(sportsLibBaseline.bytes)} source bytes.`);

console.log(`Home auth/Firebase baseline: ${authBaseline.count} source module(s), ${formatBytes(authBaseline.bytes)} source bytes.`);

console.log(
  `Deferred home signal preview: ${homeSignalPreviewIncrementalStaticAssets.length} incremental static JS assets, `
  + `${formatBytes(homeSignalPreviewIncrementalStaticBytes)} raw.`,
);

function collectAssets(html, extension) {
  const assetPattern = new RegExp(`(?:src|href)="([^\"]+\\${extension})"`, 'g');

  return [...html.matchAll(assetPattern)]
    .map((match) => match[1])
    .filter((asset) => asset && !asset.startsWith('assets/'));
}

function readSourceRecords(asset) {
  const sourceMap = readSourceMap(asset);

  return (sourceMap.sources ?? []).map((source, index) => ({
    source,
    content: sourceMap.sourcesContent?.[index] ?? '',
  }));
}

function readSourceMap(asset) {
  const cachedSourceMap = sourceMapCache.get(asset);

  if (cachedSourceMap) {
    return cachedSourceMap;
  }

  const sourceMapPath = path.join(outputDirectory, `${asset}.map`);

  if (!fs.existsSync(sourceMapPath)) {
    throw new Error(`Expected hidden source map for startup asset ${asset}.`);
  }

  const sourceMap = JSON.parse(fs.readFileSync(sourceMapPath, 'utf8'));
  sourceMapCache.set(asset, sourceMap);

  return sourceMap;
}

function findAssetsContainingSource(sourcePattern) {
  const assets = fs.readdirSync(outputDirectory)
    .filter((asset) => asset.endsWith('.js.map'))
    .map((sourceMapAsset) => sourceMapAsset.slice(0, -'.map'.length))
    .filter((asset) => (
      (readSourceMap(asset).sources ?? []).some((source) => sourcePattern.test(source))
    ));

  if (assets.length === 0) {
    throw new Error(`Could not locate a browser asset containing source ${sourcePattern}.`);
  }

  return assets;
}

function collectStaticDependencyGraph(seedAssets) {
  const assets = new Set();
  const queue = [...new Set(seedAssets)];

  while (queue.length > 0) {
    const asset = queue.shift();

    if (!asset || assets.has(asset)) {
      continue;
    }

    assets.add(asset);

    const assetPath = path.join(outputDirectory, asset);

    if (!fs.existsSync(assetPath)) {
      throw new Error(`Startup asset ${asset} does not exist.`);
    }

    const source = fs.readFileSync(assetPath, 'utf8');
    const staticImportPattern = /\b(?:import|export)(?!\s*\()\s*(?:[^"'();]*?from\s*)?["']\.\/([^"']+\.js)["']/g;

    for (const match of source.matchAll(staticImportPattern)) {
      queue.push(match[1]);
    }
  }

  return [...assets].sort();
}

function uniqueSourceRecords(records) {
  return [...new Map(records.map((record) => [record.source, record])).values()];
}

function assertNoStartupSource(label, pattern) {
  const matches = publicStartupSourceRecords.filter(({ source }) => pattern.test(source));

  if (matches.length > 0) {
    throw new Error(`${label} leaked into a prerendered public startup graph: ${matches.map(({ source }) => source).join(', ')}`);
  }
}

function assertNoHomeStartupSource(label, pattern) {
  const matches = homeStartupSourceRecords.filter(({ source }) => pattern.test(source));

  if (matches.length > 0) {
    throw new Error(`${label} leaked into the home startup graph: ${matches.map(({ source }) => source).join(', ')}`);
  }
}

function assertNoSourceRecords(label, records, pattern, graphLabel) {
  const matches = records.filter(({ source }) => pattern.test(source));

  if (matches.length > 0) {
    throw new Error(`${label} leaked into the ${graphLabel}: ${matches.map(({ source }) => source).join(', ')}`);
  }
}

function assertNoInitialStylesheet(label, pattern) {
  for (const asset of initialStylesheets) {
    const stylesheet = fs.readFileSync(path.join(outputDirectory, asset), 'utf8');

    if (pattern.test(stylesheet)) {
      throw new Error(`${label} stylesheet leaked into the public initial output: ${asset}`);
    }
  }
}

function assertHomeFlowAnimations(documentRef) {
  const css = [...documentRef.querySelectorAll('style')].map(style => style.textContent).join('\n');
  const keyframes = new Set([...css.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)].map(match => match[1]));
  const declarations = [...css.matchAll(/\banimation(?:-name)?\s*:\s*([^;}]+)/g)].map(match => match[1]);

  for (const animation of ['heroConnectionFlow', 'heroBorderTravel']) {
    const names = declarations.flatMap(value => [...value.matchAll(new RegExp(`\\b[\\w-]*${animation}\\b`, 'g'))]
      .map(match => match[0]));

    if (names.length === 0 || names.some(name => !keyframes.has(name))) {
      throw new Error(`Homepage ${animation} references missing keyframes in optimized, encapsulated CSS.`);
    }
  }
}

function assertPrerenderedDocuments() {
  const documentPaths = collectIndexDocuments(outputDirectory);
  const actualRoutes = documentPaths.map(routeForDocument);
  const expectedRoutes = readPrerenderedRoutes();
  const actualRouteSet = new Set(actualRoutes);
  const expectedRouteSet = new Set(expectedRoutes);
  const missingRoutes = expectedRoutes.filter(route => !actualRouteSet.has(route));
  const unexpectedRoutes = actualRoutes.filter(route => !expectedRouteSet.has(route));

  if (missingRoutes.length > 0 || unexpectedRoutes.length > 0) {
    const details = [
      missingRoutes.length > 0 ? `missing: ${missingRoutes.join(', ')}` : '',
      unexpectedRoutes.length > 0 ? `unexpected: ${unexpectedRoutes.join(', ')}` : '',
    ].filter(Boolean).join('; ');

    throw new Error(`Prerendered browser documents do not match the generated route manifest (${details}).`);
  }

  for (const documentPath of documentPaths) {
    const route = routeForDocument(documentPath);
    const dom = new JSDOM(fs.readFileSync(documentPath, 'utf8'));
    const documentRef = dom.window.document;

    if (route === '/') {
      assertHomeFlowAnimations(documentRef);
      assertPublicSnapshotMetadata(documentRef, route, HOME_PRERENDER_METADATA);

      if (!documentRef.querySelector('.hero-press a[href="/press"]') || !documentRef.querySelector('.reviewer-press a[href="/press"]')) {
        throw new Error('Prerendered homepage is missing the hero or reviewer press page link.');
      }

      if (documentRef.querySelector('.home-press')) {
        throw new Error('Prerendered homepage contains a duplicate press section.');
      }
    }

    if (documentRef.querySelector('.guest-sign-in-panel, app-shell-header [aria-label="Login or Register"], a[href^="/login"], .plan-cta')
      || documentRef.querySelector('app-shell-header')?.textContent.includes('Login or Register')) {
      throw new Error(`Prerendered ${route} must wait for confirmed sign-out before offering guest actions.`);
    }

    assertDocumentValue(route, 'title', documentRef.title);
    assertDocumentValue(
      route,
      'meta description',
      documentRef.querySelector('meta[name="description"]')?.getAttribute('content'),
    );
    assertDocumentValue(route, 'H1', documentRef.querySelector('h1')?.textContent);

    if (!documentRef.querySelector('footer.public-footer')) {
      throw new Error(`Prerendered route ${route} is missing the public footer.`);
    }

    if (!documentRef.querySelector('footer.public-footer a[href="/features/health"]')) {
      throw new Error(`Prerendered route ${route} is missing the public Health footer link.`);
    }

    if (!documentRef.querySelector('footer.public-footer a[href="/press"]')) {
      throw new Error(`Prerendered route ${route} is missing the public press footer link.`);
    }

    for (const preview of documentRef.querySelectorAll('app-public-feature-preview')) {
      if (!preview.querySelector(':scope > div[data-nosnippet]')) {
        throw new Error(`Prerendered route ${route} is missing a native snippet exclusion around a public preview.`);
      }
    }

    if (documentRef.querySelector('app-training-explorer-preview')) {
      throw new Error(`Prerendered route ${route} eagerly rendered the interactive Training examples.`);
    }

    if (documentRef.querySelector('app-training-plans-preview')) {
      throw new Error(`Prerendered route ${route} eagerly rendered the interactive Training Plans preview.`);
    }

    const jsonLdScripts = [...documentRef.querySelectorAll('script[type="application/ld+json"]')];

    if (jsonLdScripts.length === 0) {
      throw new Error(`Prerendered route ${route} is missing JSON-LD.`);
    }

    for (const script of jsonLdScripts) {
      try {
        JSON.parse(script.textContent ?? '');
      } catch (error) {
        throw new Error(`Prerendered route ${route} contains invalid JSON-LD.`, { cause: error });
      }
    }

    if (route === '/' || route === '/features') {
      const showcase = documentRef.querySelector('app-public-training-catalog');

      for (const fragment of ['plan-first-run', 'plan-first-ride', 'plan-tredict-running-base', 'free-training-plans']) {
        if (!showcase?.querySelector(`a[href="${TRAINING_PLANS_ROUTE}#${fragment}"]`) || showcase.closest('[data-nosnippet]')) {
          throw new Error(`Prerendered ${route} is missing its public catalog link to #${fragment}.`);
        }
      }
    }

    const guideMetadata = GUIDE_PRERENDER_METADATA[route];

    if (guideMetadata) {
      assertPublicSnapshotMetadata(documentRef, route, guideMetadata);
      const schema = JSON.parse(jsonLdScripts[0].textContent);
      const steps = schema.mainEntity?.find(entity => entity['@type'] === 'HowTo')?.step;
      const visibleSteps = documentRef.querySelectorAll('.how-to-list li');

      if (!steps?.length || steps.length !== visibleSteps.length
        || steps.some((step, index) => !visibleSteps[index].textContent.includes(step.text))) {
        throw new Error('Prerendered guide steps differ from the HowTo schema on ' + route);
      }
    }

    if (route === '/guides/garmin-data-chatgpt') {
      const expected = GARMIN_CHATGPT_PRERENDER_METADATA;

      if (documentRef.title !== expected.title + ' - Quantified Self'
        || documentRef.querySelector('meta[name="description"]')?.content !== expected.description
        || documentRef.querySelector('h1')?.textContent.trim() !== expected.h1
        || documentRef.querySelector('link[rel="canonical"]')?.href !== 'https://quantified-self.io' + route
        || !documentRef.querySelector('article a[href="/services?serviceName=mcp"]')
        || !documentRef.querySelector('.try-it app-mcp-starter-prompts p')?.textContent.includes('four weeks')) {
        throw new Error('The prerendered Garmin and ChatGPT guide is missing its metadata, question or setup link.');
      }

      const examples = documentRef.querySelector('section[aria-labelledby="examples"]');

      for (const id of ['ride-and-race', 'training-and-sleep', 'activity-history', 'workout-planning', 'more-questions']) {
        if (!examples?.querySelector('h3#' + id) || !examples.querySelector('nav a[href="' + route + '#' + id + '"]')) {
          throw new Error('Missing example topic or link in prerendered guide: ' + id);
        }
      }

      if (examples.querySelectorAll('app-mcp-starter-prompts button').length !== 11
        || !examples.textContent.includes('Illustrative sleep example')
        || !examples.textContent.includes('Receipt on the watch was never confirmed')) {
        throw new Error('Missing reader questions or evidence labels in the prerendered guide.');
      }

      for (const file of ['garmin-recordings', 'chatgpt-answer', 'garmin-connected', 'chatgpt-setup',
        'garmin-ride', 'race-metrics', 'training-build', 'swim-temperature', 'workout-draft', 'garmin-delivery']) {
        const asset = '/assets/images/garmin-chatgpt/' + file + '.webp';

        if (!documentRef.querySelector('article img[src="' + asset + '"]')?.alt || !fs.existsSync(path.join(outputDirectory, asset))) {
          throw new Error('Missing illustrated guide asset or alternative text: ' + asset);
        }
      }
    }

    if (route === TRAINING_PLANS_ROUTE) {
      assertTrainingPlansDocument(documentRef);
    }

    if (route === '/tools/compare') {
      assertToolsCompareDocument(documentRef);
    }

    if (route === '/integrations/coros') {
      assertPublicSnapshotMetadata(documentRef, route, COROS_INTEGRATION_PRERENDER_METADATA);
    }

    if (route === '/releases') assertReleasesDocument(documentRef);

    if (route === '/press') assertPublicSnapshotMetadata(documentRef, route, PRESS_PRERENDER_METADATA);

    if (route === '/pricing') assertPricingDocument(documentRef);

    if (route === '/features/activity-map') assertActivityMapDocument(documentRef);

    dom.window.close();
  }

  console.log(
    `Verified ${documentPaths.length} prerendered pages: title, description, H1, valid JSON-LD, and public footer.`,
  );
}

function assertPublicSnapshotMetadata(documentRef, route, metadata) {
  const title = route === '/' ? metadata.title : `${metadata.title} - Quantified Self`;

  for (const [label, actual, expected] of [
    ['title', documentRef.title, title],
    ['Open Graph title', documentRef.querySelector('meta[property="og:title"]')?.content, title],
    ['Twitter title', documentRef.querySelector('meta[name="twitter:title"]')?.content, title],
    ['Open Graph description', documentRef.querySelector('meta[property="og:description"]')?.content, metadata.description],
    ['Twitter description', documentRef.querySelector('meta[name="twitter:description"]')?.content, metadata.description],
    ['description', documentRef.querySelector('meta[name="description"]')?.getAttribute('content'), metadata.description],
    ['H1', documentRef.querySelector('h1')?.textContent?.trim(), metadata.h1],
    ['canonical', documentRef.querySelector('link[rel="canonical"]')?.getAttribute('href'), `https://quantified-self.io${route}`],
  ]) {
    if (actual !== expected) throw new Error(`Prerendered ${route} has unexpected ${label}.`);
  }

  if (documentRef.querySelector('meta[name="robots"]')?.getAttribute('content')?.includes('noindex')) {
    throw new Error(`Prerendered ${route} must be indexable.`);
  }
}

function assertActivityMapDocument(documentRef) {
  assertPublicSnapshotMetadata(documentRef, '/features/activity-map', ACTIVITY_MAP_PRERENDER_METADATA);
  const accessNote = documentRef.querySelector('.hero-access-note')?.textContent?.trim();

  if (accessNote !== ACTIVITY_MAP_PRERENDER_METADATA.accessNote) {
    throw new Error('Prerendered My Tracks must explain Starter access and Pro provider requirements.');
  }

  const jsonLd = JSON.parse(documentRef.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}');
  const application = jsonLd.mainEntity?.find(entity => entity['@type'] === 'SoftwareApplication');

  if (application?.offers?.price !== '0'
    || application?.offers?.description !== ACTIVITY_MAP_PRERENDER_METADATA.freeOfferDescription) {
    throw new Error('Prerendered My Tracks must qualify its free offer with activity limits and Pro provider requirements.');
  }
}

function readServedPublicSnapshot(name) {
  const relativePath = `assets/public-snapshots/public-${name}-snapshot.json`;
  const input = JSON.parse(fs.readFileSync(`tmp/public-${name}-snapshot.json`, 'utf8'));
  const output = JSON.parse(fs.readFileSync(path.join(outputDirectory, relativePath), 'utf8'));

  if (JSON.stringify(input) !== JSON.stringify(output)) {
    throw new Error(`The served public ${name} snapshot differs from its validated build input.`);
  }

  return output;
}

function assertReleasesDocument(documentRef) {
  assertPublicSnapshotMetadata(documentRef, '/releases', RELEASES_PRERENDER_METADATA);
  const snapshot = readServedPublicSnapshot('releases');

  if (snapshot.posts.some(post => post.published !== true)) {
    throw new Error('The public release notes asset contains an unpublished post.');
  }

  const panels = [...documentRef.querySelectorAll('app-whats-new-page .changelog-panel')];

  if (panels.length !== snapshot.posts.length) throw new Error('Prerendered release notes do not match the public snapshot.');
  snapshot.posts.forEach((post, index) => {
    const panel = panels[index];
    const expectedBody = new JSDOM(marked.parse(post.description, { async: false }));
    const actualBody = panel.querySelector('.description')?.innerHTML.trim();
    const title = panel.querySelector('.post-title')?.textContent?.trim();

    if (title !== post.title.trim() || actualBody !== expectedBody.window.document.body.innerHTML.trim()) {
      throw new Error(`Prerendered release note ${index + 1} is missing its published title or body.`);
    }

    expectedBody.window.close();

    if (panel.querySelector('.unpublished-tag')) throw new Error('Prerendered release notes contain an unpublished post.');
  });
  const state = JSON.parse(documentRef.querySelector('script[id$="-state"]')?.textContent ?? '{}');

  if (JSON.stringify(state['quantified-self.public-releases.v1']) !== JSON.stringify(snapshot.posts)) {
    throw new Error('Prerendered release notes are missing their public hydration state.');
  }
}

function assertPricingDocument(documentRef) {
  assertPublicSnapshotMetadata(documentRef, '/pricing', PRICING_PRERENDER_METADATA);
  const cards = [...documentRef.querySelectorAll('app-public-pricing [data-plan]')];

  if (cards.map(card => card.dataset.plan).join(',') !== 'pro,free'
    || !cards[0].querySelector('.price-amount')?.textContent?.trim()
    || !cards[0].querySelector('button[data-price-id]')) {
    throw new Error('Prerendered pricing must show Pro and free Starter.');
  }

  if (documentRef.querySelector('[data-catalog-unavailable]') || !documentRef.querySelector('[data-published-pricing]')) {
    throw new Error('Prerendered pricing must display the published catalog status.');
  }

  const snapshot = readServedPublicSnapshot('pricing');

  if (snapshot.products.some(product => product.prices.some(price => price.trial_period_days !== null || price.metadata?.trial_days !== '0'))) {
    throw new Error('The public pricing asset contains deployment-time trial terms.');
  }

  const state = JSON.parse(documentRef.querySelector('script[id$="-state"]')?.textContent ?? '{}');
  const products = state['quantified-self.public-pricing-catalog.v1'];
  const statePrices = products?.flatMap(product => product.prices ?? []) ?? [];

  if (products?.length !== 1 || products[0].role !== 'pro'
    || !['month', 'year'].every(interval => statePrices.some(price => (price.recurring?.interval ?? price.interval) === interval))) {
    throw new Error('Prerendered pricing hydration must contain monthly and yearly Pro offers only.');
  }

  const offerNames = [...documentRef.querySelectorAll('script[type="application/ld+json"]')]
    .map(script => JSON.parse(script.textContent).mainEntity)
    .find(entity => entity?.['@type'] === 'OfferCatalog')?.itemListElement.map(offer => offer.name) ?? [];

  if (!['Starter', 'Pro (month)', 'Pro (year)'].every(name => offerNames.includes(name))
    || offerNames.some(name => name !== 'Starter' && !name.startsWith('Pro ('))) {
    throw new Error('Prerendered pricing structured offers must match the Starter and Pro catalog.');
  }
}

function assertToolsCompareDocument(documentRef) {
  assertPublicSnapshotMetadata(documentRef, '/tools/compare', TOOLS_COMPARE_PRERENDER_METADATA);

  if (documentRef.querySelector('.guest-sign-in-panel, .signed-in-workspace')
    || !documentRef.querySelector('.auth-check-panel [role="status"]')) {
    throw new Error('Prerendered Compare must wait for the account before choosing a workspace or sign-in action.');
  }

  if (!documentRef.querySelector('a[href="/guides/compare-garmin-suunto-gps"]')
    || !documentRef.querySelector('button[aria-controls="comparison-sample"][aria-expanded="false"]')
    || documentRef.querySelector('app-reviewer-benchmark-preview')) {
    throw new Error('Expected a crawlable comparison guide and a collapsed guest sample on /tools/compare.');
  }

  const pageText = documentRef.body.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  for (const copy of TOOLS_COMPARE_PRERENDER_METADATA.visibleCopy) {
    if (!pageText.includes(copy)) {
      throw new Error(`Prerendered /tools/compare is missing guest copy: ${copy}`);
    }
  }
}

function assertTrainingPlansDocument(documentRef) {
  const expectedTitle = `${TRAINING_PLANS_PRERENDER_METADATA.title} - Quantified Self`;
  const expectedDescription = TRAINING_PLANS_PRERENDER_METADATA.description;
  const expectedCanonical = `https://quantified-self.io${TRAINING_PLANS_ROUTE}`;
  const expectedSocialImage = 'https://quantified-self.io/assets/images/training-plans-social.png';

  if (documentRef.title !== expectedTitle) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} has unexpected title: ${documentRef.title}`);
  }

  if (documentRef.querySelector('meta[name="description"]')?.getAttribute('content') !== expectedDescription) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} has unexpected description.`);
  }

  if (documentRef.querySelector('h1')?.textContent?.trim() !== TRAINING_PLANS_PRERENDER_METADATA.h1) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} has unexpected H1.`);
  }

  if (documentRef.querySelector('link[rel="canonical"]')?.getAttribute('href') !== expectedCanonical) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} has an unexpected canonical URL.`);
  }

  for (const [selector, expectedValue] of [
    ['meta[property="og:image"]', expectedSocialImage],
    ['meta[name="twitter:image"]', expectedSocialImage],
    ['meta[property="og:url"]', expectedCanonical],
  ]) {
    if (documentRef.querySelector(selector)?.getAttribute('content') !== expectedValue) {
      throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} has unexpected metadata for ${selector}.`);
    }
  }

  const catalog = documentRef.querySelector('section[aria-labelledby="free-training-plans"]');
  const headings = [...documentRef.querySelectorAll('app-public-training-catalog li h3[id]')];

  const list = [...documentRef.querySelectorAll('script[type="application/ld+json"]')]
    .map(script => JSON.parse(script.textContent))
    .flatMap(schema => schema.mainEntity ?? [])
    .find(entity => entity['@type'] === 'ItemList');

  if (!catalog?.querySelector('h2#free-training-plans') || catalog.closest('[data-nosnippet]') ||
      headings.length < 8 || list?.itemListElement?.length !== headings.length) {
    throw new Error('Missing visible public plan catalog or matching ItemList in prerendered HTML.');
  }

  for (const [index, heading] of headings.entries()) {
    const item = list.itemListElement[index];
    const id = heading.id.slice('plan-'.length);

    if (item.position !== index + 1 || item.name !== heading.textContent.trim() ||
        item.url !== expectedCanonical + '#' + heading.id ||
        !heading.closest('li').querySelector(`a[href="/training/plans/catalog?template=${id}"]`)) {
      throw new Error(`Prerendered catalog entry and structured data disagree for ${heading.id}.`);
    }
  }

  if (!catalog.querySelector('a[rel="license"][href="https://creativecommons.org/licenses/by/4.0/"]')) {
    throw new Error('Missing license link in the prerendered plan catalog.');
  }

  const pageText = documentRef.body.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  for (const expectedCopy of [
    'A standalone workout is first-class',
    'Eight free running and cycling plans',
    'Plan directly, through MCP, or with provider delivery',
    'Workout delivery to Garmin, Suunto, COROS, and Wahoo is available to connected Pro members',
    'COROS receives individual dated workouts in its training calendar.',
    'Can I add a workout without creating a plan?',
    'Can I use an MCP client with Training Plans?',
  ]) {
    if (!pageText.includes(expectedCopy)) {
      throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} is missing visible copy: ${expectedCopy}`);
    }
  }

  if (!documentRef.querySelector('footer.public-footer a[href="/features/training-plans"]')) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} is missing the public Training Plans footer link.`);
  }

  if (/xcsAolLDDTWTgtRN9eYF3lW2YKL2|users\//.test(documentRef.documentElement.outerHTML)) {
    throw new Error(`Prerendered ${TRAINING_PLANS_ROUTE} contains private account data.`);
  }
}

function assertTrainingPlansSocialImage() {
  if (!fs.existsSync(TRAINING_PLANS_SOCIAL_IMAGE_PATH)) {
    throw new Error(`Expected Training Plans social image at ${TRAINING_PLANS_SOCIAL_IMAGE_PATH}.`);
  }

  const image = fs.readFileSync(TRAINING_PLANS_SOCIAL_IMAGE_PATH);
  const pngSignature = '89504e470d0a1a0a';

  if (image.subarray(0, 8).toString('hex') !== pngSignature) {
    throw new Error('Training Plans social image is not a valid PNG.');
  }

  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);

  if (width !== 1200 || height !== 630) {
    throw new Error(`Training Plans social image must be 1200x630, received ${width}x${height}.`);
  }
}

function readPrerenderedRoutes() {
  if (!fs.existsSync(prerenderManifestPath)) {
    throw new Error(`Expected a prerender route manifest at ${prerenderManifestPath}. Run the production build first.`);
  }

  let manifest;

  try {
    manifest = JSON.parse(fs.readFileSync(prerenderManifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not parse the prerender route manifest at ${prerenderManifestPath}.`, { cause: error });
  }

  if (!manifest?.routes || typeof manifest.routes !== 'object' || Array.isArray(manifest.routes)) {
    throw new Error(`Expected ${prerenderManifestPath} to contain a routes object.`);
  }

  const routes = Object.keys(manifest.routes).map(normalizeRoute);

  if (routes.length === 0) {
    throw new Error(`Expected ${prerenderManifestPath} to contain at least one route.`);
  }

  if (new Set(routes).size !== routes.length) {
    throw new Error(`Expected ${prerenderManifestPath} to contain unique normalized routes.`);
  }

  return routes.sort();
}

function normalizeRoute(route) {
  const normalizedRoute = route.trim().replace(/\/+$/, '') || '/';

  if (!normalizedRoute.startsWith('/')) {
    throw new Error(`Expected prerender route "${route}" to start with "/".`);
  }

  return normalizedRoute;
}

function collectIndexDocuments(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        return collectIndexDocuments(entryPath);
      }

      return entry.name === 'index.html' ? [entryPath] : [];
    })
    .sort();
}

function routeForDocument(documentPath) {
  const relativeDirectory = path.relative(outputDirectory, path.dirname(documentPath));

  return relativeDirectory ? `/${relativeDirectory.split(path.sep).join('/')}` : '/';
}

function assertDocumentValue(route, label, value) {
  if (!value?.trim()) {
    throw new Error(`Prerendered route ${route} is missing its ${label}.`);
  }
}

function sourceBaseline(sourceRecords, pattern) {
  const matches = sourceRecords.filter(({ source }) => pattern.test(source));

  return {
    count: matches.length,
    bytes: matches.reduce((total, { content }) => total + Buffer.byteLength(content), 0),
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  return `${(bytes / 1024).toFixed(1)} KiB`;
}
