import { describe, expect, it } from 'vitest';
import { HEALTH_FEATURE_CONTENT } from './health-feature.content';
import { TRAINING_PLANS_HOME_CONTENT } from './training-plans-home.content';
import { TRAINING_PLANS_PAGE_SECTIONS, TRAINING_PLANS_SEO_CONTENT } from './training-plans-page.content';
import {
  PUBLIC_FEATURE_PATHS,
  PUBLIC_GUIDE_PATHS,
  PUBLIC_SEO_PAGES,
  PUBLIC_SEO_ROUTE_DATA,
} from './public-seo-pages.content';

describe('public-seo-pages.content', () => {
  it.each(['syncGarminToWahoo', 'importActivitiesToWahoo'] as const)(
    'teaches destination-side saved activity sending in %s', key => {
      const page = PUBLIC_SEO_PAGES[key];
      const copy = JSON.stringify(page);
      for (const phrase of ['Connections', 'Wahoo', 'Send past activities', 'Saved activities',
        'Activity sources', 'Preview saved activities', 'Preview sends nothing', 'Send',
        'Pro', 'write access', 'original FIT', 'skipped', 'queueing, not delivery', 'Recent sends']) {
        expect(copy).toContain(phrase);
      }
      expect(copy).not.toContain('Sync past activities');
      expect(copy).not.toContain('Send activity files');
      expect(copy).not.toContain('then run Preview.');
      const historyFaq = page.faqItems.find(item => /older Garmin workouts|past activities to Wahoo/.test(item.question))!.answer;
      expect(historyFaq).toContain('Saved activities');
      expect(historyFaq).toContain('Preview saved activities');
      expect(historyFaq).toContain('automatic sync');
      const steps = page.howToSteps.join(' ');
      expect(steps).toContain('Saved activities');
      expect(steps).toContain('Activity sources');
      expect(steps).toContain('Preview saved activities');
      expect(steps).toContain('review');
    },
  );

  it('keeps Training FAQ target limits and swim delivery consistent with supported recipes', () => {
    const page = PUBLIC_SEO_PAGES.trainingPlans;
    const faq = page.faqItems.find(item => item.question === 'Which sports and workout steps can I create?')!.answer;
    expect(faq).toContain('up to two different absolute or relative');
    expect(faq).toContain('cadence target kinds per step');
    expect(faq).toContain('explicit saved reference snapshot');
    expect(faq).toContain('provider-specific delivery limits still apply');
    expect(faq).not.toContain('one absolute');
    const delivery = page.sections.flatMap(section => section.items)
      .find(item => item.title === 'Opt in to provider delivery')!.copy;
    expect(delivery).toContain('connected Pro members');
    expect(delivery).toContain('Garmin Generic after mapping review, not a native swim profile');
    expect(delivery).toContain('Wahoo supports timed, untargeted pool and open-water');
    expect(delivery).toContain('does not send the selected pool length');
    expect(delivery).toContain('Cloud acceptance does not prove app or watch receipt');
    expect(delivery).toContain('COROS receives individual dated workouts in its training calendar');
    expect(delivery).not.toContain('Wahoo swim delivery are unavailable');
  });

  it('distinguishes separately approved manual Health changes from immutable imported readings', () => {
    const page = PUBLIC_SEO_PAGES.mcpServer;
    const focusedWrites = page.sections.flatMap(section => section.items)
      .find(item => item.copy.includes('Separate permissions can replace shared event tags'))!.copy;
    const faq = page.faqItems.find(item => item.question === 'Can an MCP client rearrange my dashboard or change my data?')!.answer;
    for (const copy of [focusedWrites, faq]) {
      expect(copy).toContain('independent Manage manual Health measurements permission');
      expect(copy).toContain('permanently delet');
      expect(copy).toContain('approval controls');
      expect(copy).toContain('imported Health readings');
      expect(copy).toContain('recorded activity data');
      expect(copy).toContain('dashboard settings');
      expect(copy).not.toContain('routes, Health, measurements');
    }
    expect(faq).toContain('released tools, a refreshed tool catalog, and reauthorization');
  });

  it('links both Training Help actions to the Training Analysis help topic', () => {
    const page = PUBLIC_SEO_PAGES.trainingAnalysis;
    const actions = [...page.actions, ...page.closingActions]
      .filter(action => action.label === 'Training Help');
    expect(actions).toHaveLength(2);
    for (const action of actions) {
      expect(action).toMatchObject({ routerLink: '/help', fragment: 'training-analysis' });
    }
  });

  it.each([
    ['importStravaToSuunto', 'suunto', 'Suunto', 'Suunto app'],
    ['importStravaToWahoo', 'wahoo', 'Wahoo', 'Wahoo API'],
    ['importStravaToCoros', 'coros', 'COROS', 'COROS API'],
  ] as const)('explains the supported Strava export paths to %s', (key, provider, destination, serviceName) => {
    const page = PUBLIC_SEO_PAGES[key];
    const copy = JSON.stringify(page);
    expect(page.h1).toBe(`How to transfer Strava activities to ${destination}`);
    expect(page.actions[0].queryParams).toEqual({ serviceName });
    expect(page.closingActions[0].queryParams).toEqual({ serviceName });
    expect(copy).toContain(`Under ${destination}, choose Send activities`);
    expect(copy).toContain('Preview sends nothing');
    expect(copy).toContain('200 MiB');
    expect(copy).toContain('Check status');
    expect(copy).toContain('Confirmed sends continue');
    expect(page.accessNote).toContain('require Pro');
    expect(page.freeOfferDescription).toContain('sending activities require Pro');
    expect(copy).toContain('Quantified Self has no Strava connection');
    expect(copy).toContain('Local files → Choose FIT files');
    expect(copy).toContain('Saved activities');
    expect(copy).toContain('Uploaded to QS');
    expect(copy).toContain('not added to your QS activity archive');
    expect(copy).toContain('QS does not convert GPX or TCX uploads to FIT for delivery');
    expect(copy).toContain('Queued and Waiting for provider do not mean Delivered');
    expect(page.closingActions.some(action => action.routerLink === `/integrations/${provider}`)).toBe(true);
    expect(page.actions.concat(page.closingActions).some(action => action.routerLink.startsWith('/send-activities'))).toBe(false);
    expect(page.howToSteps).toHaveLength(5);
  });

  it('explains which originals and sources qualify before a transfer', () => {
    const coros = PUBLIC_SEO_PAGES.importStravaToCoros;
    expect(coros.intro).toContain('FIT or FIT.gz');
    expect(coros.intro).toContain('GPX and TCX files cannot be sent');
    const wahoo = PUBLIC_SEO_PAGES.syncGarminToWahoo;
    expect(wahoo.howToSteps[1]).toContain('To Wahoo');
    expect(wahoo.faqItems.some(({ answer }) => answer.includes('Garmin API') && answer.includes('Uploaded to QS'))).toBe(true);
  });

  it('uses Garmin’s native import without promising a QS activity destination', () => {
    const page = PUBLIC_SEO_PAGES.importStravaToGarmin;
    const copy = JSON.stringify(page);
    expect(page.accessNote).toContain('does not send completed activities to Garmin');
    expect(page.accessNote).toContain('do not need QS Pro');
    expect(copy).toContain('decompress it to ride.fit');
    expect(page.howToSteps?.[0]).toContain('Export Original');
    expect(copy).toContain('upload icon → Import Data');
    expect(copy).toContain('GPX recordings need timestamps');
    expect(copy).toContain('QS route/course sending is separate');
    expect(page.actions.concat(page.closingActions).some(action => action.routerLink.startsWith('/send-activities'))).toBe(false);
    expect(page.sources?.some(source => source.url.includes('Ht3ZP52Kju075uKvqTqu99'))).toBe(true);
  });

  it.each(['importStravaToSuunto', 'importStravaToGarmin', 'importStravaToWahoo', 'importStravaToCoros'] as const)(
    'makes %s discoverable with official export instructions and matching visible/schema steps', key => {
      const page = PUBLIC_SEO_PAGES[key];
      expect(PUBLIC_SEO_PAGES.guidesHub.actions.some(action => action.routerLink === `/${page.path}`)).toBe(true);
      expect(page.sources?.[0].url).toBe('https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data');
      const entities = PUBLIC_SEO_ROUTE_DATA[key].jsonLd['mainEntity'] as Record<string, unknown>[];
      const howTo = entities.find(entity => entity['@type'] === 'HowTo');
      expect((howTo?.['step'] as Record<string, unknown>[]).map(step => step['text'])).toEqual(page.howToSteps);
      if (key !== 'importStravaToGarmin') {
        expect(page.howToSteps?.[0]).toContain('Download your account');
        expect(page.howToSteps?.[1]).toContain('unzip');
      }
    },
  );

  it.each(['syncGarminToSuunto', 'syncCorosToSuunto', 'syncWahooToSuunto', 'importActivitiesToSuunto'] as const)(
    'explains the current Suunto destination workflow in %s', key => {
      const page = PUBLIC_SEO_PAGES[key];
      const copy = JSON.stringify(page);
      expect(page.description.length).toBeLessThanOrEqual(160);
      expect(page.freeOfferDescription).toContain('Pro');

      for (const label of ['Set up automatic sending', 'To Suunto', 'Send past activities', 'Saved activities',
        'Preview saved activities', 'Recent sends']) {
        expect(copy).toContain(label);
      }

      expect(copy).not.toMatch(/Sync past activities|Uploads in Suunto Services/);
    },
  );

  it('keeps Wahoo-to-Suunto access, setup and search offers consistent', () => {
    const page = PUBLIC_SEO_PAGES.syncWahooToSuunto;
    expect(page.actions[0]).toMatchObject({ label: 'Get Started', routerLink: '/services', variant: 'flat' });
    expect(page.closingActions[0]).toMatchObject({ label: 'Get Started', routerLink: '/services', variant: 'flat' });
    expect(page.accessNote).toContain('activity sync require Pro');
    const entities = PUBLIC_SEO_ROUTE_DATA.syncWahooToSuunto.jsonLd['mainEntity'] as Record<string, unknown>[];
    const application = entities.find(entity => entity['@type'] === 'SoftwareApplication');
    expect(application?.['offers']).toMatchObject({ description: page.freeOfferDescription });
    expect(page.freeOfferDescription).toContain('activity sync require Pro');
    const history = page.sections.find(section => section.eyebrow === 'Past activities')!;
    expect(history.items[1].copy).toContain('Under Suunto in Connections');
    expect(history.items[1].copy).toContain('Wahoo API in Activity sources');
    expect(history.items[1].copy).toContain('Preview sends nothing');
    expect(history.items[2].copy).toContain('do not mean Delivered');
  });
  it('keeps Garmin-to-Wahoo pricing and setup actions explicit in page and search metadata', () => {
    const page = PUBLIC_SEO_PAGES.syncGarminToWahoo;
    expect(page.actions[0]).toMatchObject({ routerLink: '/pricing', variant: 'flat' });
    expect(page.actions.find(action => action.label === 'Start Setup')?.routerLink).toBe('/services');
    expect(page.closingActions[0].routerLink).toBe('/pricing');
    expect(page.accessNote).toContain('require Pro');
    expect(page.howToSteps).toHaveLength(4);
    const entities = PUBLIC_SEO_ROUTE_DATA.syncGarminToWahoo.jsonLd['mainEntity'] as Record<string, unknown>[];
    const application = entities.find(entity => entity['@type'] === 'SoftwareApplication');
    expect(application?.['offers']).toMatchObject({ description: page.freeOfferDescription });
    expect(page.freeOfferDescription).toContain('activity sync require Pro');
    expect(PUBLIC_SEO_PAGES.guidesHub.actions.some(action => action.routerLink === `/${page.path}`)).toBe(true);
  });
  it('shares Health copy and preview selection with home and explains signed-in availability', () => {
    const page = PUBLIC_SEO_PAGES.health;
    expect(page.h1).toBe(HEALTH_FEATURE_CONTENT.title);
    expect(page.intro).toBe(HEALTH_FEATURE_CONTENT.intro);
    expect(page.description).toBe(HEALTH_FEATURE_CONTENT.seo.description);
    const schema = PUBLIC_SEO_ROUTE_DATA.health.jsonLd;
    expect(schema['description']).toBe(page.description);
    const entities = schema['mainEntity'] as Record<string, unknown>[];
    expect(entities.find(entity => entity['@type'] === 'SoftwareApplication')?.['featureList'])
      .toEqual(expect.arrayContaining([...HEALTH_FEATURE_CONTENT.seo.featureList]));
    expect(page.sections.slice(0, HEALTH_FEATURE_CONTENT.rows.length)).toEqual(HEALTH_FEATURE_CONTENT.rows.map(row => ({
      eyebrow: 'Health history', title: row.title, copy: row.copy, preview: row.preview, items: [],
    })));
    expect(page.faqItems[0].answer).toContain('Health (Beta) is available to all signed-in users');
    expect(page.faqItems[0].answer).toContain('Provider connection and history-import plan requirements still apply');
    expect(page.faqItems[1].answer).toContain('not currently for Health imports');
    expect(PUBLIC_SEO_PAGES.featuresHub.actions.some(action => action.routerLink === '/features/health')).toBe(true);
  });
  it('makes manual measurement logging explicit in the shared Health preview copy', () => {
    const row = HEALTH_FEATURE_CONTENT.rows.find(row => row.preview === 'health-weight')!;
    expect(row.title).toBe('Log Your Measurements');
    for (const measurement of ['blood pressure', 'weight', 'body composition', 'blood oxygen', 'VO₂ max']) {
      expect(row.copy).toContain(measurement);
    }
    expect(row.copy).toContain('manual entries clearly labelled');
    expect(PUBLIC_SEO_PAGES.health.sections.find(section => section.preview === 'health-weight')?.copy).toBe(row.copy);
  });
  it('centralizes Training Plans homepage, SEO metadata, and route-only sections', () => {
    const page = PUBLIC_SEO_PAGES.trainingPlans;

    expect(page.title).toBe(TRAINING_PLANS_SEO_CONTENT.title);
    expect(page.h1).toBe(TRAINING_PLANS_SEO_CONTENT.h1);
    expect(page.intro).toBe(TRAINING_PLANS_SEO_CONTENT.intro);
    expect(page.description).toBe(TRAINING_PLANS_SEO_CONTENT.description);
    expect(page.featureList).toBe(TRAINING_PLANS_SEO_CONTENT.featureList);
    expect(page.socialImageAlt).toBe(TRAINING_PLANS_SEO_CONTENT.socialImageAlt);
    expect(page.freeOfferDescription).toBe(TRAINING_PLANS_SEO_CONTENT.freeOfferDescription);
    expect(page.sections.slice(0, TRAINING_PLANS_PAGE_SECTIONS.length)).toEqual(TRAINING_PLANS_PAGE_SECTIONS);
    expect(TRAINING_PLANS_HOME_CONTENT.cta.routerLink).toBe(`/${page.path}`);
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('workout for today');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('readiness');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('HRV');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('sleep');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('training load');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('planned workouts');
    expect(TRAINING_PLANS_HOME_CONTENT.mcpExample.prompt).toContain('without duplicating training');
  });
  it('explains manual and opt-in daily generation on the feature, plan, dashboard and Assistant pages', () => {
    for (const key of ['featuresHub', 'trainingPlans', 'trainingDashboard', 'assistant'] as const) {
      const section = PUBLIC_SEO_PAGES[key].sections.find(section => section.preview === 'daily-workout');
      expect(section?.title).toBe('A workout that fits today');
      const copy = JSON.stringify(section);
      expect(copy).toContain('when they open Today');
      expect(copy).toContain('separately from your Assistant allowance');
      expect(copy).toContain('rest days');
      expect(copy).toContain('Nothing is added without your choice');
    }
  });

  it('advertises lap-ended steps without promising unsupported provider delivery', () => {
    const copy = TRAINING_PLANS_PAGE_SECTIONS.find(section => section.title === 'Build the workout you mean')!.copy;
    expect(copy).toContain('time, distance, or lap-button-ended steps');
    expect(copy).toContain('without a time or distance limit');
    expect(copy).toContain('Garmin, Suunto, and COROS support this ending for compatible workouts');
    expect(copy).toContain('Wahoo requires a supported numeric ending');
    const faq = PUBLIC_SEO_PAGES.trainingPlans.faqItems.find(item => item.question === 'Which sports and workout steps can I create?')!.answer;
    expect(faq).toContain('time, distance, or lap-button-ended steps');
    expect(faq).toContain('Wahoo requires a supported numeric ending');
  });
  it('keeps detailed Garmin limitations on the feature page while the homepage introduces workout sync', () => {
    const home = JSON.stringify(TRAINING_PLANS_HOME_CONTENT);
    const page = JSON.stringify(TRAINING_PLANS_PAGE_SECTIONS);
    expect(home).toContain('Send compatible workouts to Garmin, Suunto, COROS, or Wahoo with Pro');
    expect(home).not.toContain('Connecting an account alone won’t send planned workouts');
    expect(home).not.toContain('Support varies by sport and device');
    expect(home).not.toContain('COROS is coming soon');
    expect(home).not.toContain('Generic');
    expect(home).not.toContain('verification pending');
    expect(page).toContain('Generic');
    expect(page).toContain('only on some devices');
    expect(page).toContain('QS keeps your authored sport');
    expect(page).not.toContain('Garmin open-water delivery remains unavailable');
    expect(page).not.toContain('Garmin and COROS delivery for these sports remain unsupported');
    expect(page).toContain('not a native swim profile');
    expect(page).toContain('COROS delivery for these sports remains unsupported');
  });
  it('defines distinct public feature and guide paths', () => {
    expect(PUBLIC_FEATURE_PATHS).toEqual({
      hub: 'features',
      health: 'features/health',
      activityCalendar: 'features/activity-calendar',
      trainingAnalysis: 'features/training-analysis',
      trainingPlans: 'features/training-plans',
      trainingDashboard: 'features/training-dashboard',
      activityMap: 'features/activity-map',
      mcpServer: 'features/mcp-server',
      assistant: 'features/ai-insights',
      fitGpxTcxFileAnalyzer: 'features/fit-gpx-tcx-file-analyzer',
      routeFiles: 'features/fit-gpx-route-files',
    });
    expect(PUBLIC_GUIDE_PATHS).toEqual({
      hub: 'guides',
      importStravaToSuunto: 'guides/strava-to-suunto',
      importStravaToGarmin: 'guides/strava-to-garmin',
      importStravaToWahoo: 'guides/strava-to-wahoo',
      importStravaToCoros: 'guides/strava-to-coros',
      syncGarminToSuunto: 'guides/sync-garmin-to-suunto',
      syncGarminToWahoo: 'guides/sync-garmin-to-wahoo',
      syncCorosToSuunto: 'guides/sync-coros-to-suunto',
      syncWahooToSuunto: 'guides/sync-wahoo-to-suunto',
      wahooGarminTrainingData: 'guides/wahoo-garmin-training-data',
      compareGarminSuunto: 'guides/compare-garmin-suunto-gps',
      garminChatgpt: 'guides/garmin-data-chatgpt',
      importActivitiesToSuunto: 'guides/import-activities-to-suunto',
      importActivitiesToWahoo: 'guides/import-activities-to-wahoo',
      syncSuuntoRoutesToGarmin: 'guides/sync-suunto-routes-to-garmin-courses',
      centralizeWorkoutData: 'guides/centralize-garmin-suunto-coros-workout-data',
    });
  });

  it('keeps route metadata complete without meta-keywords', () => {
    for (const [key, page] of Object.entries(PUBLIC_SEO_PAGES)) {
      const routeData = PUBLIC_SEO_ROUTE_DATA[key as keyof typeof PUBLIC_SEO_ROUTE_DATA];

      expect(page.h1.trim().length).toBeGreaterThan(0);
      expect(page.description.trim().length).toBeGreaterThan(0);
      expect(page.sections.length).toBeGreaterThanOrEqual(2);
      expect(page.faqItems.length).toBeGreaterThanOrEqual(3);
      expect(page.actions.length).toBeGreaterThan(0);
      expect(routeData.title).toBe(page.title);
      expect(routeData.description).toBe(page.description);
      expect(routeData.publicSeoPage).toBe(page);
      expect(routeData.socialImage).toMatch(/^https:\/\/quantified-self\.io\/assets\/images\//);
      expect(routeData.socialImageAlt.trim().length).toBeGreaterThan(0);
      expect(routeData).not.toHaveProperty('keywords');
      expect(routeData.jsonLd).toMatchObject({
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: page.h1,
        url: `https://quantified-self.io/${page.path}`,
        inLanguage: 'en',
      });
    }

  });

  it('describes current plans on the Assistant and route feature pages and in their structured data', () => {
    for (const key of ['assistant', 'routeFiles'] as const) {
      expect(JSON.stringify(PUBLIC_SEO_PAGES[key])).not.toMatch(/\bBasic\b/i);
      expect(JSON.stringify(PUBLIC_SEO_ROUTE_DATA[key].jsonLd)).not.toMatch(/\bBasic\b/i);
    }

    const allowanceFaq = PUBLIC_SEO_PAGES.assistant.faqItems.find(item => item.question === 'Is the Assistant available on the free plan?');
    expect(allowanceFaq?.answer).toContain('200 requests per calendar month with monthly and yearly memberships');
    expect(JSON.stringify(PUBLIC_SEO_ROUTE_DATA.assistant.jsonLd)).toContain('200 requests per calendar month');
  });

  it('keeps My Tracks Starter access and Pro provider requirements in visible and structured content', () => {
    const page = PUBLIC_SEO_PAGES.activityMap;
    expect(page.accessNote).toContain('included with every membership');
    expect(page.accessNote).toContain('Automatic provider imports and sync require Pro');
    expect(page.faqItems.find(item => item.question === 'Which plans include My Tracks?')?.answer)
      .toContain('Manual activity file uploads are available on every plan');
    const entities = PUBLIC_SEO_ROUTE_DATA.activityMap.jsonLd['mainEntity'] as Record<string, unknown>[];
    expect(entities.find(entity => entity['@type'] === 'SoftwareApplication')?.['offers'])
      .toMatchObject({ price: '0', description: page.freeOfferDescription });
    expect(JSON.stringify(entities.find(entity => entity['@type'] === 'FAQPage'))).toContain('Which plans include My Tracks?');
    expect(page.path).toBe('features/activity-map');
  });

  it('keeps generic privacy boilerplate out of public copy', () => {
    const copy = Object.values(PUBLIC_SEO_PAGES).map(page => ({
      ...page,
      // Reflection access needs a concrete privacy explanation, including on public recordings.
      faqItems: page.faqItems.filter(item => !(
        page.key === 'mcpServer'
        && item.question === 'Can an MCP client read or save my post-workout reflection?'
      )),
    }));

    expect(JSON.stringify(copy)).not.toMatch(/\bprivate(?:ly)?\b/i);
  });

  it('explains reflection privacy and independent access permissions', () => {
    const answer = PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => (
      item.question === 'Can an MCP client read or save my post-workout reflection?'
    ))?.answer;

    expect(answer).toContain('separate workout-reflection read permission plus Individual activity details access');
    expect(answer).toContain('Change workout reflections additionally permits revision-checked saves or permanent deletes through native client approval');
    expect(answer).toContain('Existing connections must authorize again');
    expect(answer).toContain('owner-only on public recordings');
    expect(answer).toContain('never sent to fitness providers');
    expect(answer).toContain('Assistant has an independent choice that starts on for fresh and New chats, can be turned off');
    expect(answer).toContain('requires review and Apply in QS');
  });

  it('keeps the new pages focused on separate search intents', () => {
    expect(PUBLIC_SEO_PAGES.featuresHub.h1).toBe('Features for your activities, training, and health');
    expect(PUBLIC_SEO_PAGES.featuresHub.intro).toContain('compare recordings');
    expect(PUBLIC_SEO_PAGES.featuresHub.description).toContain('Garmin, Suunto, COROS, Wahoo');
    expect(PUBLIC_SEO_PAGES.featuresHub.description).toContain('AI answers');

    expect(PUBLIC_SEO_PAGES.activityCalendar.h1).toBe('Activity calendar for workouts and plans');
    expect(PUBLIC_SEO_PAGES.activityCalendar.description).toContain('Week, Month, and Year calendar views');
    expect(PUBLIC_SEO_PAGES.activityCalendar.intro).toContain('Garmin, Suunto, COROS, Wahoo');
    expect(PUBLIC_SEO_PAGES.activityCalendar.sections.some(section => (
      section.items.some(item => item.title === 'Duration-scaled activity circles')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityCalendar.sections.some(section => (
      section.items.some(item => item.title === 'Activity-group duration bars')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityCalendar.faqItems.some(item => (
      item.question === 'Does the activity calendar follow the dashboard event search?'
    ))).toBe(true);

    expect(PUBLIC_SEO_PAGES.trainingAnalysis.h1).toBe('Training analysis, readiness, and recovery');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.description).toContain('training load, readiness, intensity, durability');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.description).toContain('sport-specific trends');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.intro).toContain('recent training compares with your usual workload');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.some(section => (
      section.copy.includes('Multisport legs')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.some(section => (
      section.items.some(item => item.copy.includes('critical power, W′, Pmax'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.faqItems.some(item => item.question === 'How is Training different from the Dashboard?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.map(section => section.preview)).toContain('training-snapshot');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.map(section => section.preview)).toContain('training-signals');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.map(section => section.preview)).toContain('training-readiness');
    expect(PUBLIC_SEO_PAGES.trainingAnalysis.sections.map(section => section.preview)).toContain('training-explorer');

    const trainingPlans = PUBLIC_SEO_PAGES.trainingPlans;
    expect(trainingPlans.title).toBe('Training Plans for Running, Cycling & More');
    expect(trainingPlans.h1).toBe('Plan workouts for running, cycling, swimming and more');
    expect(trainingPlans.description).toBe(TRAINING_PLANS_SEO_CONTENT.description);
    expect(trainingPlans.sections.some(section => section.preview === 'training-plans')).toBe(true);
    expect(trainingPlans.sections.some(section => section.copy.includes('one active at a time'))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('Trail Running')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('Hand Cycle')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.title === 'Pool and open-water swimming'))).toBe(true);
    const supportedWorkoutFaq = trainingPlans.faqItems.find(item => item.question === 'Which sports and workout steps can I create?')?.answer;
    expect(supportedWorkoutFaq).toContain('Open Water Swimming');
    expect(supportedWorkoutFaq).toContain('Indoor Rowing');
    expect(supportedWorkoutFaq).toContain('separate Strength Training editor');
    expect(supportedWorkoutFaq).toContain('kg/lb external load');
    expect(supportedWorkoutFaq).toContain('compatible Garmin lap-swim delivery includes it');
    expect(supportedWorkoutFaq).toContain('Suunto Guides do not');
    expect(supportedWorkoutFaq).toContain('Open-water workouts have no pool length');
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('up to 100 total nodes')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('never adds distance')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('explicit Send and plan opt-in actions')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('Garmin supports compatible target-free pool swims')))).toBe(true);
    expect(trainingPlans.sections.some(section => section.items.some(item => item.copy.includes('compatible MCP client')))).toBe(true);
    expect(trainingPlans.faqItems.some(item => item.question === 'Can I add a workout without creating a plan?')).toBe(true);
    expect(trainingPlans.faqItems.some(item => item.question === 'Can I use an MCP client with Training Plans?')).toBe(true);
    expect(JSON.stringify(trainingPlans)).toContain('Wahoo supports timed strength sets and rests as Gym workouts');
    expect(JSON.stringify(trainingPlans)).toContain('Wahoo supports outdoor Walking/Hiking with timed steps and no intensity targets');
    expect(JSON.stringify(trainingPlans)).toContain('Wahoo supports timed, untargeted outdoor and indoor rowing');
    expect(JSON.stringify(trainingPlans)).toContain('Distance endings and intensity targets remain unsupported');
    expect(JSON.stringify(trainingPlans)).not.toContain('validation candidate');
    expect(JSON.stringify(trainingPlans)).toContain('does not send the selected pool length');
    expect(JSON.stringify(trainingPlans)).toContain('repetition sets remain unsupported');
    expect(JSON.stringify(trainingPlans)).toContain('exercise/load instructions are not native tracking');
    expect(trainingPlans.socialImage).toBe('https://quantified-self.io/assets/images/training-plans-social.png');
    expect(trainingPlans.freeOfferDescription).toBe('Training plans and standalone structured workouts created in Quantified Self');
    const trainingPlanEntities = PUBLIC_SEO_ROUTE_DATA.trainingPlans.jsonLd['mainEntity'] as Record<string, unknown>[];
    const trainingPlanApplication = trainingPlanEntities.find(entity => entity['@type'] === 'SoftwareApplication');
    const trainingPlanOffer = trainingPlanApplication?.['offers'] as Record<string, unknown>;
    expect(trainingPlanOffer['price']).toBe('0');
    expect(trainingPlanOffer['description']).toBe(trainingPlans.freeOfferDescription);
    expect(trainingPlanEntities.find(entity => entity['@type'] === 'FAQPage')).toBeTruthy();

    expect(PUBLIC_SEO_PAGES.trainingDashboard.h1).toBe('Build the training dashboard you need');
    expect(PUBLIC_SEO_PAGES.trainingDashboard.sections.some(section => section.preview === 'dashboard')).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityMap.h1).toBe('See all your runs, rides and hikes on one map');
    expect(PUBLIC_SEO_PAGES.activityMap.description).toContain('see where you trained on a trip');
    expect(PUBLIC_SEO_PAGES.activityMap.sections.some(section => section.preview === 'activity-map')).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityMap.sections.some(section => (
      section.items.some(item => item.title === 'Automatic trip detection')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityMap.sections.some(section => (
      section.items.some(item => item.copy.includes('weighted jump heatmap'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.activityMap.faqItems.some(item => (
      item.question === 'Does trip detection use my current location?'
      && item.answer.includes('recorded activity starts')
    ))).toBe(true);

    expect(PUBLIC_SEO_PAGES.mcpServer.h1).toBe('Connect ChatGPT or Claude to your training data');
    expect(PUBLIC_SEO_PAGES.mcpServer.description).toContain('ChatGPT, Claude, or another MCP client');
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => (
      section.items?.some(item => item.title === 'Sleep, readiness, and daily context')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => (
      section.items?.some(item => item.copy.includes('sleeping heart rate'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => (
      section.items?.some(item => item.copy.includes('recent training trends'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => (
      section.items?.some(item => item.copy.includes('identity-safe TSS-based Training impact'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => (
      item.question.includes('Training impact')
    ))?.answer).toContain('one local date can span two UTC outcomes');
    expect(PUBLIC_SEO_PAGES.mcpServer.description).toContain('measurements, routes, Timeline notes, activity tags and descriptions');
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question.includes('read my activity descriptions'))?.answer)
      .toContain('description checkbox starts checked; uncheck it before approving to withhold access');
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question.includes('read my Timeline notes'))?.answer)
      .toContain('sensitive health or personal information');
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question.includes('read my Timeline notes'))?.answer)
      .toContain('selected by default when requested. A separate dependent Change Timeline notes permission');
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question === 'Can an MCP client read my Training plans and planned workouts?')?.answer)
      .toContain('an authored pool-swim length when selected');
    expect(PUBLIC_SEO_PAGES.mcpServer.intro).toContain('plan your next workout');
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.title === 'Ask about training, workouts, sleep, measurements, and routes')).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.copy.includes('disconnect it from Connections'))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.items.some(item => item.copy.includes('body-weight history')))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.items.some(item => item.copy.includes('Find recent activities')))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.items.some(item => item.copy.includes('saved routes by sport, name, or recency')))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.some(item => item.question === 'Can an MCP client rearrange my dashboard or change my data?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question === 'Can an MCP client rearrange my dashboard or change my data?')?.answer)
      .toContain('Plan deletion must be reviewed alone');
    const deletion = PUBLIC_SEO_PAGES.mcpServer.faqItems.find(item => item.question === 'Does deleting a Training workout also remove service copies?')?.answer;
    expect(deletion).toContain('older, uncompleted copies');
    expect(deletion).toContain('Both Training change permissions');
    expect(deletion).toContain('never deletes recorded activities');
    expect(deletion).toContain('Once the focused deletion tool is released');
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.some(item => item.question === 'Can I use the MCP server with ChatGPT or Claude?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.faqItems.some(item => item.answer.includes('Granting one never exposes the other'))).toBe(true);
    expect(PUBLIC_SEO_PAGES.mcpServer.sections.some(section => section.preview === 'mcp-flow')).toBe(true);

    expect(PUBLIC_SEO_PAGES.assistant.h1).toBe('If you could ask your training history one question, what would it be?');
    expect(PUBLIC_SEO_PAGES.assistant.h1).not.toContain('complete training history');
    expect(PUBLIC_SEO_PAGES.assistant.description).toContain('sleep, readiness, training, measurements, activities, and routes');
    expect(PUBLIC_SEO_PAGES.assistant.description).toContain('answers grounded in your recorded data');
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.find(item => (
      item.question === 'What can the Quantified Self Assistant answer?'
    ))?.answer).toContain('identity-safe TSS-based Training impact');
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.title === 'Grounded every turn')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.copy.includes('expires about seven days'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.title === 'Saved-route summaries')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.title === 'Charts and activity maps')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.copy.includes('MTB jump records'))
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => (
      section.items.some(item => item.title === 'Precise activity locations stay opt-in')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('route names with place information')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('exact activity start/end and MTB jump coordinates')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('External MCP connections remain the advanced bring-your-own-AI path')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('your message, browser timezone, and bounded recent conversation context')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('Direct in-app URLs are withheld')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.faqItems.some(item => (
      item.answer.includes('displayed tile area to Mapbox')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.assistant.sections.some(section => section.preview === 'assistant-example')).toBe(true);

    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.h1).toBe('Analyze FIT, GPX, and TCX workout files');
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.description).toContain('Upload FIT, GPX, TCX, JSON, or SML workouts');
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.chips).toContain('GPX file analyzer');
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.intro).toContain('maps, charts, stats, exports');
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.faqItems.some(item => item.question === 'Can I analyze FIT files?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.faqItems.some(item => (
      item.question === 'Can I use Quantified Self as a FIT or GPX file viewer?'
      && item.answer.startsWith('Yes.')
    ))).toBe(true);
    expect(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer.sections.some(section => section.preview === 'workout-analysis')).toBe(true);

    expect(PUBLIC_SEO_PAGES.routeFiles.h1).toBe('Save FIT and GPX route files, then send them to connected services');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('Save FIT courses and GPX routes');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('send saved routes to Garmin Connect, Suunto');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('Garmin Connect');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('Wahoo');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('COROS');
    expect(PUBLIC_SEO_PAGES.routeFiles.description).toContain('import Suunto routes');
    expect(PUBLIC_SEO_PAGES.routeFiles.sections.some(section => section.title === 'Move routes between Quantified Self and connected services')).toBe(true);
    const wahooCorosRouteItem = PUBLIC_SEO_PAGES.routeFiles.sections
      .flatMap(section => section.items || [])
      .find(item => item.title === 'Send saved routes to Wahoo or COROS');
    expect(wahooCorosRouteItem?.copy).toContain('Routes table or bulk actions');
    expect(wahooCorosRouteItem?.copy).toContain('COROS in the table, bulk actions, and route detail menu');
    expect(PUBLIC_SEO_PAGES.routeFiles.faqItems.some(item => item.question === 'Can I send saved routes to Suunto?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.routeFiles.faqItems.some(item => item.question === 'Can I send saved routes to Garmin Connect?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.routeFiles.faqItems.some(item => item.question === 'Can I send saved routes to Wahoo or COROS?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.routeFiles.faqItems.some(item => item.question === 'Can Quantified Self import routes from Suunto?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.routeFiles.faqItems.some(item => item.question === 'Are route files counted separately from activities?')).toBe(true);

    expect(PUBLIC_SEO_PAGES.guidesHub.h1).toBe('Training data sync guides');
    expect(PUBLIC_SEO_PAGES.guidesHub.description).toContain('Garmin to Suunto activity sync');
    expect(PUBLIC_SEO_PAGES.guidesHub.description).toContain('Strava history to Suunto, Garmin, Wahoo or COROS');
    expect(PUBLIC_SEO_PAGES.guidesHub.intro).toContain('centralized multi-provider workout archive');

    expect(PUBLIC_SEO_PAGES.syncGarminToSuunto.h1).toBe('How to sync Garmin Connect activities to Suunto');
    expect(PUBLIC_SEO_PAGES.syncGarminToSuunto.howToSteps).toHaveLength(4);
    const garminGuide = PUBLIC_SEO_PAGES.syncGarminToSuunto;
    expect(garminGuide.actions[0]).toMatchObject({ routerLink: '/pricing', variant: 'flat' });
    expect(garminGuide.closingActions[0]).toMatchObject({ routerLink: '/pricing', variant: 'flat' });
    expect(garminGuide.accessNote).toContain('require Pro');
    expect(garminGuide.accessNote).toContain('eligible trial before checkout');
    const garminGuideCopy = JSON.stringify(garminGuide);
    expect(garminGuideCopy).toContain('Send past activities');
    expect(garminGuideCopy).toContain('Preview sends nothing');
    expect(garminGuideCopy).toContain('latest rolling five years');
    expect(garminGuideCopy).toContain('Garmin sends available records separately');
    expect(garminGuideCopy).not.toMatch(/hours\s+(?:or|to)\s+days/i);
    expect(garminGuideCopy).toContain('Retained FIT activities only');
    expect(garminGuideCopy).toContain('Garmin API in Activity sources');
    expect(garminGuideCopy).toContain('Delivery status');
    expect(garminGuideCopy).toContain('Delivered means Suunto confirmed receipt');
    expect(garminGuideCopy).not.toContain('Could not schedule');
    expect(garminGuideCopy).toContain('Garmin does not need to remain connected');
    expect(garminGuideCopy).not.toContain('Sync past activities');

    const corosGuide = PUBLIC_SEO_PAGES.syncCorosToSuunto;
    expect(corosGuide.h1).toBe('Sync COROS activities to Suunto');
    expect(corosGuide.howToSteps).toHaveLength(5);
    expect(corosGuide.freeOfferDescription).toContain('require Pro');
    const corosGuideCopy = JSON.stringify(corosGuide);
    expect(corosGuideCopy).toContain('latest rolling 3 months');
    expect(corosGuideCopy).toContain('Older activities already saved');
    expect(corosGuideCopy).toContain('Under Suunto in Connections, open Send past activities');
    expect(corosGuideCopy).toContain('Preview sends nothing');
    expect(corosGuideCopy).not.toContain('date range in COROS Services');

    expect(PUBLIC_SEO_PAGES.syncWahooToSuunto.h1).toBe('Sync Wahoo activities to Suunto');
    expect(PUBLIC_SEO_PAGES.syncWahooToSuunto.description).toContain('Wahoo FIT activities');
    expect(PUBLIC_SEO_PAGES.syncWahooToSuunto.howToSteps).toHaveLength(5);
    expect(PUBLIC_SEO_PAGES.syncWahooToSuunto.faqItems.some(item => item.question === 'Will activities sent to Wahoo come back as Wahoo imports?')).toBe(true);

    expect(PUBLIC_SEO_PAGES.importActivitiesToSuunto.h1).toBe('How to import activities to Suunto');
    expect(PUBLIC_SEO_PAGES.importActivitiesToSuunto.description).toContain('FIT activities to Suunto');
    expect(PUBLIC_SEO_PAGES.importActivitiesToSuunto.faqItems.some(item => item.question === 'Can I import a GPX route to Suunto as an activity?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.importActivitiesToSuunto.howToSteps).toHaveLength(4);

    expect(PUBLIC_SEO_PAGES.importActivitiesToWahoo.h1).toBe('How to import activities to Wahoo');
    expect(PUBLIC_SEO_PAGES.importActivitiesToWahoo.description).toContain('FIT-backed Garmin, COROS, and Suunto activities');
    expect(PUBLIC_SEO_PAGES.importActivitiesToWahoo.faqItems.some(item => item.question === 'Can I import a GPX route to Wahoo as an activity?')).toBe(true);
    expect(PUBLIC_SEO_PAGES.importActivitiesToWahoo.howToSteps).toHaveLength(4);

    expect(PUBLIC_SEO_PAGES.syncSuuntoRoutesToGarmin.h1).toBe('How to send Suunto routes to Garmin courses');
    expect(PUBLIC_SEO_PAGES.syncSuuntoRoutesToGarmin.description).toContain('Course Import');
    expect(PUBLIC_SEO_PAGES.syncSuuntoRoutesToGarmin.description).toContain('send routes already saved');
    expect(PUBLIC_SEO_PAGES.syncSuuntoRoutesToGarmin.howToSteps).toHaveLength(5);

    expect(PUBLIC_SEO_PAGES.centralizeWorkoutData.h1).toBe('Centralize Garmin, Suunto, COROS, and Wahoo workout data');
    expect(PUBLIC_SEO_PAGES.centralizeWorkoutData.intro).not.toContain('centralize Garmin Suunto and COROS workout data');
  });

  it('links hub pages to the focused feature and guide pages they introduce', () => {
    const featureHubLinks = [
      ...PUBLIC_SEO_PAGES.featuresHub.actions,
      ...PUBLIC_SEO_PAGES.featuresHub.closingActions,
    ].map(action => action.routerLink);
    const guideHubLinks = [
      ...PUBLIC_SEO_PAGES.guidesHub.actions,
      ...PUBLIC_SEO_PAGES.guidesHub.closingActions,
    ].map(action => action.routerLink);

    expect(featureHubLinks).toContain('/features/ai-insights');
    expect(featureHubLinks).toContain('/features/activity-calendar');
    expect(featureHubLinks).toContain('/features/supported-activities');
    expect(featureHubLinks).toContain('/features/training-analysis');
    expect(featureHubLinks).toContain('/features/training-plans');
    expect(featureHubLinks).toContain('/features/training-dashboard');
    expect(featureHubLinks).toContain('/features/activity-map');
    expect(featureHubLinks).toContain('/features/mcp-server');
    expect(featureHubLinks).toContain('/features/workout-data-comparison');
    expect(featureHubLinks).toContain('/features/fit-gpx-tcx-file-analyzer');
    expect(featureHubLinks).toContain('/features/fit-gpx-route-files');
    expect(featureHubLinks).not.toContain('/features/workout-file-comparison');
    expect(featureHubLinks).not.toContain('/features/sports-watch-benchmark');
    expect(featureHubLinks).toContain('/integrations');
    expect(featureHubLinks).toContain('/guides');

    expect(guideHubLinks).toContain('/guides/garmin-data-chatgpt');
    expect(PUBLIC_SEO_PAGES.mcpServer.actions.map(action => action.routerLink)).toContain('/guides/garmin-data-chatgpt');
    expect(guideHubLinks).toContain('/guides/compare-garmin-suunto-gps');
    expect(guideHubLinks).toContain('/guides/sync-garmin-to-suunto');
    expect(guideHubLinks).toContain('/guides/sync-coros-to-suunto');
    expect(guideHubLinks).toContain('/guides/sync-wahoo-to-suunto');
    expect(guideHubLinks).toContain('/guides/import-activities-to-suunto');
    expect(guideHubLinks).toContain('/guides/import-activities-to-wahoo');
    expect(guideHubLinks).toContain('/guides/sync-suunto-routes-to-garmin-courses');
    expect(guideHubLinks).toContain('/guides/centralize-garmin-suunto-coros-workout-data');
    expect(guideHubLinks).toContain('/features');
    expect(guideHubLinks).toContain('/integrations');
  });

  it('keeps public feature calls to action out of authenticated workspaces', () => {
    const featurePages = [
      PUBLIC_SEO_PAGES.featuresHub,
      PUBLIC_SEO_PAGES.activityCalendar,
      PUBLIC_SEO_PAGES.trainingAnalysis,
      PUBLIC_SEO_PAGES.trainingPlans,
      PUBLIC_SEO_PAGES.trainingDashboard,
      PUBLIC_SEO_PAGES.health,
      PUBLIC_SEO_PAGES.activityMap,
      PUBLIC_SEO_PAGES.mcpServer,
      PUBLIC_SEO_PAGES.assistant,
      PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer,
      PUBLIC_SEO_PAGES.routeFiles,
    ];
    const protectedWorkspaceRoutes = new Set(['/calendar', '/training', '/ai-insights', '/dashboard']);

    for (const page of featurePages) {
      const actionRoutes = [...page.actions, ...page.closingActions].map(action => action.routerLink);

      expect(actionRoutes.some(route => protectedWorkspaceRoutes.has(route)), page.path).toBe(false);
    }
  });

  it('keeps public feature meta descriptions concise', () => {
    const featurePages = [
      PUBLIC_SEO_PAGES.featuresHub,
      PUBLIC_SEO_PAGES.activityCalendar,
      PUBLIC_SEO_PAGES.trainingAnalysis,
      PUBLIC_SEO_PAGES.trainingPlans,
      PUBLIC_SEO_PAGES.trainingDashboard,
      PUBLIC_SEO_PAGES.health,
      PUBLIC_SEO_PAGES.activityMap,
      PUBLIC_SEO_PAGES.mcpServer,
      PUBLIC_SEO_PAGES.assistant,
      PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer,
      PUBLIC_SEO_PAGES.routeFiles,
    ];

    for (const page of featurePages) {
      expect(page.description.length, page.path).toBeLessThanOrEqual(160);
    }
  });

  it('keeps HowTo JSON-LD step text aligned with visible guide steps', () => {
    for (const [key, page] of Object.entries(PUBLIC_SEO_PAGES)) {
      if (!page.howToSteps?.length) {
        continue;
      }

      const jsonLd = PUBLIC_SEO_ROUTE_DATA[key as keyof typeof PUBLIC_SEO_ROUTE_DATA].jsonLd;
      const mainEntity = jsonLd['mainEntity'] as Record<string, unknown>[];
      const howTo = mainEntity.find(entity => entity['@type'] === 'HowTo');
      const steps = howTo?.['step'] as Record<string, unknown>[];

      expect(steps).toHaveLength(page.howToSteps.length);

      for (const [index, step] of steps.entries()) {
        const expectedStep = page.howToSteps[index];

        expect(step).toMatchObject({
          '@type': 'HowToStep',
          position: index + 1,
          name: expectedStep,
          text: expectedStep,
        });
      }
    }
  });
});
