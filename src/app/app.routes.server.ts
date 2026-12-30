import { RenderMode, ServerRoute } from '@angular/ssr';
import { BENCHMARK_ANALYSIS_PATH, BENCHMARK_REPORT_PATH } from './helpers/benchmark-report-route.helper';
import {
  LEGACY_WORKOUT_DATA_COMPARISON_PATHS,
  WORKOUT_DATA_COMPARISON_PATH,
} from './components/features/workout-data-comparison-page.paths';
import { SUPPORTED_ACTIVITIES_PATH } from './components/features/supported-activities-page.paths';
import { PUBLIC_FEATURE_PATHS, PUBLIC_GUIDE_PATHS } from './components/public-seo/public-seo-pages.paths';
import { PUBLIC_ENTRY_REDIRECTS } from './shared/public-entry-redirects';

export const PRERENDERED_INTEGRATION_ROUTES = [
  'integrations',
  'integrations/garmin',
  'integrations/suunto',
  'integrations/coros',
  'integrations/wahoo',
] as const;

export const PRERENDERED_FEATURE_ROUTES = [
  PUBLIC_FEATURE_PATHS.hub,
  WORKOUT_DATA_COMPARISON_PATH,
  SUPPORTED_ACTIVITIES_PATH,
  PUBLIC_FEATURE_PATHS.activityCalendar,
  PUBLIC_FEATURE_PATHS.trainingAnalysis,
  PUBLIC_FEATURE_PATHS.trainingPlans,
  PUBLIC_FEATURE_PATHS.trainingDashboard,
  PUBLIC_FEATURE_PATHS.activityMap,
  PUBLIC_FEATURE_PATHS.health,
  PUBLIC_FEATURE_PATHS.mcpServer,
  PUBLIC_FEATURE_PATHS.assistant,
  PUBLIC_FEATURE_PATHS.fitGpxTcxFileAnalyzer,
  PUBLIC_FEATURE_PATHS.routeFiles,
] as const;

export const PUBLIC_REDIRECT_ROUTES = [
  ...LEGACY_WORKOUT_DATA_COMPARISON_PATHS,
  ...PUBLIC_ENTRY_REDIRECTS.map(redirect => redirect.path),
] as const;

export const PRERENDERED_GUIDE_ROUTES = [
  PUBLIC_GUIDE_PATHS.hub,
  PUBLIC_GUIDE_PATHS.importStravaToSuunto,
  PUBLIC_GUIDE_PATHS.importStravaToGarmin,
  PUBLIC_GUIDE_PATHS.importStravaToWahoo,
  PUBLIC_GUIDE_PATHS.importStravaToCoros,
  PUBLIC_GUIDE_PATHS.syncGarminToSuunto,
  PUBLIC_GUIDE_PATHS.syncGarminToWahoo,
  PUBLIC_GUIDE_PATHS.syncCorosToSuunto,
  PUBLIC_GUIDE_PATHS.syncWahooToSuunto,
  PUBLIC_GUIDE_PATHS.wahooGarminTrainingData,
  PUBLIC_GUIDE_PATHS.compareGarminSuunto,
  PUBLIC_GUIDE_PATHS.garminChatgpt,
  PUBLIC_GUIDE_PATHS.importActivitiesToSuunto,
  PUBLIC_GUIDE_PATHS.importActivitiesToWahoo,
  PUBLIC_GUIDE_PATHS.syncSuuntoRoutesToGarmin,
  PUBLIC_GUIDE_PATHS.centralizeWorkoutData,
] as const;

export const PRERENDERED_STATIC_PUBLIC_ROUTES = [
  'pricing',
  'help',
  'releases',
  'press',
  'policies',
  'privacy',
  'terms',
] as const;

export const PRERENDERED_TOOLS_ROUTES = [
  'tools',
  'tools/compare',
] as const;

export const PRERENDERED_PUBLIC_ROUTES = [
  '',
  ...PRERENDERED_STATIC_PUBLIC_ROUTES,
  ...PRERENDERED_TOOLS_ROUTES,
  ...PRERENDERED_INTEGRATION_ROUTES,
  ...PRERENDERED_FEATURE_ROUTES,
  ...PRERENDERED_GUIDE_ROUTES,
] as const;

export const CLIENT_RENDERED_APP_ROUTES = [
  'mcp/authorize',
  'login',
  'onboarding',
  'admin',
  'admin/marketing',
  'admin/billing',
  'admin/inactive-accounts',
  'admin/maintenance',
  'admin/users',
  'admin/changelog',
  'admin/queues/workout',
  'admin/queues/activity-sync',
  'admin/queues/training-delivery',
  'admin/queues/route-delivery-sync',
  'admin/queues/route-sync',
  'admin/queues/sleep-sync',
  'admin/queues/reparse',
  'admin/queues/route-reparse',
  'admin/queues/derived-metrics',
  'subscriptions',
  'payment/success',
  'payment/cancel',
  'tools/compare/saved',
  'services',
  'send-activities',
  'send-activities/:provider',
  'dashboard',
  'health',
  'health/compare',
  'health/compare/:noteId',
  'tags',
  'activities',
  'calendar',
  'calendar/day/:date',
  'training/plans/catalog',
  'training/plans/workout/:workoutId',
  'training/plans/library/new',
  'training/plans/library/:itemId',
  'training/plans/library',
  'training/plans/standalone/new',
  'training/plans/plan/:planId/new',
  'training/plans/new',
  'training/plans/standalone',
  'training/plans/plan/:planId',
  'training/plans',
  'training',
  'mytracks',
  'routes',
  'settings',
  'share/event/:userID/:eventID',
  'share/comparison/:userID/:eventID',
  'user/:userID/event/:eventID',
  BENCHMARK_REPORT_PATH,
  BENCHMARK_ANALYSIS_PATH,
  'user/:userID/route/:routeID',
  'ai-insights',
] as const;

export const serverRoutes: ServerRoute[] = [
  ...PRERENDERED_PUBLIC_ROUTES.map(path => ({
    path,
    renderMode: RenderMode.Prerender,
  } as const)),
  ...PUBLIC_REDIRECT_ROUTES.map(path => ({
    path,
    renderMode: RenderMode.Client,
  } as const)),
  ...CLIENT_RENDERED_APP_ROUTES.map(path => ({
    path,
    renderMode: RenderMode.Client,
  } as const)),
  {
    path: '**',
    renderMode: RenderMode.Client,
    status: 404,
  },
];
