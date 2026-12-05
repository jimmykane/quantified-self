import { isAndroidBeta } from 'app/firebase/android-beta';
import { NgModule, inject } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import type { Data, ResolveData, Route, Routes } from '@angular/router';
import { NetworkAwarePreloadingStrategy } from './resolvers/network-aware-preloading.strategy';
import { authGuard } from './authentication/app.auth.guard';
import { assistantGuard } from './authentication/assistant.guard';
import { onboardingGuard } from './authentication/onboarding.guard';
import { adminGuard } from './authentication/admin.guard';
import { pricingRedirectGuard } from './authentication/pricing-redirect.guard';
import { releasesResolver } from './resolvers/releases.resolver';
import { toolsCompareAuthResolver } from './resolvers/tools-compare-auth.resolver';
import {
  LEGACY_WORKOUT_DATA_COMPARISON_PATHS,
  WORKOUT_DATA_COMPARISON_PATH,
} from './components/features/workout-data-comparison-page.paths';
import { SUPPORTED_ACTIVITIES_PATH } from './components/features/supported-activities-page.paths';
import {
  PUBLIC_FEATURE_PATHS,
  PUBLIC_GUIDE_PATHS,
} from './components/public-seo/public-seo-pages.paths';
import type { PublicSeoPageKey } from './components/public-seo/public-seo-pages.paths';
import { lazyPublicPricingJsonLdResolver, lazyRouteResolver } from './resolvers/lazy-route.resolver';
import { PublicLayoutComponent } from './components/public-layout/public-layout.component';
import { HOME_SEO_DESCRIPTION, HOME_SEO_JSON_LD } from './shared/home-seo';
import { PUBLIC_ENTRY_REDIRECTS } from './shared/public-entry-redirects';

const SEO_RESOLVED_KEYS = ['title', 'description', 'jsonLd'] as const;
const PUBLIC_SEO_RESOLVED_KEYS = [
  ...SEO_RESOLVED_KEYS,
  'publicSeoPage',
  'socialImage',
  'socialImageAlt',
] as const;

type IntegrationProviderKey = 'garmin' | 'suunto' | 'coros' | 'wahoo';

function lazyRouteData<T extends object>(
  loadData: () => Promise<T>,
  keys: readonly (keyof T)[],
): ResolveData {
  return Object.fromEntries(keys.map(key => [
    String(key),
    () => loadData().then(data => data[key]),
  ])) as ResolveData;
}

function integrationHubRouteData(): ResolveData {
  return lazyRouteData(
    () => import('./components/integrations/integration-pages.content')
      .then(module => module.INTEGRATIONS_HUB_ROUTE_DATA),
    SEO_RESOLVED_KEYS,
  );
}

function providerIntegrationRouteData(provider: IntegrationProviderKey): ResolveData {
  return lazyRouteData(
    () => import('./components/integrations/integration-pages.content')
      .then(module => module.PROVIDER_INTEGRATION_ROUTE_DATA[provider]),
    SEO_RESOLVED_KEYS,
  );
}

function workoutDataComparisonRouteData(): ResolveData {
  return lazyRouteData(
    () => import('./components/features/workout-data-comparison-page.content')
      .then(module => module.WORKOUT_DATA_COMPARISON_ROUTE_DATA),
    SEO_RESOLVED_KEYS,
  );
}

function supportedActivitiesRouteData(): ResolveData {
  return lazyRouteData(
    () => import('./components/features/supported-activities-page.content')
      .then(module => module.SUPPORTED_ACTIVITIES_ROUTE_DATA),
    SEO_RESOLVED_KEYS,
  );
}

function publicSeoRouteData(page: PublicSeoPageKey): ResolveData {
  return lazyRouteData(
    () => import('./components/public-seo/public-seo-pages.content')
      .then(module => module.PUBLIC_SEO_ROUTE_DATA[page]),
    PUBLIC_SEO_RESOLVED_KEYS,
  );
}

const TRAINING_PLANS_ROUTE_DATA: Data = {
  title: 'Plans',
  animation: 'Plans',
  disableRouteAnimation: true,
  description: 'Create standalone workouts and organize date-based running and cycling training plans.',
  robots: 'noindex, follow',
};

function trainingPlansRoute(
  path: string,
  mode: 'browse' | 'create' | 'edit' | 'library-browse' | 'library-create' | 'library-edit',
  scope: 'plans' | 'standalone' = 'plans',
  preload = false,
): Route {
  return {
    path,
    loadComponent: () => import('./components/plans/plans-workspace.component')
      .then(module => module.PlansWorkspaceComponent),
    data: { ...TRAINING_PLANS_ROUTE_DATA, trainingPlansMode: mode, trainingPlansScope: scope, preload },
    canMatch: [authGuard, onboardingGuard],
  };
}

const PUBLIC_LAYOUT_ROUTE_PATHS = new Set<string>([
  '',
  '**',
  'pricing',
  'help',
  'releases',
  'policies',
  'privacy',
  'terms',
  'tools',
  'tools/compare',
  'tools/compare/saved',
  'integrations',
  'integrations/garmin',
  'integrations/suunto',
  'integrations/coros',
  'integrations/wahoo',
  WORKOUT_DATA_COMPARISON_PATH,
  ...LEGACY_WORKOUT_DATA_COMPARISON_PATHS,
  SUPPORTED_ACTIVITIES_PATH,
  ...Object.values(PUBLIC_FEATURE_PATHS),
  ...Object.values(PUBLIC_GUIDE_PATHS),
  'share/event/:userID/:eventID',
  'share/comparison/:userID/:eventID',
]);

const topLevelRoutes: Routes = [
  ...PUBLIC_ENTRY_REDIRECTS.map(({ path, destination }): Route => ({
    path,
    pathMatch: 'full',
    redirectTo: ({ queryParams, fragment }) => {
      const url = inject(Router).parseUrl(destination);
      url.queryParams = queryParams;
      url.fragment ??= fragment;
      return url;
    },
  })),
  ...LEGACY_WORKOUT_DATA_COMPARISON_PATHS.map(path => ({
    path,
    redirectTo: WORKOUT_DATA_COMPARISON_PATH,
    pathMatch: 'full' as const,
  })),
  {
    path: 'login',
    loadChildren: () => import('./modules/login.module').then(module => module.LoginModule),
    data: {
      title: 'Login',
      animation: 'Login',
      description: 'Login to your Quantified Self account to access your dashboard and activity data.',
      robots: 'noindex, nofollow',
    },
  },
  {
    path: 'onboarding',
    loadComponent: () => import('./components/onboarding/onboarding.component').then(m => m.OnboardingComponent),
    canMatch: [authGuard],
    data: { title: 'Welcome' }
  },
  {
    path: 'admin',
    loadChildren: () => import('./modules/admin.module').then(m => m.AdminModule),
    canMatch: [authGuard, adminGuard],
    data: { title: 'Admin Dashboard', animation: 'Admin' }
  },
  {
    path: 'pricing',
    loadComponent: () => import('./components/public-pricing/public-pricing.component').then(m => m.PublicPricingComponent),
    // Public route
    canMatch: [pricingRedirectGuard],
    resolve: {
      jsonLd: lazyPublicPricingJsonLdResolver,
    },
    data: {
      title: 'Plans & Pricing',
      preload: true,
      description: 'Support the development of Quantified Self. Unlock unlimited activity history and seamless sync for Garmin, Suunto, COROS, and Wahoo while helping keep the project independent.',
    }
  },
  {
    path: 'subscriptions',
    loadComponent: () => import('./components/pricing/pricing.component').then(m => m.PricingComponent),
    canMatch: [authGuard],
    data: {
      title: 'Subscription',
      preload: true
    }
  },
  {
    path: 'payment/success',
    loadComponent: () => import('./components/payment-success/payment-success.component').then(m => m.PaymentSuccessComponent),
    canMatch: [authGuard],
    data: { title: 'Payment Success' }
  },
  {
    path: 'help',
    loadComponent: () => import('./components/help/help-page.component').then(m => m.HelpPageComponent),
    data: {
      title: 'Help & Support',
      preload: true,
      animation: 'Help',
      description: 'Get help with Training analysis, provider imports and sync, Wahoo activity and route delivery, MCP client setup, uploads, billing, privacy, and troubleshooting.',
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "name": "Quantified Self Help & Support",
        "description": "Get help with Training analysis, provider imports and sync, Wahoo activity and route delivery, MCP client setup, uploads, billing, privacy, and troubleshooting.",
        "url": "https://quantified-self.io/help",
        "inLanguage": "en",
        "isPartOf": {
          "@type": "WebSite",
          "name": "Quantified Self",
          "url": "https://quantified-self.io"
        },
        "about": [
          "Training analysis",
          "Assistant",
          "Account setup",
          "Manual uploads",
          "Membership and billing",
          "Garmin to Suunto activity sync",
          "COROS to Suunto activity sync",
          "Wahoo to Suunto activity sync",
          "Send Suunto routes to Garmin",
          "Send Suunto routes to Wahoo",
          "Send GPX/FIT routes to Wahoo",
          "Sync past activities",
          "Permission-scoped MCP client access and focused changes",
          "Garmin integration",
          "Suunto integration",
          "COROS integration",
          "Wahoo integration",
          "Privacy controls",
          "Troubleshooting"
        ]
      }
    }
  },
  {
    path: 'integrations',
    loadComponent: () => import('./components/integrations/integrations-hub-page.component').then(m => m.IntegrationsHubPageComponent),
    resolve: integrationHubRouteData(),
    data: {
      preload: true,
      animation: 'Integrations',
    },
  },
  {
    path: 'integrations/garmin',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('garmin'),
    data: {
      preload: true,
      animation: 'Integrations',
      integrationProvider: 'garmin',
    },
  },
  {
    path: 'integrations/suunto',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('suunto'),
    data: {
      preload: true,
      animation: 'Integrations',
      integrationProvider: 'suunto',
    },
  },
  {
    path: 'integrations/coros',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('coros'),
    data: {
      preload: true,
      animation: 'Integrations',
      integrationProvider: 'coros',
    },
  },
  {
    path: 'integrations/wahoo',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('wahoo'),
    data: {
      preload: true,
      animation: 'Integrations',
      integrationProvider: 'wahoo',
    },
  },
  {
    path: 'tools',
    loadComponent: () => import('./components/tools/tools-hub-page.component').then(m => m.ToolsHubPageComponent),
    data: {
      title: 'Workout Data Tools',
      preload: true,
      animation: 'Tools',
      description: 'Use Quantified Self tools to compare FIT, GPX, TCX, JSON, and SML files, create saved benchmark reports, and review device test results in one training dashboard.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Quantified Self Tools',
        description: 'Workout data tools for comparing FIT, GPX, TCX, JSON, and SML activity files and reviewing benchmark reports.',
        url: 'https://quantified-self.io/tools',
        inLanguage: 'en',
      },
    },
  },
  {
    path: 'tools/compare',
    loadComponent: () => import('./components/tools/tools-compare-page.component').then(m => m.ToolsComparePageComponent),
    resolve: {
      toolsCompareAuth: toolsCompareAuthResolver,
    },
    data: {
      title: 'Compare GPX Files Online | FIT & TCX',
      preload: true,
      animation: 'ToolsCompare',
      description: 'Compare two GPX tracks on one map and review distance and elevation. FIT and TCX work too. Sign in with a free account to compare your files.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: 'GPX & FIT File Comparison Tool',
        applicationCategory: 'HealthApplication',
        operatingSystem: 'Web',
        description: 'Compare two GPX tracks on one map and review distance and elevation. FIT and TCX work too. Sign in with a free account to compare your files.',
        url: 'https://quantified-self.io/tools/compare',
        inLanguage: 'en',
        featureList: [
          'Compare FIT, GPX, TCX, JSON, and SML workout files',
          'Create saved benchmark events from uploaded files',
          'Review GNSS, heart-rate, and altitude benchmark metrics',
          'Add comparison notes and stable device colors for reviewer workflows',
        ],
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
      },
    },
  },
  {
    path: 'tools/compare/saved',
    loadComponent: () => import('./components/tools/tools-compare-page.component').then(m => m.ToolsComparePageComponent),
    resolve: {
      toolsCompareAuth: toolsCompareAuthResolver,
    },
    data: {
      title: 'Saved File Comparisons',
      preload: true,
      animation: 'ToolsCompare',
      defaultTab: 'saved',
      description: 'Open saved benchmark comparisons created from FIT, GPX, TCX, JSON, and SML files.',
      robots: 'noindex, follow',
    },
  },
  {
    path: WORKOUT_DATA_COMPARISON_PATH,
    loadComponent: () => import('./components/features/workout-data-comparison-page.component').then(m => m.WorkoutDataComparisonPageComponent),
    resolve: workoutDataComparisonRouteData(),
    data: {
      preload: true,
      animation: 'Features',
    },
  },
  {
    path: SUPPORTED_ACTIVITIES_PATH,
    loadComponent: () => import('./components/features/supported-activities-page.component').then(m => m.SupportedActivitiesPageComponent),
    resolve: supportedActivitiesRouteData(),
    data: {
      preload: true,
      animation: 'Features',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.hub,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('featuresHub'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
    pathMatch: 'full'
  },
  {
    path: PUBLIC_FEATURE_PATHS.activityCalendar,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('activityCalendar'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingAnalysis,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingAnalysis'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingPlans,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingPlans'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingDashboard,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingDashboard'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.health,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('health'),
    data: { preload: true, animation: 'PublicSeo' },
  },
  {
    path: PUBLIC_FEATURE_PATHS.activityMap,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('activityMap'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.mcpServer,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('mcpServer'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.assistant,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('assistant'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.fitGpxTcxFileAnalyzer,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('fitGpxTcxFileAnalyzer'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.routeFiles,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('routeFiles'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.hub,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('guidesHub'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
    pathMatch: 'full'
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToSuunto'),
    data: { preload: true, animation: 'PublicSeo' },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToGarmin,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToGarmin'),
    data: { preload: true, animation: 'PublicSeo' },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToWahoo'),
    data: { preload: true, animation: 'PublicSeo' },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToCoros,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToCoros'),
    data: { preload: true, animation: 'PublicSeo' },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncGarminToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncGarminToSuunto'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncGarminToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncGarminToWahoo'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncCorosToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncCorosToSuunto'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncWahooToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncWahooToSuunto'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.wahooGarminTrainingData,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('wahooGarminTrainingData'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.garminChatgpt,
    loadComponent: () => import('./components/public-seo/garmin-chatgpt-guide.component').then(m => m.GarminChatgptGuideComponent),
    resolve: publicSeoRouteData('garminChatgpt'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importActivitiesToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importActivitiesToSuunto'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importActivitiesToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importActivitiesToWahoo'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncSuuntoRoutesToGarmin,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncSuuntoRoutesToGarmin'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.centralizeWorkoutData,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('centralizeWorkoutData'),
    data: {
      preload: true,
      animation: 'PublicSeo',
    },
  },
  {
    path: 'ai-insights',
    loadComponent: () => import('./components/assistant/assistant-page.component').then(m => m.AssistantPageComponent),
    canMatch: [authGuard, onboardingGuard, assistantGuard],
    data: {
      title: 'Assistant',
      preload: true,
      animation: 'Assistant',
      disableRouteAnimation: true,
      description: 'Chat with the built-in Assistant grounded in read-only Quantified Self tools for sleep, readiness, Training, measurements, and activities.',
    }
  },
  {
    path: 'releases',
    loadComponent: () => import('./components/whats-new/whats-new-page.component').then(m => m.WhatsNewPageComponent),
    resolve: { releases: releasesResolver },
    data: {
      title: 'Release Notes',
      preload: true,
      animation: 'Releases',
      description: 'Stay up to date with the latest features, improvements, and bug fixes in Quantified Self.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Release Notes',
        description: 'Stay up to date with the latest features, improvements, and bug fixes in Quantified Self.',
        url: 'https://quantified-self.io/releases',
      },
    }
  },
  {
    path: 'payment/cancel',
    loadComponent: () => import('./components/payment-cancel/payment-cancel.component').then(m => m.PaymentCancelComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { title: 'Payment Cancelled' }
  },
  {
    path: 'send-activities/:provider',
    loadComponent: () => import('./components/activity-send/activity-send-page.component').then(module => module.ActivitySendPageComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { title: 'Send activities', robots: 'noindex, follow' },
  },
  {
    path: 'send-activities',
    loadComponent: () => import('./components/activity-send/activity-send-page.component').then(module => module.ActivitySendPageComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { title: 'Send activities', robots: 'noindex, follow' },
  },
  {
    path: 'services',
    loadChildren: () => import('./modules/services.module').then(module => module.ServicesModule),
    data: { title: 'Services', animation: 'Services', preload: true },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'dashboard',
    loadChildren: () => import('./modules/dashboard.module').then(module => module.DashboardModule),
    data: { title: 'Dashboard', animation: 'Dashboard', preload: true },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'health/compare',
    pathMatch: 'full',
    loadComponent: () => import('./components/timeline-notes/timeline-note-comparisons-page.component')
      .then(module => module.TimelineNoteComparisonsPageComponent),
    data: { title: 'Note comparisons', animation: 'Health', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'health/compare/:noteId',
    loadComponent: () => import('./components/timeline-notes/timeline-note-comparison-page.component')
      .then(module => module.TimelineNoteComparisonPageComponent),
    data: { title: 'Note comparison', animation: 'Health', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'health',
    loadComponent: () => import('./components/health/health-workspace.component')
      .then(module => module.HealthWorkspaceComponent),
    data: {
      title: 'Health',
      animation: 'Health',
      preload: true,
      description: 'Cross-service Sleep, heart rate, HRV, and health metric history with source-separated comparisons.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'activities',
    loadComponent: () => import('./components/activities/activities-page.component').then(module => module.ActivitiesPageComponent),
    data: {
      title: 'Activities', animation: 'Activities', preload: true,
      description: 'Explore your activity history with search, tags, date range and sport filters.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard],
  },
  { path: 'tags', pathMatch: 'full', redirectTo: 'activities' },
  {
    path: 'calendar/day/:date',
    loadComponent: () => import('./components/calendar/calendar-page/calendar-page.component')
      .then(module => module.CalendarPageComponent),
    data: {
      title: 'Calendar day',
      animation: 'Calendar',
      calendarMode: 'day',
      description: 'Activities, health, Timeline notes, and planned workouts for a selected day.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'calendar',
    loadComponent: () => import('./components/calendar/calendar-page/calendar-page.component')
      .then(module => module.CalendarPageComponent),
    data: {
      title: 'Calendar',
      animation: 'Calendar',
      preload: true,
      description: 'Week, Month, and Year activity calendar with duration-scaled activity groups and period totals.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard]
  },
  { path: 'training/plans/catalog', loadComponent: () => import('./components/plans/plan-catalog.component').then(m => m.PlanCatalogComponent),
    data: { ...TRAINING_PLANS_ROUTE_DATA, title: 'Training plan library' }, canMatch: [authGuard, onboardingGuard] },
  trainingPlansRoute('training/plans/workout/:workoutId', 'edit'),
  trainingPlansRoute('training/plans/library/new', 'library-create'),
  trainingPlansRoute('training/plans/library/:itemId', 'library-edit'),
  trainingPlansRoute('training/plans/library', 'library-browse'),
  trainingPlansRoute('training/plans/standalone/new', 'create', 'standalone'),
  trainingPlansRoute('training/plans/plan/:planId/new', 'create'),
  trainingPlansRoute('training/plans/new', 'create'),
  trainingPlansRoute('training/plans/standalone', 'browse', 'standalone'),
  trainingPlansRoute('training/plans/plan/:planId', 'browse'),
  trainingPlansRoute('training/plans', 'browse', 'plans', true),
  {
    path: 'training',
    loadChildren: () => import('./modules/training.module').then(module => module.TrainingModule),
    data: {
      title: 'Training',
      animation: 'Training',
      disableRouteAnimation: true,
      preload: true,
      description: 'Training analysis for readiness, load trends, intensity, durability, sleep context, and historical build comparisons.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'mytracks',
    loadChildren: () => import('./modules/my-tracks.module').then(module => module.MyTracksModule),
    data: {
      title: 'My Tracks',
      description: 'Explore your recorded GPS activities, detected trips and destinations on your activity map.',
      robots: 'noindex, nofollow',
      animation: 'MyTracks', disableRouteAnimation: true, preload: true,
    },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'routes',
    loadComponent: () => import('./components/routes/routes-page.component').then(module => module.RoutesPageComponent),
    data: { title: 'Routes', animation: 'Routes', preload: true, robots: 'noindex, follow' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'settings',
    loadChildren: () => import('./modules/user.module').then(module => module.UserModule),
    data: { title: 'Settings', animation: 'User', preload: true },
    canMatch: [authGuard, onboardingGuard],
  },
  {
    path: 'mcp/authorize',
    loadComponent: () => import('./components/mcp-authorization/mcp-authorization.component')
      .then(module => module.McpAuthorizationComponent),
    data: {
      title: 'Authorize MCP connection',
      robots: 'noindex, nofollow',
    },
    canMatch: [authGuard],
  },
  {
    path: 'share/event/:userID/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: {
      title: 'Shared Event',
      animation: 'Event',
      publicShare: true,
      shareKind: 'event',
      robots: 'noindex, nofollow',
    },
  },
  {
    path: 'share/comparison/:userID/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: {
      title: 'Shared Comparison',
      animation: 'Event',
      publicShare: true,
      shareKind: 'comparison',
      openBenchmarkOnLoad: true,
      robots: 'noindex, nofollow',
    },
  },
  {
    path: 'user/:userID/event/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: { title: 'Event Details', animation: 'Event' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'user/:userID/route/:routeID',
    loadComponent: () => import('./components/routes/route-detail/route-detail.component').then(module => module.RouteDetailComponent),
    resolve: { route: lazyRouteResolver },
    data: { title: 'Route Details', animation: 'Route' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'privacy',
    loadChildren: () => import('./modules/policies.module').then(module => module.PoliciesModule),
    data: {
      title: 'Privacy Policy',
      animation: 'Policies',
      preload: true,
      policyPage: 'privacy',
      description: 'Read how Quantified Self handles personal data, connected services, processors, security, retention, and privacy rights.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Quantified Self Privacy Policy',
        url: 'https://quantified-self.io/privacy',
        inLanguage: 'en',
      },
    },
  },
  {
    path: 'terms',
    loadChildren: () => import('./modules/policies.module').then(module => module.PoliciesModule),
    data: {
      title: 'Terms of Service',
      animation: 'Policies',
      preload: true,
      policyPage: 'terms',
      description: 'Read the subscription, renewal, cancellation, refund, pricing, and plan terms for Quantified Self.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Quantified Self Terms of Service',
        url: 'https://quantified-self.io/terms',
        inLanguage: 'en',
      },
    },
  },
  {
    path: 'policies',
    loadChildren: () => import('./modules/policies.module').then(module => module.PoliciesModule),
    data: {
      title: 'Privacy Policy & Terms',
      animation: 'Policies',
      preload: true,
      policyPage: 'all',
      description: 'Read our Privacy Policy, Terms of Service, and Data Protection information.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Quantified Self Privacy Policy & Terms',
        url: 'https://quantified-self.io/policies',
        inLanguage: 'en',
      },
    },
  },
  {
    path: '',
    loadComponent: () => import('./components/home/home.component').then(component => component.HomeComponent),
    data: {
      title: 'Training Analysis & Workout Planning',
      animation: 'Home',
      description: HOME_SEO_DESCRIPTION,
      jsonLd: HOME_SEO_JSON_LD,
    },
    pathMatch: 'full'
  },
  {
    path: '**',
    loadComponent: () => import('./components/not-found/not-found.component').then(m => m.NotFoundComponent),
    data: {
      title: 'Page Not Found',
      description: 'The Quantified Self page you requested could not be found.',
      robots: 'noindex, follow',
    },
  },
];

/**
 * Public content owns the site footer through this route layout. Keeping
 * workspace and application flows outside the layout prevents marketing
 * chrome from being rendered before a private route has resolved.
 */
export const publicLayoutRoutes = topLevelRoutes.filter(route =>
  route.path !== undefined && PUBLIC_LAYOUT_ROUTE_PATHS.has(route.path)
);

const androidBetaPaths = new Set(['login', 'dashboard', 'activities', 'user/:userID/event/:eventID']);
export const routes: Routes = isAndroidBeta ? [
  ...topLevelRoutes.filter(route => route.path && androidBetaPaths.has(route.path)),
  { path: '**', redirectTo: 'dashboard' },
] : [
  ...topLevelRoutes.filter(route => !publicLayoutRoutes.includes(route)),
  {
    path: '',
    component: PublicLayoutComponent,
    data: { disableRouteAnimation: true },
    children: publicLayoutRoutes,
  },
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { scrollPositionRestoration: 'enabled', preloadingStrategy: NetworkAwarePreloadingStrategy })],
  exports: [RouterModule],
})

export class AppRoutingModule { }
