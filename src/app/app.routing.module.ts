import { NgModule, inject } from '@angular/core';
import { RouteReuseStrategy, Router, RouterModule } from '@angular/router';
import type { Data, ResolveData, Route, Routes } from '@angular/router';
import { NetworkAwarePreloadingStrategy } from './resolvers/network-aware-preloading.strategy';
import { ComparisonRouteReuseStrategy } from './resolvers/comparison-route-reuse.strategy';
import { BENCHMARK_ANALYSIS_PATH, BENCHMARK_REPORT_PATH } from './helpers/benchmark-report-route.helper';
import { authGuard } from './authentication/app.auth.guard';
import { androidWorkspaceRestoreGuard, androidWorkspaceRestoreTargetGuard } from './authentication/android-workspace-restore.guard';
import { loadDashboard } from './modules/load-dashboard';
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
import { lazyAnalyzeSetupResolver, lazyPublicPricingJsonLdResolver } from './resolvers/lazy-route.resolver';
import { PublicLayoutComponent } from './components/public-layout/public-layout.component';
import { HOME_SEO_DESCRIPTION, HOME_SEO_JSON_LD, HOME_SEO_TITLE } from './shared/home-seo';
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
  description: 'Create standalone workouts and organize date-based running and cycling training plans.',
  robots: 'noindex, follow',
};

function trainingPlansRoute(
  path: string,
  mode: 'browse' | 'create' | 'edit' | 'library-browse' | 'library-create' | 'library-edit',
  shellHeader: readonly string[],
  scope: 'plans' | 'standalone' = 'plans',
  preload = false,
): Route {
  return {
    path,
    loadComponent: () => import('./components/plans/plans-workspace.component')
      .then(module => module.PlansWorkspaceComponent),
    data: { ...TRAINING_PLANS_ROUTE_DATA, shellHeader, trainingPlansMode: mode, trainingPlansScope: scope, preload },
    canMatch: [authGuard, onboardingGuard],
  };
}

const PUBLIC_LAYOUT_ROUTE_PATHS = new Set<string>([
  '',
  '**',
  'pricing',
  'help',
  'releases',
  'press',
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
      shellHeader: ['Login'],
      title: 'Login',
      description: 'Login to your Quantified Self account to access your dashboard and activity data.',
      robots: 'noindex, nofollow',
    },
  },
  {
    path: 'onboarding',
    loadComponent: () => import('./components/onboarding/onboarding.component').then(m => m.OnboardingComponent),
    canMatch: [authGuard],
    data: { shellHeader: ['Welcome'], title: 'Welcome' }
  },
  {
    path: 'admin',
    loadChildren: () => import('./modules/admin.module').then(m => m.AdminModule),
    canMatch: [authGuard, adminGuard],
    data: { shellHeader: ['Admin'], title: 'Admin Dashboard' }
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
      shellHeader: ['Plans & pricing'],
      title: 'Plans & Pricing',
      preload: true,
      description: 'Support the development of Quantified Self. Unlock unlimited activity history and seamless sync for Garmin, Suunto, COROS, and Wahoo while helping keep the project independent.',
    }
  },
  {
    path: 'subscriptions',
    resolve: { analyzeSetup: lazyAnalyzeSetupResolver },
    loadComponent: () => import('./components/pricing/pricing.component').then(m => m.PricingComponent),
    canMatch: [authGuard],
    data: {
      shellHeader: ['Subscription'],
      title: 'Subscription',
      preload: true
    }
  },
  {
    path: 'payment/success',
    resolve: { analyzeSetup: lazyAnalyzeSetupResolver },
    loadComponent: () => import('./components/payment-success/payment-success.component').then(m => m.PaymentSuccessComponent),
    canMatch: [authGuard],
    data: { shellHeader: ['Payment success'], title: 'Payment Success' }
  },
  {
    path: 'help',
    loadComponent: () => import('./components/help/help-page.component').then(m => m.HelpPageComponent),
    data: {
      shellHeader: ['Help & support'],
      title: 'Help & Support',
      preload: true,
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
      shellHeader: ['Integrations'],
      preload: true,
    },
  },
  {
    path: 'integrations/garmin',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('garmin'),
    data: {
      shellHeader: ['Integrations', 'Garmin'],
      preload: true,
      integrationProvider: 'garmin',
    },
  },
  {
    path: 'integrations/suunto',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('suunto'),
    data: {
      shellHeader: ['Integrations', 'Suunto'],
      preload: true,
      integrationProvider: 'suunto',
    },
  },
  {
    path: 'integrations/coros',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('coros'),
    data: {
      shellHeader: ['Integrations', 'COROS'],
      preload: true,
      integrationProvider: 'coros',
    },
  },
  {
    path: 'integrations/wahoo',
    loadComponent: () => import('./components/integrations/provider-integration-page.component').then(m => m.ProviderIntegrationPageComponent),
    resolve: providerIntegrationRouteData('wahoo'),
    data: {
      shellHeader: ['Integrations', 'Wahoo'],
      preload: true,
      integrationProvider: 'wahoo',
    },
  },
  {
    path: 'press',
    loadComponent: () => import('./components/press/press-page.component').then(module => module.PressPageComponent),
    data: {
      shellHeader: ['Press'],
      title: 'Press & Recognition',
      description: 'Explore independent media coverage of Quantified Self, official provider listings, and real-world uses by athletes and device reviewers.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Quantified Self in the wild',
        description: 'Explore independent media coverage of Quantified Self, official provider listings, and real-world uses by athletes and device reviewers.',
        url: 'https://quantified-self.io/press',
        inLanguage: 'en',
      },
    },
    pathMatch: 'full',
  },
  {
    path: 'tools',
    loadComponent: () => import('./components/tools/tools-hub-page.component').then(m => m.ToolsHubPageComponent),
    data: {
      shellHeader: ['Tools'],
      title: 'Workout Data Tools',
      preload: true,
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
      shellHeader: ['Tools', 'Compare & benchmark'],
      title: 'Compare GPX Files Online | FIT & TCX',
      preload: true,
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
      shellHeader: ['Tools', 'Compare', 'Saved comparisons'],
      title: 'Saved File Comparisons',
      preload: true,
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
      shellHeader: ['Features', 'Workout data comparison'],
      preload: true,
    },
  },
  {
    path: SUPPORTED_ACTIVITIES_PATH,
    loadComponent: () => import('./components/features/supported-activities-page.component').then(m => m.SupportedActivitiesPageComponent),
    resolve: supportedActivitiesRouteData(),
    data: {
      shellHeader: ['Features', 'Supported activities'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.hub,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('featuresHub'),
    data: {
      shellHeader: ['Features'],
      preload: true,
    },
    pathMatch: 'full'
  },
  {
    path: PUBLIC_FEATURE_PATHS.activityCalendar,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('activityCalendar'),
    data: {
      shellHeader: ['Features', 'Activity calendar'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingAnalysis,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingAnalysis'),
    data: {
      shellHeader: ['Features', 'Training analysis'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingPlans,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingPlans'),
    data: {
      shellHeader: ['Features', 'Training plans'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.trainingDashboard,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('trainingDashboard'),
    data: {
      shellHeader: ['Features', 'Training dashboard'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.health,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('health'),
    data: { shellHeader: ['Features', 'Health'], preload: true },
  },
  {
    path: PUBLIC_FEATURE_PATHS.activityMap,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('activityMap'),
    data: {
      shellHeader: ['Features', 'Activity map'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.mcpServer,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('mcpServer'),
    data: {
      shellHeader: ['Features', 'MCP server'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.assistant,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('assistant'),
    data: {
      shellHeader: ['Features', 'Assistant'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.fitGpxTcxFileAnalyzer,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('fitGpxTcxFileAnalyzer'),
    data: {
      shellHeader: ['Features', 'File analyzer'],
      preload: true,
    },
  },
  {
    path: PUBLIC_FEATURE_PATHS.routeFiles,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('routeFiles'),
    data: {
      shellHeader: ['Features', 'Route files'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.hub,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('guidesHub'),
    data: {
      shellHeader: ['Guides'],
      preload: true,
    },
    pathMatch: 'full'
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToSuunto'),
    data: { shellHeader: ['Guides', 'Strava to Suunto'], preload: true },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToGarmin,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToGarmin'),
    data: { shellHeader: ['Guides', 'Strava to Garmin'], preload: true },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToWahoo'),
    data: { shellHeader: ['Guides', 'Strava to Wahoo'], preload: true },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importStravaToCoros,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importStravaToCoros'),
    data: { shellHeader: ['Guides', 'Strava to COROS'], preload: true },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncGarminToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncGarminToSuunto'),
    data: {
      shellHeader: ['Guides', 'Garmin to Suunto'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncGarminToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncGarminToWahoo'),
    data: {
      shellHeader: ['Guides', 'Garmin to Wahoo'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncCorosToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncCorosToSuunto'),
    data: {
      shellHeader: ['Guides', 'COROS to Suunto'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncWahooToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncWahooToSuunto'),
    data: {
      shellHeader: ['Guides', 'Wahoo to Suunto'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.wahooGarminTrainingData,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('wahooGarminTrainingData'),
    data: {
      shellHeader: ['Guides', 'Wahoo and Garmin training data'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.compareGarminSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('compareGarminSuunto'),
    data: { shellHeader: ['Guides', 'Compare Garmin and Suunto GPS'], preload: true },
  },
  {
    path: PUBLIC_GUIDE_PATHS.garminChatgpt,
    loadComponent: () => import('./components/public-seo/garmin-chatgpt-guide.component').then(m => m.GarminChatgptGuideComponent),
    resolve: publicSeoRouteData('garminChatgpt'),
    data: {
      shellHeader: ['Guides', 'Garmin data in ChatGPT'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importActivitiesToSuunto,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importActivitiesToSuunto'),
    data: {
      shellHeader: ['Guides', 'Import activities to Suunto'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.importActivitiesToWahoo,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('importActivitiesToWahoo'),
    data: {
      shellHeader: ['Guides', 'Import activities to Wahoo'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.syncSuuntoRoutesToGarmin,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('syncSuuntoRoutesToGarmin'),
    data: {
      shellHeader: ['Guides', 'Suunto routes to Garmin'],
      preload: true,
    },
  },
  {
    path: PUBLIC_GUIDE_PATHS.centralizeWorkoutData,
    loadComponent: () => import('./components/public-seo/public-seo-page.component').then(m => m.PublicSeoPageComponent),
    resolve: publicSeoRouteData('centralizeWorkoutData'),
    data: {
      shellHeader: ['Guides', 'Centralize workout data'],
      preload: true,
    },
  },
  {
    path: 'ai-insights',
    loadComponent: () => import('./components/assistant/assistant-page.component').then(m => m.AssistantPageComponent),
    canMatch: [authGuard, onboardingGuard, assistantGuard],
    data: {
      shellHeader: ['Assistant'],
      title: 'Assistant',
      preload: true,
      description: 'Chat with the built-in Assistant grounded in read-only Quantified Self tools for sleep, readiness, Training, measurements, and activities.',
    }
  },
  {
    path: 'releases',
    loadComponent: () => import('./components/whats-new/whats-new-page.component').then(m => m.WhatsNewPageComponent),
    resolve: { releases: releasesResolver },
    data: {
      shellHeader: ['Release notes'],
      title: 'Release Notes',
      preload: true,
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
    resolve: { analyzeSetup: lazyAnalyzeSetupResolver },
    loadComponent: () => import('./components/payment-cancel/payment-cancel.component').then(m => m.PaymentCancelComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { shellHeader: ['Payment cancelled'], title: 'Payment Cancelled' }
  },
  {
    path: 'send-activities/:provider',
    loadComponent: () => import('./components/activity-send/activity-send-page.component').then(module => module.ActivitySendPageComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { shellHeader: ['Send activities', 'Send to provider'], title: 'Send activities', robots: 'noindex, follow' },
  },
  {
    path: 'send-activities',
    loadComponent: () => import('./components/activity-send/activity-send-page.component').then(module => module.ActivitySendPageComponent),
    canMatch: [authGuard, onboardingGuard],
    data: { shellHeader: ['Send activities'], title: 'Send activities', robots: 'noindex, follow' },
  },
  {
    path: 'services',
    resolve: { analyzeSetup: lazyAnalyzeSetupResolver },
    loadChildren: () => import('./modules/services.module').then(module => module.ServicesModule),
    data: { shellHeader: ['Connectivity'], title: 'Services', preload: true },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'dashboard',
    loadChildren: loadDashboard,
    data: { shellHeader: ['Dashboard'], title: 'Dashboard', preload: true },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreGuard],
  },
  {
    path: 'health/compare',
    pathMatch: 'full',
    loadComponent: () => import('./components/timeline-notes/timeline-note-comparisons-page.component')
      .then(module => module.TimelineNoteComparisonsPageComponent),
    data: { shellHeader: ['Health', 'Timeline notes'], title: 'Note comparisons', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'health/compare/:noteId',
    loadComponent: () => import('./components/timeline-notes/timeline-note-comparison-page.component')
      .then(module => module.TimelineNoteComparisonPageComponent),
    data: { shellHeader: ['Health', 'Timeline notes', 'Note comparison'], title: 'Note comparison', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'health',
    loadComponent: () => import('./components/health/health-workspace.component')
      .then(module => module.HealthWorkspaceComponent),
    data: {
      shellHeader: ['Health'],
      title: 'Health',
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
      shellHeader: ['Activities'],
      title: 'Activities', preload: true,
      description: 'Explore your activity history with search, tags, date range and sport filters.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  { path: 'tags', pathMatch: 'full', redirectTo: 'activities' },
  {
    path: 'calendar/day/:date',
    loadComponent: () => import('./components/calendar/calendar-page/calendar-page.component')
      .then(module => module.CalendarPageComponent),
    data: {
      shellHeader: ['Calendar', 'Calendar day'],
      title: 'Calendar day',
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
      shellHeader: ['Calendar'],
      title: 'Calendar',
      preload: true,
      description: 'Week, Month, and Year activity calendar with duration-scaled activity groups and period totals.',
      robots: 'noindex, follow',
    },
    canMatch: [authGuard, onboardingGuard]
  },
  { path: 'training/plans/catalog', loadComponent: () => import('./components/plans/plan-catalog.component').then(m => m.PlanCatalogComponent),
    data: { shellHeader: ['Training', 'Plans', 'Training plan library'], ...TRAINING_PLANS_ROUTE_DATA, title: 'Training plan library' }, canMatch: [authGuard, onboardingGuard] },
  trainingPlansRoute('training/plans/workout/:workoutId', 'edit', ['Training', 'Plans', 'Edit workout']),
  trainingPlansRoute('training/plans/library/new', 'library-create', ['Plans', 'Workout library', 'Save a workout']),
  trainingPlansRoute('training/plans/library/:itemId', 'library-edit', ['Plans', 'Workout library', 'Edit saved workout']),
  trainingPlansRoute('training/plans/library', 'library-browse', ['Training', 'Plans', 'Workout library']),
  trainingPlansRoute('training/plans/standalone/new', 'create', ['Plans', 'Standalone workouts', 'Add workout'], 'standalone'),
  trainingPlansRoute('training/plans/plan/:planId/new', 'create', ['Training', 'Plans', 'Add workout']),
  trainingPlansRoute('training/plans/new', 'create', ['Training', 'Plans', 'New plan']),
  trainingPlansRoute('training/plans/standalone', 'browse', ['Training', 'Plans', 'Standalone workouts'], 'standalone'),
  trainingPlansRoute('training/plans/plan/:planId', 'browse', ['Training', 'Plans', 'Plan details']),
  trainingPlansRoute('training/plans', 'browse', ['Training', 'Plans'], 'plans', true),
  {
    path: 'training',
    loadChildren: () => import('./modules/training.module').then(module => module.TrainingModule),
    data: {
      shellHeader: ['Training'],
      title: 'Training',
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
      shellHeader: ['My Tracks'],
      title: 'My Tracks',
      description: 'Explore your recorded GPS activities, detected trips and destinations on your activity map.',
      robots: 'noindex, nofollow',
      preload: true,
    },
    canMatch: [authGuard, onboardingGuard]
  },
  {
    path: 'routes',
    loadComponent: () => import('./components/routes/routes-page.component').then(module => module.RoutesPageComponent),
    data: { shellHeader: ['Routes'], title: 'Routes', preload: true, robots: 'noindex, follow' },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  {
    path: 'settings',
    loadChildren: () => import('./modules/user.module').then(module => module.UserModule),
    data: {
      shellHeader: ['Settings'],
      shellHeaderSections: {
        account: 'Profile', profile: 'Profile', units: 'Customize units', dashboard: 'Charts & summaries',
        training: 'Training load', 'workout-power': 'Workout power', charts: 'Charts & summaries', map: 'Maps',
        notifications: 'Notifications', privacy: 'Account & privacy', 'data-management': 'Data management',
        'delete-account': 'Data management',
      },
      title: 'Settings', preload: true,
    },
    canMatch: [authGuard, onboardingGuard],
  },
  {
    path: 'mcp/authorize',
    loadComponent: () => import('./components/mcp-authorization/mcp-authorization.component')
      .then(module => module.McpAuthorizationComponent),
    data: {
      shellHeader: ['Authorize MCP connection'],
      title: 'Authorize MCP connection',
      robots: 'noindex, nofollow',
    },
    canMatch: [authGuard],
  },
  {
    path: 'share/event/:userID/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: {
      shellHeader: ['Shared activity'],
      title: 'Shared Event',
      publicShare: true,
      shareKind: 'event',
      robots: 'noindex, nofollow',
    },
  },
  {
    path: 'share/comparison/:userID/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: {
      shellHeader: ['Shared comparison'],
      title: 'Shared Comparison',
      publicShare: true,
      shareKind: 'comparison',
      openBenchmarkOnLoad: true,
      robots: 'noindex, nofollow',
    },
  },
  {
    path: BENCHMARK_ANALYSIS_PATH,
    loadComponent: () => import('./components/benchmark/benchmark-workspace.component').then(module => module.BenchmarkWorkspaceComponent),
    data: { shellHeader: ['Activities', 'Activity details', 'AI analysis'], title: 'AI benchmark analysis', benchmarkView: 'analysis', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  {
    path: BENCHMARK_REPORT_PATH,
    loadComponent: () => import('./components/benchmark/benchmark-workspace.component').then(module => module.BenchmarkWorkspaceComponent),
    data: { shellHeader: ['Activities', 'Activity details', 'Benchmark'], title: 'Benchmark report', benchmarkView: 'report', robots: 'noindex, nofollow' },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  {
    path: 'user/:userID/event/:eventID',
    loadChildren: () => import('./modules/event.module').then(module => module.EventModule),
    data: { shellHeader: ['Activities', 'Activity details'], title: 'Event Details', progressiveDetails: true },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  {
    path: 'user/:userID/route/:routeID',
    loadComponent: () => import('./components/routes/route-detail/route-detail.component').then(module => module.RouteDetailComponent),
    data: { shellHeader: ['Routes', 'Route details'], title: 'Route Details' },
    canMatch: [authGuard, onboardingGuard],
    canActivate: [androidWorkspaceRestoreTargetGuard],
  },
  {
    path: 'privacy',
    loadChildren: () => import('./modules/policies.module').then(module => module.PoliciesModule),
    data: {
      shellHeader: ['Policies', 'Privacy policy'],
      title: 'Privacy Policy',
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
      shellHeader: ['Policies', 'Terms of service'],
      title: 'Terms of Service',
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
      shellHeader: ['Policies'],
      title: 'Privacy Policy & Terms',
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
      shellHeader: ['Home'],
      title: HOME_SEO_TITLE,
      description: HOME_SEO_DESCRIPTION,
      jsonLd: HOME_SEO_JSON_LD,
    },
    pathMatch: 'full'
  },
  {
    path: '**',
    loadComponent: () => import('./components/not-found/not-found.component').then(m => m.NotFoundComponent),
    data: {
      shellHeader: ['Page not found'],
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

export const routes: Routes = [
  ...topLevelRoutes.filter(route => !publicLayoutRoutes.includes(route)),
  {
    path: '',
    component: PublicLayoutComponent,
    children: publicLayoutRoutes,
  },
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { scrollPositionRestoration: 'enabled', preloadingStrategy: NetworkAwarePreloadingStrategy })],
  exports: [RouterModule],
  providers: [{ provide: RouteReuseStrategy, useClass: ComparisonRouteReuseStrategy }],
})

export class AppRoutingModule { }
