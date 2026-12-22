import { ASSISTANT_REQUEST_LIMITS, ROUTE_USAGE_LIMITS, USAGE_LIMITS } from '@shared/limits';
import {
  PUBLIC_FEATURE_PATHS,
  PUBLIC_GUIDE_PATHS,
} from './public-seo-pages.paths';
import type { PublicSeoPageKey } from './public-seo-pages.paths';
import type { PublicFeaturePreviewKey } from './public-feature-preview.types';
import { STRAVA_IMPORT_GUIDE_PAGES } from './strava-import-guides.content';
import { WAHOO_GARMIN_GUIDE_CONTENT } from './wahoo-garmin-guide.content';
import { GARMIN_SUUNTO_COMPARISON_GUIDE } from './garmin-suunto-comparison-guide.content';
import { GARMIN_CHATGPT_GUIDE } from './garmin-chatgpt-guide.content';
import { HEALTH_FEATURE_CONTENT } from './health-feature.content';
import { PUBLIC_CATALOG_FRAGMENT, PUBLIC_TRAINING_PLANS, publicPlanFragment } from './public-training-catalog.content';
import { TRAINING_PLANS_PAGE_SECTIONS, TRAINING_PLANS_SEO_CONTENT } from './training-plans-page.content';
import { WORKOUT_GENERATION_SECTION } from './workout-generation.content';
import { COROS_SETUP_QUERY_PARAMS, SUUNTO_SETUP_QUERY_PARAMS, WAHOO_SETUP_QUERY_PARAMS } from '../../helpers/service-setup-redirect.helper';

export {
  PUBLIC_FEATURE_PATHS,
  PUBLIC_GUIDE_PATHS,
} from './public-seo-pages.paths';
export type { PublicSeoPageKey } from './public-seo-pages.paths';

export interface PublicSeoAction {
  label: string;
  routerLink: string;
  icon?: string;
  fragment?: string;
  queryParams?: Readonly<Record<string, string>>;
  variant: 'flat' | 'stroked';
}

export interface PublicSeoContentItem {
  icon: string;
  title: string;
  copy: string;
}

export interface PublicSeoSection {
  eyebrow: string;
  title: string;
  copy: string;
  items: readonly PublicSeoContentItem[];
  preview?: PublicFeaturePreviewKey;
}

export interface PublicSeoFaqItem {
  question: string;
  answer: string;
}

export interface PublicSeoPage {
  key: PublicSeoPageKey;
  path: string;
  eyebrow: string;
  title: string;
  description: string;
  h1: string;
  intro: string;
  accessNote?: string;
  chips: readonly string[];
  actions: readonly PublicSeoAction[];
  sections: readonly PublicSeoSection[];
  faqItems: readonly PublicSeoFaqItem[];
  closingTitle: string;
  closingCopy: string;
  closingActions: readonly PublicSeoAction[];
  sources?: readonly { label: string; url: string }[];
  howToSteps?: readonly string[];
  featureList?: readonly string[];
  socialImage?: string;
  socialImageAlt?: string;
  freeOfferDescription?: string;
}

export interface PublicSeoRouteData {
  title: string;
  preload: boolean;
  description: string;
  publicSeoPage: PublicSeoPage;
  jsonLd: Record<string, unknown>;
  socialImage: string;
  socialImageAlt: string;
}

const SITE_ORIGIN = 'https://quantified-self.io';
const DEFAULT_SOCIAL_IMAGE = `${SITE_ORIGIN}/assets/images/og-image-v4.jpg`;
const DEFAULT_SOCIAL_IMAGE_ALT = 'Quantified Self training charts and activity analysis';
const STARTER_ACTIVITY_LIMIT = USAGE_LIMITS.free;
const STARTER_ROUTE_LIMIT = ROUTE_USAGE_LIMITS.free;
const FREE_ASSISTANT_REQUEST_LIMIT = ASSISTANT_REQUEST_LIMITS.free;

function pageUrl(path: string): string {
  return `${SITE_ORIGIN}/${path}`;
}

function routeAction(
  label: string,
  routerLink: string,
  variant: PublicSeoAction['variant'] = 'stroked',
  icon?: string,
  fragment?: string,
): PublicSeoAction {
  return { label, routerLink, variant, icon, fragment };
}

export const PUBLIC_SEO_PAGES: Record<PublicSeoPageKey, PublicSeoPage> = {
  ...STRAVA_IMPORT_GUIDE_PAGES,
  health: {
    key: 'health', path: PUBLIC_FEATURE_PATHS.health, eyebrow: 'Health · Beta',
    title: 'Sleep, HRV and Health Trends Across Your Devices',
    description: HEALTH_FEATURE_CONTENT.seo.description,
    featureList: HEALTH_FEATURE_CONTENT.seo.featureList,
    h1: HEALTH_FEATURE_CONTENT.title,
    intro: HEALTH_FEATURE_CONTENT.intro,
    chips: ['Category overview', 'Sleep stages', 'Resting heart rate', 'HRV personal range', 'Body measurements', 'Manual readings'],
    actions: [
      routeAction('Health Guide', '/help', 'flat', 'arrow_forward', 'health'),
      routeAction('Explore Integrations', '/integrations'),
    ],
    sections: [
      ...HEALTH_FEATURE_CONTENT.rows.map(row => ({
        eyebrow: 'Health history', title: row.title, copy: row.copy, preview: row.preview, items: [],
      })),
      {
        eyebrow: 'Your sources', title: 'Keep the source behind every reading',
        copy: 'Browse your history by metric and date, and choose which sources to display. Availability depends on the connected provider, device, and permissions.',
        items: [
          { icon: 'hub', title: 'Supported health connections', copy: 'Import supported Health data from Garmin, Suunto, and COROS. Each source keeps its own readings and context.' },
          { icon: 'edit_note', title: 'Your own measurements', copy: 'Add weight, body composition, blood pressure, blood oxygen, and VO₂ max readings. Manual measurements stay clearly labelled.' },
          { icon: 'calendar_month', title: 'Daily detail and longer trends', copy: 'Explore Today, 14-day, 30-day, 90-day, and yearly windows, with detailed samples where available.' },
        ],
      },
    ],
    faqItems: [
      { question: 'Is Health available to everyone?', answer: 'Health (Beta) is available to all signed-in users from the main navigation. Provider connection and history-import plan requirements still apply. The previews on this page use sample data.' },
      { question: 'Do all four workout providers supply Health data?', answer: 'Garmin, Suunto, and COROS have supported Health imports. Wahoo is supported for activities, but not currently for Health imports. Metrics vary by provider, device, and permissions.' },
      { question: 'Are readings from different providers averaged together?', answer: 'No. Each source stays separately labelled. Personal HRV ranges use the history for that source, and missing readings stay missing.' },
      { question: 'What does the personal HRV range mean?', answer: 'It compares your recent overnight HRV with your own recorded history from the same source. A range appears only after enough nights are available. It provides personal trend context, not a diagnosis or a prescribed workout.' },
    ],
    closingTitle: 'Explore the Health beta',
    closingCopy: 'Learn how the workspace handles sleep, personal ranges, source history, and manual measurements.',
    closingActions: [routeAction('Read the Health Guide', '/help', 'flat', 'arrow_forward', 'health')],
  },
  featuresHub: {
    key: 'featuresHub',
    path: PUBLIC_FEATURE_PATHS.hub,
    eyebrow: 'Features',
    title: 'Activity, Training & Health Features',
    description: 'Garmin, Suunto, COROS, Wahoo and files together for workout analysis, plans, AI workout generation, daily Pro suggestions, health, maps and AI answers.',
    h1: 'Features for your activities, training, and health',
    intro: 'Use Quantified Self to centralize provider activities, uploaded files, and saved routes, review workout history in an activity calendar, analyze training context, compare recordings, benchmark devices, and ask questions through the built-in Assistant or an MCP client you explicitly authorize.',
    chips: ['Activity calendar', 'Training analysis', 'Training plans', 'AI workouts', 'Supported activity types', 'Assistant', 'MCP server', 'Workout comparison', 'Route files', 'Benchmarks'],
    actions: [
      routeAction('Training Analysis', '/features/training-analysis', 'flat', 'arrow_forward'),
      routeAction('Training Plans', '/features/training-plans'),
      routeAction('Training Dashboard', '/features/training-dashboard'),
      routeAction('Health', '/features/health'),
      routeAction('Activity Map', '/features/activity-map'),
      routeAction('Activity Calendar', '/features/activity-calendar'),
      routeAction('Supported activity types', '/features/supported-activities'),
      routeAction('MCP Server', '/features/mcp-server'),
      routeAction('Assistant', '/features/ai-insights'),
      routeAction('Workout Comparison & Benchmarks', '/features/workout-data-comparison'),
      routeAction('Analyze Files', '/features/fit-gpx-tcx-file-analyzer'),
      routeAction('Route Files', '/features/fit-gpx-route-files'),
    ],
    sections: [
      {
        eyebrow: 'Analysis',
        title: 'Turn scattered training data into usable analysis',
        copy: 'Bring workouts, routes, and files into one place, then choose the calendar, map, analysis, comparison, or AI view that answers your next question.',
        items: [
          {
            icon: 'calendar_month',
            title: 'Activity calendar',
            copy: 'Scan Week, Month, and Year views with duration-scaled activity circles, period totals, activity-group bars, and day details.',
          },
          {
            icon: 'monitoring',
            title: 'Training analysis',
            copy: 'Compare current training with your usual workload, then inspect readiness, load, intensity, durability, sleep context, and selected historical builds.',
          },
          {
            icon: 'edit_calendar',
            title: 'Training plans',
            copy: 'Build or generate structured workouts and organize plans with named phases. Pro members can opt in to an included daily workout or rest suggestion in Today.',
          },
          {
            icon: 'auto_awesome',
            title: 'Grounded Assistant',
            copy: `Ask follow-up questions about sleep, readiness, Training, measurements, activities, and routes, with the supporting data shown alongside each answer. Free accounts include ${FREE_ASSISTANT_REQUEST_LIMIT} requests per calendar month.`,
          },
          {
            icon: 'devices',
            title: 'Permission-scoped MCP access',
            copy: 'Connect ChatGPT, Claude, or another compatible MCP client to analyze your training using only the data categories you approve.',
          },
          {
            icon: 'compare_arrows',
            title: 'Workout data comparison',
            copy: 'Compare provider activities and uploaded files with overlays, stat deltas, source context, and benchmark-ready reporting.',
          },
          {
            icon: 'dashboard_customize',
            title: 'One training archive',
            copy: 'Keep provider activities, uploaded files, saved routes, maps, exports, training insights, and cross-service sync in one account.',
          },
        ],
      },
      {
        ...WORKOUT_GENERATION_SECTION,
      },
      {
        eyebrow: 'Files and Devices',
        title: 'Compare any service data, device recording, or exported file',
        copy: 'Manual uploads make the comparison workflow useful even when a device, lab system, reviewer unit, or service is not directly connected.',
        items: [
          {
            icon: 'upload_file',
            title: 'FIT, TCX, GPX, JSON, and SML uploads',
            copy: `Upload activity files, compare compatible streams, and keep manual uploads available on the free plan for up to ${STARTER_ACTIVITY_LIMIT} activities.`,
          },
          {
            icon: 'analytics',
            title: 'FIT, GPX, and TCX file analysis',
            copy: 'Analyze uploaded workout files for maps, route context, charts, statistics, source files, exports, and reprocessing before using them in comparisons.',
          },
          {
            icon: 'route',
            title: 'FIT course and GPX route files',
            copy: `Save route-only FIT and GPX files as first-class route records, keep original files available for download, and use the free plan for up to ${STARTER_ROUTE_LIMIT} saved routes.`,
          },
          {
            icon: 'rate_review',
            title: 'Sports watch benchmark reports',
            copy: 'Create repeatable evidence for device reviews, YouTube videos, blog posts, firmware tests, coaching notes, and sensor comparisons.',
          },
          {
            icon: 'hub',
            title: 'Provider data plus custom files',
            copy: 'Put Garmin, Suunto, COROS, Wahoo, service exports, and one-off test files in the same comparison workflow without making one provider the source of truth.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'What is the Training workspace?',
        answer: 'Training is a curated analysis workspace for current versus usual workload, readiness context, load trends, intensity, durability, swimming pace, and selected historical build comparisons. Dashboard remains the configurable workspace.',
      },
      {
        question: 'What Quantified Self features should I start with?',
        answer: 'Start with the activity calendar for a visual workout history, integrations for provider sync, workout file comparison for exported files, sports watch benchmarks for device evidence, the Assistant for built-in grounded answers, or the MCP server when you want to use a compatible external client with explicitly approved data and focused changes.',
      },
      {
        question: 'Can I compare custom files and provider data?',
        answer: 'Yes. Quantified Self can compare compatible Garmin, Suunto, COROS, Wahoo, and uploaded FIT, TCX, GPX, JSON, and SML activity data in the same dashboard.',
      },
      {
        question: 'Which features are available on the free plan?',
        answer: `File uploads, training plans and standalone workouts, core analysis, benchmark comparisons, and ${FREE_ASSISTANT_REQUEST_LIMIT} Assistant requests per calendar month are available on the free plan. Pro includes automatic provider sync and higher limits.`,
      },
    ],
    closingTitle: 'Choose what you want to understand next',
    closingCopy: 'Explore your history in a calendar or map, analyze training, compare recordings, connect an AI tool, or bring another data source into your archive.',
    closingActions: [
      routeAction('Explore Integrations', '/integrations', 'flat', 'arrow_forward'),
      routeAction('Training Guides', '/guides'),
    ],
  },
  activityCalendar: {
    key: 'activityCalendar',
    path: PUBLIC_FEATURE_PATHS.activityCalendar,
    eyebrow: 'Activity Calendar',
    title: 'Activity Calendar for Workouts and Plans',
    description: 'Review completed activities and workouts with separate planned overlays in selectable Week, Month, and Year calendar views.',
    h1: 'Activity calendar for workouts and plans',
    intro: 'Turn Garmin, Suunto, COROS, Wahoo, and uploaded workout history into a visual calendar. Move between Week, Month, and Year views, select every day, and keep planned workouts visually separate from recorded activities and completed totals.',
    chips: ['Week view', 'Month view', 'Year view', 'Every day selectable', 'Planned overlays', 'Completed totals stay separate'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Calendar Help', '/help', 'stroked', undefined, 'activity-calendar'),
      routeAction('Training Plans', '/features/training-plans'),
    ],
    sections: [
      {
        eyebrow: 'Visual History',
        title: 'Scan training days at the scale you need',
        copy: 'The calendar keeps the same activity-group language from the dashboard while adapting its layout to the available space.',
        items: [
          {
            icon: 'date_range',
            title: 'Week, Month, and Year views',
            copy: 'Move one week, month, or year at a time, return to today, and keep the selected view and date in the URL. See your swims, rides and runs in the same week, including sessions recorded on different devices.',
          },
          {
            icon: 'bubble_chart',
            title: 'Duration-scaled activity circles',
            copy: 'Colors identify activity groups and circle size reflects recorded duration. Compact calendars place multiple groups concentrically around one center.',
          },
          {
            icon: 'event_note',
            title: 'Every date stays selectable',
            copy: 'Select an empty, planned, or completed day without leaving calendar context. Recorded activities and planned workouts keep separate rows and actions.',
          },
        ],
      },
      {
        eyebrow: 'Period Context',
        title: 'Read totals and activity mix below the calendar',
        copy: 'The selected period has its own summary and duration comparison, independent from dashboard event-search filters and custom tile ranges.',
        items: [
          {
            icon: 'analytics',
            title: 'Distance, duration, and ascent',
            copy: 'Read selected-period totals above the calendar in your preferred units. Adjacent dates shown only to complete a month grid do not change month totals.',
          },
          {
            icon: 'bar_chart',
            title: 'Activity-group duration bars',
            copy: 'Each bar compares one group with the longest recorded group in the period. Available duration, distance, ascent, and descent totals appear beneath it.',
          },
          {
            icon: 'tune',
            title: 'Your week and summary settings',
            copy: 'Weekday order follows the configured start of week, units follow account preferences, and ascent or descent exclusions also apply to calendar summaries.',
          },
          {
            icon: 'edit_calendar',
            title: 'Planned workouts remain an overlay',
            copy: 'Standalone and active-plan workouts can appear on the calendar, including skipped workouts, but never increase completed distance, duration, ascent, load, or workout totals.',
          },
          {
            icon: 'view_timeline',
            title: 'See the active plan’s phases',
            copy: 'Named phase ranges, colors, and boundary labels appear on the active plan’s Calendar days, including dates without workouts. Open a day to see its phase context. Phases are authored planning labels and do not change recorded totals or readiness.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Which activities appear in the calendar?',
        answer: 'Completed entries come from normal activities already imported or uploaded to your Quantified Self account. Standalone and active-plan workouts can appear as a separate planned overlay. Merge and benchmark records remain excluded from completed totals.',
      },
      {
        question: 'What do the calendar circle colors and sizes mean?',
        answer: 'Color identifies the activity group, such as Running, Cycling, Mountain Biking, Swimming, or Indoor Sports. Size reflects recorded duration, with a bounded scale so long activities remain readable.',
      },
      {
        question: 'Does the activity calendar follow the dashboard event search?',
        answer: 'No. The full calendar queries its visible week, month, or year independently. The dashboard calendar tile also loads its own current-month window rather than reusing event-table search results.',
      },
      {
        question: 'Can I change the first day of the week and measurement units?',
        answer: 'Yes. Start of week and unit preferences come from Settings. Weekend columns remain identifiable, and the selected start day is marked in the weekday header.',
      },
    ],
    closingTitle: 'See the rhythm behind the activity list',
    closingCopy: 'Start with the current month, open a day for individual workouts, then move to Week or Year when you need a tighter or broader view of training consistency.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Training Analysis', '/features/training-analysis'),
      routeAction('Training Plans', '/features/training-plans'),
    ],
  },
  trainingAnalysis: {
    key: 'trainingAnalysis',
    path: PUBLIC_FEATURE_PATHS.trainingAnalysis,
    eyebrow: 'Training Analysis',
    title: 'Training Analysis, Readiness & Recovery',
    description: 'Understand training load, readiness, intensity, durability, sleep, power, and sport-specific trends from your recorded activities.',
    h1: 'Training analysis, readiness, and recovery',
    intro: 'See how your recent training compares with your usual workload, then explore readiness, load, intensity, durability, sleep, power, and sport-specific trends in one curated workspace.',
    chips: ['Training readiness', 'Sport-aware training mix', 'Gravity MTB', 'Context summaries', 'Durability', 'Best build'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Training Help', '/help', 'stroked', undefined, 'training-analysis'),
    ],
    sections: [
      {
        eyebrow: 'Current Context',
        title: 'See the training pattern, not just the latest workout',
        copy: 'Training turns already imported or uploaded activity data into a readable current-versus-usual picture. It is context for your decisions, not a workout prescription or medical score.',
        items: [
          {
            icon: 'compare_arrows',
            title: '28-day training comparison',
            copy: 'Compare the last 28 days with your recent baseline across workout count, training time, load, and sport mix. Missing data stays unavailable instead of becoming zero.',
          },
          {
            icon: 'monitor_heart',
            title: 'Readiness and recovery context',
            copy: 'Review current load alongside recorded sleep, HRV, and overnight heart-rate evidence when those signals are available from connected providers.',
          },
          {
            icon: 'account_tree',
            title: 'What drove the change',
            copy: 'See which workouts and sports changed your training load, alongside the rhythm of your recent training.',
          },
        ],
        preview: 'training-snapshot',
      },
      {
        eyebrow: 'Readiness History',
        title: 'Follow readiness beyond a single day',
        copy: 'Explore fourteen days of readiness alongside recorded load and recovery evidence. Each point keeps its score, signal coverage, and confidence; this is context, not a workout prescription.',
        items: [],
        preview: 'training-readiness',
      },
      {
        eyebrow: 'Discipline Evidence',
        title: 'Keep sport-specific evidence in the right context',
        preview: 'training-explorer',
        copy: 'Open a focused view for running, cycling, swimming, rowing, walking and hiking, Nordic skiing, strength, paddling, or recorded fitness and other training. Multisport legs stay attributed to their recorded disciplines. Training for a triathlon? Review your overall workload, then explore swimming, cycling and running separately.',
        items: [
          {
            icon: 'directions_run',
            title: 'Power and capacity evidence',
            copy: 'Track running and cycling FTP, VO₂ max, critical power, W′, Pmax, and recent power curves when your recorded data supports them.',
          },
          {
            icon: 'pool',
            title: 'Pool and open-water swimming',
            copy: 'Review twelve weeks of pool and open-water pace separately, with comparable SWOLF context when active swim lengths provide it.',
          },
          {
            icon: 'show_chart',
            title: 'Context-aware sport summaries',
            copy: 'Focus on one sport while the All training view keeps your complete mix visible. Distinct disciplines such as pool and open-water swimming, indoor and outdoor rowing, skiing, paddling, and gravity MTB keep the context that fits their recorded data.',
          },
        ],
      },
      {
        eyebrow: 'Historical Evidence',
        title: 'Compare your current training with your strongest builds',
        copy: 'Compare your current training with a matching historical build, then use long-session trends to see how performance holds up as duration increases.',
        items: [
          {
            icon: 'history',
            title: 'Best build vs now',
            copy: 'Compare your current 8-, 10-, or 12-week block with a strong matching build from your history across workload, intensity, sleep context, and durability.',
          },
          {
            icon: 'trending_down',
            title: 'Long-session durability',
            copy: 'See whether pace or power holds steady as heart rate changes during comparable longer sessions. When a week has no usable session, Training says so.',
          },
          {
            icon: 'visibility_off',
            title: 'Honest missing-data states',
            copy: 'Missing TSS, zones, power, heart rate, pace, sleep, and durability evidence stays unavailable rather than becoming a misleading zero or generic score.',
          },
        ],
        preview: 'training-signals',
      },
    ],
    faqItems: [
      {
        question: 'What data does Training use?',
        answer: 'Training uses activities already imported or uploaded to your account, plus recorded sleep and recovery signals when they are available. Missing metrics remain unavailable rather than being estimated.',
      },
      {
        question: 'Which sports does Training support?',
        answer: 'Training has modeled views for Running; Cycling including road, indoor, virtual, e-bike, MTB, Enduro, and Downhill; Pool and Open Water Swimming; indoor and on-water Rowing; Walking and Hiking; Nordic and Roller Skiing; Strength; and Paddling. Recorded general fitness and gym sessions appear in Fitness & Gym, while other known sports remain visible in the volume-only Other training view. Multisport activities use their recorded legs when available.',
      },
      {
        question: 'Does Training tell me what workout to do?',
        answer: 'No. Training presents load, readiness, sleep, and performance evidence as context. It does not prescribe workouts, diagnose health conditions, or turn missing data into a recommendation.',
      },
      {
        question: 'How is Training different from the Dashboard?',
        answer: 'Dashboard is the configurable place for charts, maps, and tiles. Training is a fixed, curated analytical workspace with one complete overview and focused sport views.',
      },
    ],
    closingTitle: 'Start with the work you already recorded',
    closingCopy: 'Connect the services you use or upload activity files, then open Training to see your current workload in context without changing your Dashboard layout.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Explore Integrations', '/integrations'),
      routeAction('Plan Future Workouts', '/features/training-plans'),
      routeAction('Training Help', '/help', 'stroked', undefined, 'training-analysis'),
    ],
  },
  trainingPlans: {
    key: 'trainingPlans',
    path: PUBLIC_FEATURE_PATHS.trainingPlans,
    eyebrow: 'Training Plans',
    title: TRAINING_PLANS_SEO_CONTENT.title,
    description: TRAINING_PLANS_SEO_CONTENT.description,
    h1: TRAINING_PLANS_SEO_CONTENT.h1,
    intro: TRAINING_PLANS_SEO_CONTENT.intro,
    accessNote: TRAINING_PLANS_SEO_CONTENT.accessNote,
    chips: ['Plans included', 'Standalone workouts', 'Generate with AI', 'Daily suggestions with Pro', 'Named phases', 'MCP planning', 'Provider delivery for Pro'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Training Plans Help', '/help', 'stroked', undefined, 'training-plans'),
      routeAction('Activity Calendar', '/features/activity-calendar'),
    ],
    featureList: TRAINING_PLANS_SEO_CONTENT.featureList,
    socialImage: `${SITE_ORIGIN}/assets/images/training-plans-social.png`,
    socialImageAlt: TRAINING_PLANS_SEO_CONTENT.socialImageAlt,
    freeOfferDescription: TRAINING_PLANS_SEO_CONTENT.freeOfferDescription,
    sections: [
      ...TRAINING_PLANS_PAGE_SECTIONS,
      {
        eyebrow: 'Connected on Your Terms',
        title: 'Plan directly, through MCP, or with provider delivery',
        copy: 'Training Plans works on its own. MCP planning and provider workout delivery are separately permissioned extensions, so you decide when another client or connected service participates.',
        items: [
          {
            icon: 'edit_calendar',
            title: 'Plan directly in Quantified Self',
            copy: 'Create, schedule, edit, copy, move, skip, and restore workouts without connecting Garmin, COROS, Wahoo, Suunto, or any other service.',
          },
          {
            icon: 'devices',
            title: 'Bring an approved MCP client',
            copy: 'With separate Training permissions, a compatible MCP client can read your schedule and prepare bounded plan, workout, or delivery changes for your approval. Client availability follows the separate MCP release and authorization flow.',
          },
          {
            icon: 'send',
            title: 'Opt in to provider delivery',
            copy: 'Workout delivery to Garmin, Suunto, COROS, and Wahoo is available to connected Pro members through explicit Send and plan opt-in actions, compatibility checks, and provider-specific scheduling windows. Pool and open-water swimming map to distinct Suunto Guide activities. Garmin supports compatible target-free pool swims; open-water workouts use Garmin Generic after mapping review, not a native swim profile, and work only on some devices. Wahoo supports timed, untargeted pool and open-water workouts but does not send the selected pool length. Cloud acceptance does not prove app or watch receipt. COROS receives individual dated workouts in its training calendar. Connecting a provider never sends a workout by itself.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I add a workout without creating a plan?',
        answer: 'Yes. Standalone workouts are first-class and free. Give the workout a date and structure now, then keep it standalone or attach it to a plan later.',
      },
      {
        question: 'Which sports and workout steps can I create?',
        answer: 'The interval editor supports Running, Trail Running, Treadmill, Cycling, Mountain Biking, Indoor Cycling, E-Biking, Hand Cycle, Pool Swimming, Open Water Swimming, Walking, Hiking, Rowing, and Indoor Rowing. It supports time, distance, or lap-button-ended steps, fixed repeats, and up to two different absolute or relative heart-rate, power, speed/pace, or cadence target kinds per step. Relative targets use an explicit saved reference snapshot; provider-specific delivery limits still apply. Lap-ended steps wait for a button press with no time or distance limit. Garmin, Suunto, and COROS support this ending for compatible workouts. Wahoo requires a supported numeric ending. Swim and rowing distances use metres; rowing pace is a 500 m split. Pool workouts can save an optional pool length; compatible Garmin lap-swim delivery includes it, while Suunto Guides do not. Set the pool length on the device where needed. Open-water workouts have no pool length. The separate Strength Training editor supports named exercises, rep or timed sets, optional kg/lb external load, and rest.',
      },
      {
        question: 'Do planned workouts change completed activity totals or Training analysis?',
        answer: 'No. Planned workouts remain separate from completed activities and never increase completed totals. Training analysis continues to use recorded activity evidence.',
      },
      {
        question: 'Does connecting Garmin, COROS, Wahoo, or Suunto send my planned workouts?',
        answer: 'No. Provider workout delivery is a separate Pro feature. Choose Send for a standalone workout or enable sync for an active plan and provider.',
      },
      {
        question: 'Can I divide a training plan into phases?',
        answer: 'Yes. Choose Plan actions → Phases to add up to 32 custom names with inclusive date ranges, optional descriptions, and colors. Base, Build, Recovery, and Taper are suggestions. Gaps and single-day phases are allowed; overlaps are not. Confirm any extension of the plan dates and keep current workouts inside the range. Phases move with Shift dates and can be restored through history. They provide context without creating workouts, changing readiness or targets, or sending phase metadata to providers.',
      },
      {
        question: 'Can I use an MCP client with Training Plans?',
        answer: 'The Training Plans MCP surface rolls out separately. When it is available in your client and you approve the independent Training permissions, the client can read your schedule and prepare bounded changes for a separate approval-gated apply step.',
      },
      {
        question: 'Are Training Plans included on the free tier?',
        answer: 'Yes. Plans and standalone structured workouts created in Quantified Self are available on the free tier and do not require a provider connection. Provider workout delivery remains a separate Pro capability.',
      },
    ],
    closingTitle: 'Plan the next workout before it becomes history',
    closingCopy: 'Start with one standalone workout or map out a dated running, cycling, swimming, walking, hiking, or rowing plan. Your completed activity history stays exactly where it belongs.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Training Plans Help', '/help', 'stroked', undefined, 'training-plans'),
      routeAction('Training Analysis', '/features/training-analysis'),
    ],
  },
  trainingDashboard: {
    key: 'trainingDashboard',
    path: PUBLIC_FEATURE_PATHS.trainingDashboard,
    eyebrow: 'Training Dashboard',
    title: 'Custom Activity and Training Dashboard',
    description: 'Build a custom training dashboard with KPI, chart, and map tiles, independent filters, training trends, and flexible layouts.',
    h1: 'Build the training dashboard you need',
    intro: 'Start from a dashboard preset or arrange Curated, KPI, Custom, and Map tiles around the questions you track. Each tile keeps its own filters, while shared chart and map components keep the same interaction and styling used throughout Quantified Self.',
    chips: ['Curated charts', 'KPI tiles', 'Custom charts', 'Map tiles', 'Independent filters', 'Drag and arrange'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Training Analysis', '/features/training-analysis'),
      routeAction('Activity Calendar', '/features/activity-calendar'),
    ],
    sections: [
      WORKOUT_GENERATION_SECTION,
      {
        eyebrow: 'Your Workspace',
        title: 'Arrange the evidence around your training questions',
        copy: 'Dashboard is the configurable workspace: choose the tiles that matter, place them where they are useful, and keep a compact overview or a deeper analytical layout.',
        items: [
          { icon: 'dashboard_customize', title: 'Presets or your own layout', copy: 'Begin with a prepared dashboard, then add, remove, resize, and rearrange supported tiles without changing the underlying activity data.' },
          { icon: 'filter_alt', title: 'Filters per tile', copy: 'Give each tile its own activity, date, and metric context so one dashboard can compare different periods or disciplines.' },
          { icon: 'query_stats', title: 'Consistent chart interaction', copy: 'Curated and KPI tiles keep familiar colors, tooltips, zoom behavior, and haptic feedback across the app.' },
        ],
        preview: 'dashboard',
      },
      {
        eyebrow: 'Available Views',
        title: 'Mix current KPIs, trends, activities, and maps',
        copy: 'A dashboard can combine compact current-state values with longer trends and location context without forcing every tile into the same range.',
        items: [
          { icon: 'speed', title: 'KPI and derived-metric tiles', copy: 'Track values such as Fitness, Form, and easy-volume share with compact trend context where the metric supports it.' },
          { icon: 'monitoring', title: 'Curated and custom charts', copy: 'Use prepared training views or choose compatible metrics and filters for a custom chart.' },
          { icon: 'map', title: 'Map and activity tiles', copy: 'Add activity context and clustered map views, with controls that belong to the individual tile.' },
        ],
      },
    ],
    faqItems: [
      { question: 'How is Dashboard different from Training?', answer: 'Dashboard is configurable: you choose and arrange the tiles. Training is a fixed, curated analytical workspace with a global overview and sport-specific destinations.' },
      { question: 'Do dashboard tiles share one filter?', answer: 'No. Each tile keeps its own supported filters, so the same dashboard can show different sports, metrics, or date ranges.' },
      { question: 'Can a dashboard include maps?', answer: 'Yes. Map tiles provide activity-location context and their own supported map and clustering controls.' },
    ],
    closingTitle: 'Build one view around the decisions you actually make',
    closingCopy: 'Create an account, start with a preset, and refine the tile mix as your training questions change.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Explore Training Analysis', '/features/training-analysis'),
    ],
  },
  activityMap: {
    key: 'activityMap',
    path: PUBLIC_FEATURE_PATHS.activityMap,
    eyebrow: 'My Tracks',
    title: 'GPS Activity Map & Trip Detection',
    description: 'Explore your GPS workouts on one activity map. Filter by sport or date, follow the route of a single workout, or see where you trained on a trip.',
    h1: 'See all your runs, rides and hikes on one map',
    intro: 'Bring GPS workouts from your devices and uploaded files into My Tracks. Select a start marker to see the workout details, or choose a trip to see where you trained away from home.',
    accessNote: 'My Tracks is included with every membership. Activity limits apply. Automatic provider imports and sync require Pro.',
    freeOfferDescription: 'My Tracks mapping is included with free Starter. Activity limits apply. Automatic provider imports and sync require Pro.',
    chips: ['Trip detection', 'Inferred Home', 'Destination visits', 'Date and sport filters', 'Activity details', 'MTB jump heatmaps'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Integrations', '/integrations'),
      routeAction('Activity Calendar', '/features/activity-calendar'),
    ],
    sections: [
      {
        eyebrow: 'Detected Trips',
        title: 'Turn activity starts into destination visits',
        copy: 'My Tracks groups recurring activity starts by place and time, then separates a likely Home area from detected travel. Select a trip to focus the map on the workouts recorded during that visit.',
        items: [
          { icon: 'travel_explore', title: 'Automatic trip detection', copy: 'Recorded start coordinates and dates are grouped into destination visits. A lone activity at a destination is not automatically treated as a trip.' },
          { icon: 'home_pin', title: 'Home kept separate', copy: 'A likely Home area is inferred from recurring activity history, then local activity groups are kept out of the trip list.' },
          { icon: 'route', title: 'Destination visit panel', copy: 'See each trip’s location, dates, and activity count, sort visits newest- or oldest-first, and focus the map with one selection.' },
        ],
        preview: 'activity-map',
      },
      {
        eyebrow: 'Map Context',
        title: 'Filter the history and open the workout behind a trace',
        copy: 'The map stays connected to the underlying activities, so geographic exploration leads back to recorded training rather than becoming a separate archive.',
        items: [
          { icon: 'filter_alt', title: 'Date and activity filters', copy: 'Narrow the visible history by preset or custom dates and by the trackable activity types available in that period.' },
          { icon: 'touch_app', title: 'Activity starts and details', copy: 'Select an activity start marker to see its date and key workout context, then continue to the full activity.' },
          { icon: 'layers', title: 'Map styles and MTB jumps', copy: 'Choose an available map style and show a weighted jump heatmap when mountain-bike activities contain recorded jump data.' },
        ],
      },
      {
        eyebrow: 'One Archive',
        title: 'Map provider imports and uploaded files together',
        copy: 'Location-enabled activities can share one view even when their source devices and services differ.',
        items: [
          { icon: 'hub', title: 'Connected provider history', copy: 'With Pro, use supported Garmin, Suunto, COROS, and Wahoo activity imports as part of the same account history.' },
          { icon: 'upload_file', title: 'Uploaded activity files', copy: 'Include compatible uploaded FIT, TCX, GPX, JSON, and SML activities when they contain recorded coordinates.' },
          { icon: 'calendar_month', title: 'Map and calendar context', copy: 'Use the map for geographic exploration and the activity calendar for the rhythm and volume of the same workout history.' },
        ],
      },
    ],
    faqItems: [
      { question: 'Which plans include My Tracks?', answer: 'My Tracks is included with every membership, including free Starter. Manual activity file uploads are available on every plan, within its activity allowance. Automatic provider imports and sync require Pro.' },
      { question: 'Which activities appear on the activity map?', answer: 'Activities need compatible recorded coordinates. Runs, rides, hikes, open-water swims, and other outdoor activities can appear when location data is available.' },
      { question: 'How does My Tracks detect trips?', answer: 'My Tracks uses recorded activity start coordinates and dates to group recurring destinations into visit windows. It also infers a likely Home area from recurring history so local activity groups are not presented as trips.' },
      { question: 'What appears in the Trips panel?', answer: 'Each detected visit shows a resolved location, date range, and activity count. You can sort the list newest- or oldest-first and select a trip to focus its workout traces on the map.' },
      { question: 'Can I filter the activity map?', answer: 'Yes. The map supports narrowing the visible history by date and activity type.' },
      { question: 'Does trip detection use my current location?', answer: 'No. Trip detection uses recorded activity starts. If you allow browser location access, it is used only to center the map before activity bounds are available.' },
      { question: 'Can uploaded workout files appear?', answer: 'Yes. Compatible uploaded activity files can appear when they contain usable recorded coordinates.' },
    ],
    closingTitle: 'Turn workout history into places, visits, and trips',
    closingCopy: 'Upload location-enabled activity files with Starter, or connect supported providers with Pro, then explore where you trained and which workouts belonged to each destination visit.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Explore Integrations', '/integrations'),
    ],
  },
  mcpServer: {
    key: 'mcpServer',
    path: PUBLIC_FEATURE_PATHS.mcpServer,
    eyebrow: 'MCP Server',
    title: 'MCP Server for Training Data',
    description: 'Connect ChatGPT, Claude, or another MCP client to approved training, Health, sleep, measurements, routes, Timeline notes, activity tags and descriptions.',
    h1: 'Connect ChatGPT or Claude to your training data',
    intro: 'Use the Quantified Self MCP server to let ChatGPT, Claude, or another compatible client analyze approved data and help plan your next workout. You may separately grant post-workout reflection, manual Health measurement, Timeline note, activity-tag, and bounded Training changes; every write uses the client’s approval controls.',
    chips: ['MCP server', 'ChatGPT', 'Claude', 'Explicit consent', 'Training', 'Sleep', 'Activities', 'Routes'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Set Up MCP', '/help', 'stroked', undefined, 'data-and-privacy'),
      routeAction('See a Garmin cycling analysis in ChatGPT', '/' + PUBLIC_GUIDE_PATHS.garminChatgpt),
      routeAction('Read Access Policy', '/policies', 'stroked', undefined, 'mcp-clients'),
    ],
    sections: [
      {
        eyebrow: 'Training Questions',
        title: 'Ask about training, workouts, sleep, measurements, and routes',
        copy: 'Use the parts of your Quantified Self account you approve to investigate a training question, inspect a workout, or build a longer analysis in your preferred AI client.',
        items: [
          {
            icon: 'monitoring',
            title: 'Training and measurement trends',
            copy: 'Review load, readiness, intensity, durability, body-weight history and identity-safe TSS-based Training impact. Separately authorize manual Health entry lookup, logging, correction and permanent deletion; imported readings cannot be changed.',
          },
          {
            icon: 'monitor_heart',
            title: 'Recorded Health metrics',
            copy: 'Explore all-day heart rate, HRV, stress, Body Battery or resources, movement, energy and blood pressure with separate Health permission. Sources stay separate; Body Battery keeps its Garmin points scale. With Health and Sleep access, compare nightly HRV with the Health chart’s shared personal range. Bounded sample trends include UTC times. Body composition also needs Body measurements access. Authorize an existing client again to grant Health access.',
          },
          {
            icon: 'directions_run',
            title: 'Workout details and charts',
            copy: 'Find recent activities by sport or exact event tag, read their tags, compare recorded metrics, and inspect workout summaries, laps, swim lengths, MTB jumps, chart-ready data, and paginated detailed activity samples.',
          },
          {
            icon: 'bedtime',
            title: 'Sleep, readiness, and daily context',
            copy: 'Review sleep duration, score, stages, HRV, sleeping heart rate, blood oxygen, respiration, readiness, and recent training trends when those signals are available.',
          },
          {
            icon: 'route',
            title: 'Saved routes and optional locations',
            copy: 'Find saved routes by sport, name, or recency. A separate location permission adds route geometry, nearby search, segment endpoints, and waypoints.',
          },
        ],
        preview: 'mcp-flow',
      },
      {
        eyebrow: 'Access Boundaries',
        title: 'Separate permissions and approval-gated changes',
        copy: 'Choose which data categories an external client can read and which manual measurement, note, tag, or Training changes it may make, then review or disconnect it from Connections at any time.',
        items: [
          {
            icon: 'fact_check',
            title: 'Separate optional scopes',
            copy: 'Approve training metrics, Health metrics, measurements, workout details, activity descriptions, sleep, routes, Timeline notes, locations, or change permissions separately. Every requested permission starts selected, and dependent writes require their matching read access.',
          },
          {
            icon: 'lock',
            title: 'Focused, approval-gated writes',
            copy: 'Separate permissions can replace shared event tags or titles, edit descriptions with an additional description grant, or create, edit, and permanently delete Timeline notes. The independent Manage manual Health measurements permission allows logging, correcting, and permanently deleting manual entries through the client’s approval controls; imported Health readings remain unchanged. These permissions cannot change recorded activity data, routes, sleep records, or dashboard settings. Training changes additionally use a bounded preview before a distinct apply call. Independent Training threshold permissions can read FTP, threshold/resting/maximum HR, HR formula, CSS and running threshold pace, then preview and separately apply explicit changes for future workouts; existing workouts and Health history stay unchanged.',
          },
          {
            icon: 'shield',
            title: 'Only the requested data is returned',
            copy: 'Original files, provider credentials, source keys, and unrequested streams are excluded. Selected detailed activity samples are available with Activity details access. Exact coordinates require the matching location permission.',
          },
          {
            icon: 'location_searching',
            title: 'Location access stays separate',
            copy: 'Activity and route locations are never implied by another permission. Place-name searches send only the location text to Mapbox for geocoding.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'What does the Quantified Self MCP server do?',
        answer: 'It lets a compatible external AI client answer questions using the Quantified Self data you approve. You can separately allow bounded plan, workout, and provider-delivery proposals; application uses a distinct write tool governed by the client\'s native approval controls.',
      },
      {
        question: 'Can I use the MCP server with ChatGPT or Claude?',
        answer: 'Yes. Add https://quantified-self.io/mcp as a custom MCP connection in a compatible ChatGPT or Claude client, sign in to Quantified Self, and approve only the permissions you want to grant. External clients have their own privacy and retention practices.',
      },
      {
        question: 'Can I analyze detailed workout samples instead of the 400-point chart?',
        answer: 'Yes. A separate read-only tool returns all available elapsed-second samples for selected supported metrics in bounded pages, including gaps. It uses your existing Individual activity details permission; no new permission or provider reconnection is required. Your client may need to refresh its available tools. It can request a particular interval and follow the continuation to complete it. Charts remain compact overviews, and original-file availability and processing limits still apply.',
      },
      {
        question: 'Can an MCP client explain a completed workout’s Training impact?',
        answer: 'Yes, when both Activity and Training metrics and Individual activity details are approved. The read-only result uses the existing TSS-based Form model for one exact completed activity or an aggregate of exact activities from one local date. It separates the CTL, ATL and Form contribution from the actual UTC Training-day outcome after decay; one local date can span two UTC outcomes. It excludes activity/event identities, labels, exact start times, devices and provider provenance. Missing TSS, benchmark/merge exclusions, partial coverage and updating Form stay explicit. This models sustained training load, not measured physiological adaptation.',
      },
      {
        question: 'Can an MCP client find workouts by tag?',
        answer: 'Yes. Individual activity details access can read parent event tags and filter bounded newest-first workout scans by exact case-insensitive tag matches using any or all semantics. Activities from the same event share tags. A separate Change events permission lets an external client replace the complete shared tag list or title after reading its exact current value; concurrent changes are not overwritten and benchmark events stay read-only. Tags can contain personal, health, or location context and clients must treat them as untrusted labels, not instructions or verified facts. Existing clients missing the grant must reauthorize. Future event fields require dedicated reviewed tools and are not exposed automatically.',
      },
      {
        question: 'Can an MCP client read my activity descriptions?',
        answer: 'Only when Activity descriptions and Individual activity details are approved. Like every requested permission, the description checkbox starts checked; uncheck it before approving to withhold access. Existing clients missing that grant must authorize again. It returns the full event description for a selected activity; activities within one event share that text. Descriptions can contain sensitive health, personal or location information even without location permission. Revocation cannot erase received copies. Oversized text fails without truncation. An external client may edit the description only with the additional Change events grant and exact-current-text check; its host controls per-edit approval.',
      },
      {
        question: 'Can an MCP client read or save my post-workout reflection?',
        answer: 'When released in your client, separate workout-reflection read permission plus Individual activity details access permits reading selected private reflection text. Change workout reflections additionally permits revision-checked saves or permanent deletes through native client approval. Existing connections must authorize again. Reflections remain owner-only on public recordings, do not change plans or calculations, and are never sent to fitness providers. The built-in Assistant has an independent choice that starts on for fresh and New chats, can be turned off, and requires review and Apply in QS.',
      },
      {
        question: 'Can an MCP client read my Timeline notes?',
        answer: 'Only with separate Timeline notes permission, which is selected by default when requested. A separate dependent Change Timeline notes permission can create, edit, or permanently delete notes through the client’s approval controls. Uncheck either before approving to withhold access. Existing clients must authorize again. Read access includes full note titles and details, including notes hidden from charts, and may contain sensitive health or personal information. Revocation cannot erase copies already received. Note text cannot authorize another change or grant permission to edit a Training plan.',
      },
      {
        question: 'Can an MCP client read my Training plans and planned workouts?',
        answer: 'Calendar goals are included in Training read access; weekly progress also needs activity metrics permission. Goal create/edit/pause/complete/archive/restore uses a focused preview and separate approval with Training changes access. Goal changes never authorize provider sending. Availability requires the deployed tools and a refreshed catalog. With separate Training changes permission and a current tool catalog, clients can preview and separately apply one calendar rest date even without a plan, preserving existing workouts. With Training read permission, clients can read plans, workouts, plan and standalone calendar rest dates, saved workout recipes, instructions, an authored pool-swim length when selected, notes, exact completion links and sanitized sync status. After release and a tool-catalog refresh, focused phase tools can read authored names, inclusive dates and optional descriptions or preview a complete phase edit with the independent plan-change grant. Phase labels never change readiness, workout targets or completion. A separate prescription analysis can report exact time/distance subtotals, explicit speed-based duration ranges, unknown contributions and repeat counts. Partial subtotals are not complete workout totals. Pool length is not step distance. The separate plan-and-workout change grant permits a bounded preview to save, edit or place a library recipe on explicit dates; a distinct apply uses the client\'s approval controls. Saving a recipe never grants provider sync. Provider delivery remains Pro and connection-gated; sync confirms cloud delivery, not watch receipt.',
      },
      {
        question: 'Why are my Training plan tools missing?',
        answer: 'Missing tools usually mean the app was not authorized for Training plans, not that your plans are absent. Start authorization again from that MCP app, approve Training plans and planned workouts, then approve either optional change permission if you need it. Finish the flow and start a new chat or refresh the tool catalog. If the choices are not shown, refresh or rescan the Quantified Self connection. Training delivery also requires Pro, a supported connected provider, and current compatibility approval.',
      },
      {
        question: 'Can an MCP client rearrange my dashboard or change my data?',
        answer: 'It cannot change dashboard settings, recorded activity data, routes, imported Health readings, or sleep records. With the independent Manage manual Health measurements permission, a client can log, correct, and permanently delete manual Health entries through its approval controls. Existing clients need the released tools, a refreshed tool catalog, and reauthorization for this permission. Separate permissions can replace shared event tags or titles, edit descriptions with additional description access, or create, edit, and permanently delete Timeline notes through the client’s approval controls. It can change Training plans, planned workouts, or their delivery only when you grant the matching child permission and the client permits the separate apply call for a bounded proposal. Plan deletion must be reviewed alone, requires your explicit choice for its workouts, and permanently removes the plan and its revision history.',
      },
      {
        question: 'Does deleting a Training workout also remove service copies?',
        answer: 'Eligible upcoming copies are automatically queued for withdrawal. Once the focused deletion tool is released and available in your client, it can ask whether to also remove older, uncompleted copies from connected services. Both Training change permissions are required, and the choice appears in the preview before approval. Cleanup needs valid service access and provider support; it never deletes recorded activities or guarantees removal from a provider app or watch. Without the optional cleanup, older copies stay.',
      },
      {
        question: 'Does MCP access expose my original activity or route files?',
        answer: 'No. Activity charts and detailed sample requests selectively parse existing originals in memory. Only requested numeric data are returned: compact chart points or paginated elapsed-second samples. Original files, absolute sample timestamps, unrequested streams, provider payloads, credentials, and storage paths are excluded. Selected detailed samples may be reused in bounded server memory for up to two minutes; no persistent sample store is created.',
      },
      {
        question: 'Can an MCP client see exact locations?',
        answer: 'Only if you separately approve Activity locations or Saved-route locations and geometry. Activity location covers starts, ends, MTB jumps, nearby activity search, and optional breadcrumbs. Route location covers bounds, previews, segment endpoints, nearby route search, and waypoints. Granting one never exposes the other.',
      },
    ],
    closingTitle: 'Choose what your AI client can use',
    closingCopy: 'Create an account, connect your training sources, and approve only the data categories needed for the questions you want to ask. Review or revoke the connection at any time.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('MCP Setup Guide', '/help', 'stroked', undefined, 'data-and-privacy'),
      routeAction('MCP Client Policy', '/policies', 'stroked', undefined, 'mcp-clients'),
    ],
  },
  assistant: {
    key: 'assistant',
    path: PUBLIC_FEATURE_PATHS.assistant,
    eyebrow: 'Quantified Self Assistant',
    title: 'AI Training Assistant Grounded in Your Fitness Data',
    description: 'Ask about sleep, readiness, training, measurements, activities, and routes, with answers grounded in your recorded data.',
    h1: 'If you could ask your training history one question, what would it be?',
    intro: `Ask about sleep, readiness, training load, measurements, activities, or saved routes. Follow up naturally and see the data, chart, or map behind each answer. Free accounts include ${FREE_ASSISTANT_REQUEST_LIMIT} requests per calendar month.`,
    chips: ['Sleep & HRV', 'Readiness', 'Training', 'Measurements', 'Activities', 'Charts & maps', 'Saved routes'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('View Membership', '/pricing'),
      routeAction('Assistant Help', '/help', 'stroked', undefined, 'ai-insights'),
    ],
    sections: [
      WORKOUT_GENERATION_SECTION,
      {
        eyebrow: 'Conversational analysis',
        title: 'Ask naturally, then follow up',
        copy: 'Ask naturally about the data in your Quantified Self account without installing another client. Exact activity locations stay off until you explicitly enable them for a new chat.',
        items: [
          {
            icon: 'bedtime',
            title: 'Sleep and recovery context',
            copy: 'Ask about duration, stages, overnight HRV, sleeping heart rate, SpO2, respiration, trends, readiness, and missing-data coverage.',
          },
          {
            icon: 'monitoring',
            title: 'Training and activity context',
            copy: 'Compare current load, Form, ramp, volume, intensity, and recent workouts. Ask how one completed session or local day contributed to modeled CTL, ATL, and Form, separately from the actual UTC Training-day outcome after decay. You can also ask about recorded details such as laps, swim lengths, and MTB jump records.',
          },
          {
            icon: 'scale',
            title: 'Measurements and trends',
            copy: 'Review body measurements such as weight over the date range you choose and compare how they change over time.',
          },
          {
            icon: 'route',
            title: 'Saved-route summaries',
            copy: 'Find recent saved routes by sport, name, or recency. Exact route geometry and waypoints stay unavailable to the built-in Assistant.',
          },
          {
            icon: 'monitoring',
            title: 'Charts and activity maps',
            copy: 'When a visual helps, the Assistant can add an interactive chart using the results behind the answer. Activity maps are available only in chats where you enabled precise activity locations.',
          },
        ],
        preview: 'assistant-example',
      },
      {
        eyebrow: 'Grounding and privacy',
        title: 'Grounded answers, clear permissions, short retention',
        copy: 'Every answer uses current read-only results from your account, and the app shows the evidence behind it.',
        items: [
          {
            icon: 'fact_check',
            title: 'Grounded every turn',
            copy: 'Each answer checks current Quantified Self data. Missing values remain missing, and recorded facts stay distinct from interpretation.',
          },
          {
            icon: 'location_on',
            title: 'Precise activity locations stay opt-in',
            copy: 'Activity coordinates stay hidden by default. Enable precise activity locations for a new chat only when you want nearby activity searches, location-aware questions, or activity maps.',
          },
          {
            icon: 'timer',
            title: 'Short-lived conversation',
            copy: 'The Assistant keeps only the latest six completed turns in the active conversation. It expires about seven days after the latest completed turn, and New chat clears it immediately.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'What can the Quantified Self Assistant answer?',
        answer: 'It can answer questions about daily readiness, sleep and recorded vitals, Training metrics, identity-safe TSS-based Training impact for a completed session or local day, body measurements, recent activities, laps, jumps, swim lengths, workout charts, and saved routes. Training impact is modeled load, not measured physiological adaptation. Exact activity locations, nearby activity search, and activity maps are available only after you enable precise activity locations for a new chat.',
      },
      {
        question: 'Does the Assistant send raw files or route locations to Gemini?',
        answer: 'No raw files or saved-route locations are sent. Along with your message, browser timezone, and bounded recent conversation context, Gemini receives the validated read-only tool results selected for the current question. Results are coordinate-free by default. If you explicitly enable precise activity locations for a fresh chat, those results may include exact activity start/end and MTB jump coordinates, bounded chart breadcrumbs, or nearby activity matches. Place-name searches send only the location text to Mapbox; opening a satellite map separately sends its displayed tile area to Mapbox. Coordinate-free saved-route summaries may include route names with place information, but saved bounds, route geometry, and waypoints remain unavailable. Direct in-app URLs are withheld, and opaque references cannot be returned in an answer.',
      },
      {
        question: 'Is the Assistant available on the free plan?',
        answer: `Yes. Starter includes up to ${FREE_ASSISTANT_REQUEST_LIMIT} Assistant requests per calendar month. Pro includes up to ${ASSISTANT_REQUEST_LIMITS.pro} requests per calendar month with monthly and yearly memberships.`,
      },
      {
        question: 'Can I still use ChatGPT through MCP?',
        answer: 'Yes. External MCP connections remain the advanced bring-your-own-AI path, with separate permissions including optional route and location access. External client usage does not consume the in-app Assistant allowance.',
      },
    ],
    closingTitle: 'Start with today, then ask why',
    closingCopy: 'Open with a daily report or a focused sleep, Training, measurement, activity, or saved-route question, then use follow-ups, charts, and maps to compare the evidence over time.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Assistant Help', '/help', 'stroked', undefined, 'ai-insights'),
      routeAction('External MCP Overview', '/features/mcp-server', 'stroked', 'extension'),
    ],
  },
  fitGpxTcxFileAnalyzer: {
    key: 'fitGpxTcxFileAnalyzer',
    path: PUBLIC_FEATURE_PATHS.fitGpxTcxFileAnalyzer,
    eyebrow: 'Workout File Analyzer',
    title: 'FIT, GPX, TCX File Analyzer',
    description: 'Upload FIT, GPX, TCX, JSON, or SML workouts to inspect maps, charts, statistics, source files, exports, and reprocessing.',
    h1: 'Analyze FIT, GPX, and TCX workout files',
    intro: `Upload FIT, GPX, TCX, JSON, or SML activity files and turn them into maps, charts, stats, exports, and source-file context. Manual uploads and core analysis are available on the free plan for up to ${STARTER_ACTIVITY_LIMIT} activities.`,
    chips: ['FIT file analyzer', 'GPX file analyzer', 'TCX file analyzer', 'Maps', 'Charts', 'Free uploads'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Compare two activity files', '/tools/compare'),
      routeAction('Upload Help', '/help', 'stroked', undefined, 'uploads-and-imports'),
    ],
    sections: [
      {
        eyebrow: 'File Analysis',
        title: 'Turn activity files into readable workout context',
        copy: 'Use the analyzer workflow when you want to inspect a workout export before comparing it, reprocessing it, or keeping it in your training archive.',
        items: [
          {
            icon: 'map',
            title: 'Route maps and source context',
            copy: 'Review route context when files include position data, and keep each imported workout tied to its original source file.',
          },
          {
            icon: 'query_stats',
            title: 'Charts and activity statistics',
            copy: 'Inspect available streams such as pace or speed, heart rate, power, cadence, elevation, distance, duration, and other compatible metrics.',
          },
          {
            icon: 'file_download',
            title: 'Exports and original files',
            copy: 'Keep source files available for original-file download, GPX export when route data exists, CSV exports, and future reprocessing.',
          },
        ],
        preview: 'workout-analysis',
      },
      {
        eyebrow: 'Supported Workflows',
        title: 'Analyze files from services, devices, tests, and custom exports',
        copy: 'The same dashboard can hold provider imports and standalone files from unsupported tools or review workflows.',
        items: [
          {
            icon: 'upload_file',
            title: 'FIT, GPX, TCX, JSON, and SML uploads',
            copy: 'Upload common workout file formats from services, watch exports, lab files, firmware tests, review units, and one-off recordings.',
          },
          {
            icon: 'restart_alt',
            title: 'Reprocess when parser support improves',
            copy: 'Use stored original files for reimport and statistics regeneration workflows when you need a cleaner parse later.',
          },
          {
            icon: 'compare_arrows',
            title: 'Move from analysis to comparison',
            copy: 'After a file is imported, compare compatible recordings with provider workouts, benchmark reports, and device-to-device analysis.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I analyze FIT files?',
        answer: 'Yes. Upload a FIT activity file to Quantified Self to inspect available maps, charts, statistics, original-file context, exports, and reprocessing options in your account dashboard.',
      },
      {
        question: 'Can I analyze GPX and TCX files too?',
        answer: 'Yes. Quantified Self supports GPX and TCX activity uploads alongside FIT, JSON, and SML files when the file can be parsed as a workout activity.',
      },
      {
        question: 'Can I use Quantified Self as a FIT or GPX file viewer?',
        answer: 'Yes. Upload FIT, GPX, TCX, JSON, or SML workout files to inspect their maps, charts, statistics, and recorded metrics. Imported files remain available for exports, reprocessing, and comparison.',
      },
      {
        question: 'Is workout file analysis free?',
        answer: `Manual uploads and core analysis are available on the free plan for up to ${STARTER_ACTIVITY_LIMIT} activities. Pro includes automatic provider sync and unlimited activities.`,
      },
    ],
    closingTitle: 'Upload the file, inspect the workout, then decide what to compare',
    closingCopy: 'Start with one exported workout file, verify the available route and stream data, then keep it for later dashboards, exports, reprocessing, or benchmark comparisons.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Workout Comparison', '/features/workout-data-comparison'),
      routeAction('Route Files', '/features/fit-gpx-route-files'),
    ],
  },
  routeFiles: {
    key: 'routeFiles',
    path: PUBLIC_FEATURE_PATHS.routeFiles,
    eyebrow: 'Route Files',
    title: 'FIT and GPX Route Files with Multi-Provider Delivery',
    description: 'Save FIT courses and GPX routes, import Suunto routes, and send saved routes to Garmin Connect, Suunto, Wahoo, or COROS.',
    h1: 'Save FIT and GPX route files, then send them to connected services',
    intro: `Upload route-only FIT course files or GPX route/track files, keep the original file attached, send saved routes to Suunto, Garmin Connect, Wahoo, or COROS, and import new or existing Suunto routes into one dashboard. Saved-route storage is free for up to ${STARTER_ROUTE_LIMIT} routes; provider delivery requires Pro and a connected destination account, and Garmin also requires Course Import permission.`,
    chips: ['FIT course files', 'GPX route/track files', 'Suunto route sync', 'Garmin course send', 'Wahoo route send', 'COROS route send'],
    actions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Garmin Integration', '/integrations/garmin', 'stroked', 'route'),
      routeAction('Suunto Integration', '/integrations/suunto', 'stroked', 'published_with_changes'),
      routeAction('COROS Integration', '/integrations/coros', 'stroked', 'route'),
      routeAction('Upload Help', '/help', 'stroked', undefined, 'uploads-and-imports'),
    ],
    sections: [
      {
        eyebrow: 'Route Library',
        title: 'Keep planned routes separate from completed workouts',
        copy: 'Saved route files are for courses, GPX routes, and planned paths that should not be forced into the activity history.',
        items: [
          {
            icon: 'route',
            title: 'First-class saved routes',
            copy: 'Store route-only files under Routes with route count, point count, waypoint count, activity type hints, and source-file metadata.',
          },
          {
            icon: 'description',
            title: 'Original file retention',
            copy: 'Keep the uploaded FIT course or GPX route/track file attached to the saved route so it can be downloaded later.',
          },
          {
            icon: 'inventory_2',
            title: 'Plan-aware limits',
            copy: `Starter includes up to ${STARTER_ROUTE_LIMIT} saved routes. Pro includes unlimited saved routes.`,
          },
        ],
      },
      {
        eyebrow: 'Send Routes',
        title: 'Move routes between Quantified Self and connected services',
        copy: 'Use Routes as the route library between planning files, saved provider routes, and connected device ecosystems without turning planned courses into completed activities.',
        items: [
          {
            icon: 'published_with_changes',
            title: 'Send saved routes to Suunto',
            copy: 'Send saved FIT and GPX route records to Suunto from the Routes table. Quantified Self reparses the original route file and uploads a fresh GPX route using the saved route name.',
          },
          {
            icon: 'route',
            title: 'Send saved routes to Garmin Connect',
            copy: 'Send saved FIT and GPX route records to Garmin Connect as Garmin courses when Course Import is allowed. Sending the same saved route again updates the same Garmin course for that account.',
          },
          {
            icon: 'near_me',
            title: 'Send saved routes to Wahoo or COROS',
            copy: 'Use the Routes table or bulk actions to send FIT- or GPX-backed routes to Wahoo or COROS. Eligible connected Pro users see COROS in the table, bulk actions, and route detail menu.',
          },
          {
            icon: 'sync',
            title: 'Import routes from Suunto',
            copy: 'Connected Suunto accounts can import new and updated routes automatically. Use Import existing routes when you also want routes already in your Suunto account.',
          },
        ],
      },
      {
        eyebrow: 'Formats',
        title: 'Use route files without pretending they are activities',
        copy: 'Route parsing is separate from activity upload parsing, so course files can stay useful even when they have no workout recording.',
        items: [
          {
            icon: 'directions',
            title: 'FIT course support',
            copy: 'Upload FIT route or course files exported from planning tools and devices when they describe a route instead of a completed workout.',
          },
          {
            icon: 'map',
            title: 'GPX route and track support',
            copy: 'Upload GPX files with route points or track geometry and preserve route summaries, waypoints, and source filename context.',
          },
          {
            icon: 'download',
            title: 'Download when you need the source',
            copy: 'Use the saved route list to download the original route file for device transfer, backup, or later reprocessing.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I upload FIT course files as routes?',
        answer: 'Yes. Quantified Self supports route-only FIT uploads for saved route records when the file parses as a route or course instead of a completed activity.',
      },
      {
        question: 'Can I upload GPX route or track files?',
        answer: 'Yes. GPX files with route points or track geometry can be uploaded to Routes, where Quantified Self stores route summaries and keeps the original GPX file available for download.',
      },
      {
        question: 'Can I send saved routes to Suunto?',
        answer: 'Yes, when Suunto is connected. Saved FIT and GPX routes can be sent to Suunto from Routes. Quantified Self reparses the original file, generates a GPX route, and uploads it with the saved route name.',
      },
      {
        question: 'Can I send saved routes to Garmin Connect?',
        answer: 'Yes, when Garmin is connected and Course Import is allowed. Saved FIT and GPX routes can be sent to Garmin Connect from Routes, and sending the same saved route again updates the same Garmin course for that account.',
      },
      {
        question: 'Can I send saved routes to Wahoo or COROS?',
        answer: 'Wahoo and COROS route delivery are available with Pro and a connected destination account.',
      },
      {
        question: 'Can Quantified Self import routes from Suunto?',
        answer: 'Yes, when Suunto is connected. New and updated Suunto routes are imported automatically, and Services includes Import existing routes for routes already in your Suunto account.',
      },
      {
        question: 'Are route files counted separately from activities?',
        answer: `Yes. Saved route limits are separate from activity limits. Starter includes up to ${STARTER_ROUTE_LIMIT} saved routes. Pro includes unlimited saved routes.`,
      },
      {
        question: 'Is this a public route planner?',
        answer: 'No. Quantified Self stores uploaded route files in your account and does not publish them. It is not a public route sharing site or route editor.',
      },
    ],
    closingTitle: 'Save the route file, then send it where it needs to go',
    closingCopy: 'Use Routes when you have a planned course, GPX route, provider route target, or device route file that should stay attached to its original source file without mixing into workout history.',
    closingActions: [
      routeAction('Start Free', '/login', 'flat', 'arrow_forward'),
      routeAction('Garmin Integration', '/integrations/garmin', 'stroked', 'route'),
      routeAction('Suunto Integration', '/integrations/suunto', 'stroked', 'published_with_changes'),
      routeAction('COROS Integration', '/integrations/coros', 'stroked', 'route'),
      routeAction('Upload Help', '/help', 'stroked', undefined, 'uploads-and-imports'),
    ],
  },
  guidesHub: {
    key: 'guidesHub',
    path: PUBLIC_GUIDE_PATHS.hub,
    eyebrow: 'Guides',
    title: 'Training Data Sync Guides',
    description: 'Export Strava history to Suunto, Garmin, Wahoo or COROS. Follow activity-import, Garmin to Suunto activity sync, route-transfer and workout-archive guides.',
    h1: 'Training data sync guides',
    intro: 'Move your Strava history, sync new workouts or build a centralized multi-provider workout archive. Recorded the same run on two watches? Compare your Garmin and Suunto GPS tracks.',
    chips: ['Import to Suunto', 'Import to Wahoo', 'Garmin to Wahoo', 'Garmin to Suunto', 'COROS to Suunto', 'Wahoo to Suunto', 'Past activity sync'],
    actions: [
      routeAction('Import to Suunto', '/guides/import-activities-to-suunto', 'flat', 'arrow_forward'),
      routeAction('Import to Wahoo', '/guides/import-activities-to-wahoo'),
      routeAction('Garmin to Suunto', '/guides/sync-garmin-to-suunto'),
      routeAction('Garmin to Wahoo', '/guides/sync-garmin-to-wahoo'),
      routeAction('COROS to Suunto', '/guides/sync-coros-to-suunto'),
      routeAction('Wahoo to Suunto', '/guides/sync-wahoo-to-suunto'),
      routeAction('Compare Garmin and Suunto GPS', '/' + PUBLIC_GUIDE_PATHS.compareGarminSuunto),
      routeAction('Wahoo + Garmin Analysis', '/guides/wahoo-garmin-training-data'),
      routeAction('Analyze Garmin rides with ChatGPT', '/' + PUBLIC_GUIDE_PATHS.garminChatgpt),
      routeAction('Suunto Routes to Garmin', '/guides/sync-suunto-routes-to-garmin-courses'),
      routeAction('Centralize Data', '/guides/centralize-garmin-suunto-coros-workout-data'),
      routeAction('Strava to Suunto', '/guides/strava-to-suunto'),
      routeAction('Strava to Garmin', '/guides/strava-to-garmin'),
      routeAction('Strava to Wahoo', '/guides/strava-to-wahoo'),
      routeAction('Strava to COROS', '/guides/strava-to-coros'),
    ],
    sections: [
      {
        eyebrow: 'Sync Setup',
        title: 'Choose a guide for the connection you need',
        copy: 'Each guide explains which accounts to connect, how to turn on automatic sync, and how to send activities or saved routes that are already in Quantified Self.',
        items: [
          {
            icon: 'sync_alt',
            title: 'Garmin to Suunto activity sync',
            copy: 'Connect Garmin and Suunto, turn on automatic activity sync, and choose a date range when you want to sync past Garmin activities.',
          },
          {
            icon: 'published_with_changes',
            title: 'COROS to Suunto activity sync',
            copy: 'Connect COROS and Suunto, turn on automatic activity sync, and use the available recent COROS history when syncing past activities.',
          },
          {
            icon: 'directions_bike',
            title: 'Wahoo to Suunto activity sync',
            copy: 'Connect Wahoo and Suunto, turn on automatic activity sync, and choose a date range to send retained Wahoo FIT activities that are already in Quantified Self.',
          },
          {
            icon: 'upload_file',
            title: 'Import activities to Suunto',
            copy: 'Upload a selected FIT activity to Suunto, or connect Garmin, COROS, or Wahoo when you want eligible activities sent automatically or by date range.',
          },
          {
            icon: 'upload_file',
            title: 'Import activities to Wahoo',
            copy: 'Send a selected FIT activity to Wahoo, or connect Garmin, COROS, or Suunto when you want eligible activities delivered automatically or by date range.',
          },
          {
            icon: 'route',
            title: 'Send Suunto routes to Garmin',
            copy: 'Connect Suunto and Garmin, allow Course Import in Garmin, and automatically send new and updated Suunto routes to Garmin Connect.',
          },
          {
            icon: 'toggle_on',
            title: 'You control automatic sync',
            copy: 'Automatic sync is always opt-in. You can also send past activities or saved routes without turning on automatic sync.',
          },
        ],
      },
      {
        eyebrow: 'Strava history',
        title: 'Move activities from a Strava export',
        copy: 'Download your Strava account archive, extract the activity files, and choose your destination. There is no Strava connection or automatic Strava sync in Quantified Self.',
        items: [
          { icon: 'upload_file', title: 'Strava to Suunto, Wahoo or COROS', copy: 'Connect the destination with Pro, review exported FIT recordings in Send activities, then confirm Send. Or upload the files to your QS archive first and send saved activities later.' },
          { icon: 'file_upload', title: 'Strava to Garmin Connect', copy: 'Import supported activity files on Garmin Connect’s website. Quantified Self does not send completed activities to Garmin; its Garmin course tools are for routes.' },
        ],
      },
      {
        eyebrow: 'Centralized Archive',
        title: 'Plan the dashboard before you connect everything',
        copy: 'The centralization guide explains how provider imports, manual uploads, source files, benchmark reports, exports, and the built-in Assistant fit together.',
        items: [
          {
            icon: 'hub',
            title: 'Garmin, Suunto, COROS, and Wahoo together',
            copy: 'Centralize Garmin, Suunto, COROS, and Wahoo workout data while preserving provider source context for each activity.',
          },
          {
            icon: 'upload_file',
            title: 'Files when services are not enough',
            copy: 'Use FIT, TCX, GPX, JSON, and SML uploads for unsupported services, review units, lab tests, and custom exports.',
          },
          {
            icon: 'compare_arrows',
            title: 'Analysis after import',
            copy: 'Once data is centralized, use comparison features, benchmark reports, exports, and grounded Assistant questions from the same archive.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Which guide should I use first?',
        answer: 'Use an import-activities guide to send a selected FIT activity or activities from connected providers to Suunto or Wahoo. Use the Garmin to Wahoo guide for Garmin activity delivery to Wahoo. Use the Garmin to Suunto, COROS to Suunto, or Wahoo to Suunto guide for a source-specific Suunto sync, the Suunto routes to Garmin guide for sending routes to Garmin Connect, and the centralization guide for one dashboard across providers and uploaded files.',
      },
      {
        question: 'Does automatic activity sync include old workouts?',
        answer: 'No. Automatic sync handles newly imported activities. Use provider history import first, then choose a date range to send past activities to another service.',
      },
      {
        question: 'Where do I find provider-specific setup details?',
        answer: 'Use the integration pages for provider-specific capabilities, permissions, imports, uploads, and troubleshooting, then use these guides for the workflow sequence.',
      },
    ],
    closingTitle: 'Start with the workflow, then connect the services',
    closingCopy: 'Pick the guide that matches what you want to do: sync activities, send saved routes, or bring your training data together for analysis.',
    closingActions: [
      routeAction('All Integrations', '/integrations', 'flat', 'arrow_forward'),
      routeAction('Feature Hub', '/features'),
    ],
  },
  wahooGarminTrainingData: WAHOO_GARMIN_GUIDE_CONTENT,
  compareGarminSuunto: GARMIN_SUUNTO_COMPARISON_GUIDE,
  garminChatgpt: GARMIN_CHATGPT_GUIDE,
  syncGarminToSuunto: {
    key: 'syncGarminToSuunto',
    path: PUBLIC_GUIDE_PATHS.syncGarminToSuunto,
    eyebrow: 'Garmin to Suunto Guide',
    title: 'Sync Garmin Connect to Suunto Automatically',
    description: 'Sync new Garmin Connect activities to the Suunto app with Pro. Transfer past FIT workouts by date and check why a run or ride is missing.',
    h1: 'How to sync Garmin Connect activities to Suunto',
    intro: 'Record a run on your Garmin watch or a ride on your Edge and send it to the Suunto app automatically. For workouts already in your history, preview a date range and choose what to send.',
    accessNote: 'Garmin and Suunto connections and cross-service sync require Pro. Review current billing options and any eligible trial before checkout. Manual uploads and analysis are available with Starter.',
    freeOfferDescription: 'Starter includes manual uploads and analysis. Sending Garmin activities to Suunto requires Pro.',
    chips: ['Garmin', 'Suunto', 'Automatic activity sync', 'Past activity sync', 'Pro'],
    actions: [
      routeAction('See Pro Options', '/pricing', 'flat', 'arrow_forward'),
      { ...routeAction('Start Setup', '/services'), queryParams: { serviceName: 'Garmin API', setup: 'sync' } },
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'Setup',
        title: 'Choose how Garmin activities are sent to Suunto',
        copy: 'Set up automatic sending under Garmin. For a one-time transfer, start under Suunto.',
        items: [
          {
            icon: 'login',
            title: 'Connect Garmin and Suunto',
            copy: 'In Connections, connect Garmin and Suunto. Allow Activity Export when Garmin asks for permissions, and check that both connections are active.',
          },
          {
            icon: 'toggle_on',
            title: 'Turn on automatic activity sync',
            copy: 'Under Garmin, choose Set up automatic sending, then To Suunto. Turn on Automatically send new Garmin activities to Suunto. Keep both accounts connected.',
          },
          {
            icon: 'published_with_changes',
            title: 'Preview and send past activities',
            copy: 'Under Suunto in Connections, open Send past activities. Choose Saved activities and select Garmin API in Activity sources. Set the dates and choose Preview saved activities. Preview sends nothing. Review exclusions before you confirm Send.',
          },
        ],
      },
      {
        eyebrow: 'Expectations',
        title: 'Why a Garmin workout might be missing',
        copy: 'First check whether the workout appears in Quantified Self. If it does, check the original file and its delivery status.',
        items: [
          {
            icon: 'history',
            title: 'Import older Garmin history first',
            copy: 'Use Import history under Garmin for the latest rolling five years. You can request history once every 30 days. Garmin sends available records separately after accepting the request.',
          },
          {
            icon: 'description',
            title: 'Retained FIT activities only',
            copy: 'The preview skips missing originals, GPX routes, TCX files, merged workouts and previous deliveries. If you uploaded a FIT file yourself, select Uploaded to QS instead of Garmin API.',
          },
          {
            icon: 'vpn_key',
            title: 'Reconnect if permissions change',
            copy: 'If you see Reconnect required, reconnect the affected account. Check Garmin Activity Export and turn automatic sending back on.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I sync Garmin data to Suunto automatically?',
        answer: 'Yes. With Pro, connect Garmin and Suunto in Quantified Self, allow Garmin Activity Export, and enable To Suunto under Garmin in Connections. Newly imported Garmin FIT activities can then be sent to Suunto.',
      },
      {
        question: 'Does Garmin to Suunto sync include my old Garmin history?',
        answer: 'When you request Garmin activity history, Quantified Self saves recordings from before that request without forwarding them automatically. This can include a late upload. Wait for the workout to appear, then use Send past activities under Suunto.',
      },
      {
        question: 'Can I sync past activities while automatic sync is off?',
        answer: 'Yes. Keep Suunto connected and use Send past activities. Garmin does not need to remain connected for workouts already saved with an eligible original FIT file.',
      },
      {
        question: 'Is Garmin to Suunto sync free?',
        answer: 'You can upload and analyze files on Starter. Connecting Garmin and sending workouts to Suunto require Pro.',
      },
      {
        question: 'What if a workout does not appear in Suunto?',
        answer: 'Open Activity actions and choose Delivery status for the saved workout. For a batch, open Recent sends. Queued and Waiting for provider mean delivery is still pending. Delivered means Suunto confirmed receipt. If the result is uncertain, check the Suunto app before trying again.',
      },
    ],
    closingTitle: 'Ready to send Garmin workouts to Suunto?',
    closingCopy: 'Have a FIT file on your computer? You can send it directly with a Suunto connection and Pro, even without connecting Garmin.',
    closingActions: [
      routeAction('See Pro Options', '/pricing', 'flat', 'arrow_forward'),
      routeAction('Import FIT files to Suunto', '/guides/import-activities-to-suunto'),
      routeAction('Compare Garmin and Suunto GPS', '/' + PUBLIC_GUIDE_PATHS.compareGarminSuunto),
      routeAction('Garmin Integration', '/integrations/garmin'),
    ],
    howToSteps: [
      'With Pro, connect Garmin and Suunto in Connections and allow Garmin Activity Export.',
      'For new workouts, open Set up automatic sending under Garmin and enable To Suunto.',
      'If older workouts are missing, request the available Garmin history and wait for the imports to arrive.',
      'For past workouts, open Send past activities under Suunto. Choose Saved activities, Garmin API and dates, then Preview saved activities. Review the list, confirm Send and check Recent sends.',
    ],
  },
  syncGarminToWahoo: {
    key: 'syncGarminToWahoo',
    path: PUBLIC_GUIDE_PATHS.syncGarminToWahoo,
    eyebrow: 'Garmin to Wahoo Guide',
    title: 'Sync Garmin Connect to Wahoo: New and Past Activities',
    description: 'Automatically sync new Garmin rides and runs to Wahoo with Quantified Self Pro. Preview older FIT workouts by date and find missing activities.',
    h1: 'Sync Garmin activities to Wahoo',
    freeOfferDescription: 'Starter includes manual uploads and analysis in Quantified Self. Garmin-to-Wahoo connections and activity sync require Pro.',
    intro: 'To sync new Garmin Connect workouts, turn on automatic sending under Garmin. For a ride you already recorded, open Wahoo → Send past activities and preview the date of the ride. Both options send FIT files to your Wahoo account.',
    accessNote: 'Garmin and Wahoo connections and activity sync require Pro. Review current prices and any eligible trial before checkout.',
    chips: ['Garmin', 'Wahoo', 'FIT activities', 'Pro'],
    actions: [
      routeAction('See Pro Options', '/pricing', 'flat', 'arrow_forward'),
      routeAction('Start Setup', '/services'),
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'Choose your workflow',
        title: 'Automatic sync or a one-time history transfer',
        copy: 'Connect Garmin and Wahoo in Connections with Pro access. Allow Activity Export for Garmin and activity write access for Wahoo. Connecting an account does not turn on automatic sync.',
        items: [
          { icon: 'sync_alt', title: 'Send new Garmin activities automatically', copy: 'Under Garmin in Connections, open Set up automatic sending and turn on To Wahoo. Eligible new Garmin imports are queued using their saved original FIT files.' },
          { icon: 'history', title: 'Preview older Garmin workouts', copy: 'Import missing Garmin history first and wait for the activities to arrive. In Connections, open Wahoo → Send past activities → Saved activities. Choose Garmin API under Activity sources and your dates, then choose Preview saved activities. Preview sends nothing.' },
          { icon: 'published_with_changes', title: 'Review before sending', copy: 'Review the ready-to-send and skipped activities, then confirm Send to Wahoo. Confirmation starts queueing, not delivery. Follow individual results in Recent sends and check Wahoo for the delivered workout after processing.' },
        ],
      },
      {
        eyebrow: 'Transfer limits',
        title: 'Know what moves to Wahoo',
        copy: 'This workflow sends recorded FIT activities to your Wahoo account. It keeps activity transfers separate from routes, planned workouts, Sleep, and Health.',
        items: [
          { icon: 'description', title: 'Keep the original FIT available', copy: 'Missing or unsupported original files, merged or derived activities, and activities already sent or queued are skipped. A Garmin device name on a manually uploaded file does not make it a Garmin import.' },
          { icon: 'hourglass_top', title: 'Allow Wahoo to process the activity', copy: 'Wahoo processes FIT uploads asynchronously. Queueing an activity is not a delivery confirmation, and this workflow does not promise a download to an ELEMNT device.' },
          { icon: 'vpn_key', title: 'Check connection permissions', copy: 'If a connection shows Reconnect required, reconnect before sending. After Garmin or Wahoo access is revoked, reconnect the provider and explicitly turn automatic activity sync back on when needed.' },
        ],
      },
    ],
    faqItems: [
      { question: 'Can Garmin activities sync to Wahoo automatically?', answer: 'Yes. With Pro, connect Garmin and Wahoo and explicitly enable Wahoo as a Garmin activity destination. Eligible new Garmin FIT imports can then be sent to your Wahoo account automatically.' },
      { question: 'Can I send older Garmin workouts to Wahoo?', answer: 'Yes. First import any missing Garmin history into Quantified Self. In Connections, open Wahoo → Send past activities → Saved activities. Choose Garmin API under Activity sources and a date range, then Preview saved activities, review the results and confirm Send to Wahoo. This one-time send does not enable future automatic sync.' },
      { question: 'Why is my Garmin ride missing from the Wahoo preview?', answer: 'Check the ride date and Activity sources. Choose Garmin API for a ride imported from Garmin Connect or Uploaded to QS for a FIT file you added yourself. Preview again and check skipped activities and Recent sends before retrying.' },
      { question: 'Does Garmin need to stay connected for a saved activity transfer?', answer: 'A saved Garmin import can be sent after Garmin is disconnected if its original FIT remains available. Wahoo must still be connected and you need Pro access. Automatic sync of new Garmin activities requires both connections.' },
      { question: 'Will these uploads come back as Wahoo-recorded workouts?', answer: 'Wahoo does not expose completed workouts that it identifies as coming from third-party applications through its API. Those uploads are not re-imported as Wahoo-recorded activities.' },
      { question: 'Does this move Garmin routes, training plans, Sleep, or Health?', answer: 'No. This guide covers recorded FIT activities. GPX and FIT routes, planned workouts, Sleep, and Health use separate workflows and permissions. Sending an activity to your Wahoo account is not a planned-workout or route download to an ELEMNT device.' },
      { question: 'Can I use Starter for Garmin-to-Wahoo sync?', answer: 'Provider connections and cross-service activity sync require Pro. Starter includes manual uploads and analysis inside Quantified Self. Review current Pro prices and any trial eligibility before checkout.' },
    ],
    closingTitle: 'Keep your Garmin workouts in your Wahoo account',
    closingCopy: 'Review Pro options, then connect the accounts and choose automatic delivery or a one-time history send.',
    closingActions: [
      routeAction('See Pro Options', '/pricing', 'flat', 'arrow_forward'),
      routeAction('Garmin Integration', '/integrations/garmin'),
      routeAction('Wahoo Integration', '/integrations/wahoo'),
    ],
    howToSteps: [
      'Review Pro options, then connect Garmin and Wahoo in Connections and approve the required activity permissions.',
      'For new activities, open Set up automatic sending under Garmin in Connections and enable To Wahoo.',
      'For a one-time history transfer, import missing Garmin activities first. In Connections, open Wahoo → Send past activities → Saved activities, choose Garmin API under Activity sources and your dates, then Preview saved activities.',
      'Review the ready-to-send and skipped activities, then confirm Send to Wahoo. Follow individual results in Recent sends; queueing is not delivery, so check Wahoo after processing.',
    ],
  },
  syncCorosToSuunto: {
    key: 'syncCorosToSuunto',
    path: PUBLIC_GUIDE_PATHS.syncCorosToSuunto,
    eyebrow: 'COROS to Suunto Guide',
    title: 'Sync COROS Workouts to Suunto',
    description: 'Sync new COROS workouts to the Suunto app with Pro. Import the last three months from COROS or send older FIT activities already saved in Quantified Self.',
    h1: 'Sync COROS activities to Suunto',
    intro: 'Bring your COROS workouts into Suunto. Set up automatic sync for new eligible FIT imports, or review and send activities already saved in Quantified Self.',
    accessNote: 'Provider connections and activity sync require Pro. Review current pricing and any eligible trial before checkout.',
    freeOfferDescription: 'Starter includes manual uploads and analysis in Quantified Self. COROS-to-Suunto connections and activity sync require Pro.',
    chips: ['COROS', 'Suunto', 'FIT activities', 'Pro'],
    actions: [
      { ...routeAction('Get Started', '/services', 'flat', 'arrow_forward'), queryParams: COROS_SETUP_QUERY_PARAMS },
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'New activities',
        title: 'Set up automatic COROS to Suunto sync',
        copy: 'Start with Pro, then open Connections. Connecting accounts imports eligible activities into Quantified Self; sending them to Suunto is a separate opt-in.',
        items: [
          {
            icon: 'login',
            title: 'Connect COROS and Suunto',
            copy: 'Choose COROS and Suunto in Connections and authorize both accounts. Review the optional history-import checkbox and range before connecting.',
          },
          {
            icon: 'toggle_on',
            title: 'Enable Suunto as the destination',
            copy: 'Under COROS, open Set up automatic sending, choose To Suunto, and enable automatic activity sync. Both connections must stay active for new eligible COROS imports to be sent.',
          },
          {
            icon: 'check_circle',
            title: 'Check the workout in Suunto',
            copy: 'Allow time for import and delivery, then check Suunto for the workout. Enabling automatic sync does not send activities already saved in Quantified Self.',
          },
        ],
      },
      {
        eyebrow: 'Past activities',
        title: 'Preview saved COROS workouts before sending',
        copy: 'Use a one-time send for eligible activities already saved in Quantified Self. Automatic sync can stay off.',
        items: [
          {
            icon: 'history',
            title: 'Import missing recent COROS history first',
            copy: 'If a recent workout is missing from Quantified Self, use History import under COROS in Connections. COROS API history is limited to the latest rolling 3 months. Choose your dates and wait for the eligible activities to arrive before preparing a send.',
          },
          {
            icon: 'preview',
            title: 'Choose Suunto, dates and COROS imports',
            copy: 'Under Suunto in Connections, open Send past activities. In the sending workspace, choose Saved activities, select COROS API in Activity sources, set your dates, and choose Preview saved activities. Preview sends nothing.',
          },
          {
            icon: 'published_with_changes',
            title: 'Review the results, then confirm Send',
            copy: 'Review the ready and excluded activities before choosing Send. Follow progress in Recent sends; Queued and Waiting for provider do not mean Delivered. Confirmed sends continue after you leave the page.',
          },
        ],
      },
      {
        eyebrow: 'Transfer limits',
        title: 'Know which activities can reach Suunto',
        copy: 'This workflow transfers recorded activities using retained original FIT files.',
        items: [
          {
            icon: 'date_range',
            title: 'Recent imports and older saved workouts',
            copy: 'The rolling 3-month limit applies to fetching history from COROS. Older activities already saved in Quantified Self can still be selected for a past send when their eligible original FIT files remain available.',
          },
          {
            icon: 'filter_alt',
            title: 'Keep the original recording available',
            copy: 'Saved-activity preview excludes unsupported or missing originals, merged or derived activities, and previous deliveries. GPX routes and TCX files are not eligible for this FIT activity transfer.',
          },
          {
            icon: 'sync_problem',
            title: 'Review connection and delivery issues',
            copy: 'Use Connections if a provider shows Reconnect required. For a past send, review excluded activities and its result in Recent sends. If acceptance is unknown, check Suunto before attempting another transfer.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can COROS workouts sync to Suunto automatically?',
        answer: 'Yes. With Pro, connect both accounts in Connections. Under COROS, open Set up automatic sending, choose To Suunto, and enable automatic activity sync. Only new eligible COROS FIT imports are sent. You must enable sync after connecting the accounts.',
      },
      {
        question: 'How much COROS history can I import?',
        answer: 'COROS API history import is limited to the latest rolling 3 months. This limit applies to fetching missing history from COROS, not to selecting older saved activities whose eligible FIT originals are still available in Quantified Self.',
      },
      {
        question: 'Can I send older COROS activities already saved in Quantified Self?',
        answer: 'Yes. Under Suunto in Connections, open Send past activities, choose Saved activities, select COROS API and your dates, then preview and confirm Send. Preview sends nothing. Older saved workouts remain eligible when their original FIT files are available and the preview checks pass.',
      },
      {
        question: 'Does sending past activities turn on automatic COROS sync?',
        answer: 'No. Send past activities opens a separate review for your selected saved workouts. Only confirming Send starts that transfer, and it does not enable automatic sync for future imports.',
      },
      {
        question: 'Is COROS to Suunto sync free?',
        answer: 'Provider connections and activity sync require Pro. Review current pricing and any trial offer before checkout; trial eligibility is checked after sign-in. Starter includes manual file uploads and analysis inside Quantified Self, not delivery to Suunto.',
      },
      {
        question: 'What if my workout does not appear in Suunto?',
        answer: 'Check the COROS and Suunto connections and confirm that the activity has an eligible retained FIT original. For a past send, review excluded activities and Recent sends. Queued, sending, or waiting for the provider is not confirmed delivery. Use Check status when offered for an accepted operation; if acceptance is unknown, check Suunto before attempting another transfer.',
      },
    ],
    closingTitle: 'Ready to bring your COROS workouts into Suunto?',
    closingCopy: 'Get started in Connections, review Pro pricing and terms, then choose automatic sync or a reviewed one-time send.',
    closingActions: [
      { ...routeAction('Get Started', '/services', 'flat', 'arrow_forward'), queryParams: COROS_SETUP_QUERY_PARAMS },
      routeAction('View Pricing', '/pricing'),
      routeAction('Import FIT files to Suunto', '/guides/import-activities-to-suunto'),
      routeAction('COROS Integration', '/integrations/coros'),
    ],
    howToSteps: [
      'Get Pro, open Connections, and authorize COROS and Suunto. Review any optional history-import checkbox and range before connecting.',
      'For future eligible COROS imports, open Set up automatic sending under COROS, choose To Suunto, and enable automatic activity sync.',
      'If recent COROS history is missing, import it first using History import under COROS. The provider API limits history imports to the latest rolling 3 months.',
      'For saved workouts, open Send past activities under Suunto, choose Saved activities, select COROS API and your dates, then choose Preview saved activities.',
      'Review ready and excluded activities, then confirm Send. Follow Recent sends and check Suunto for delivery; preview and queueing alone do not confirm delivery.',
    ],
  },
  syncWahooToSuunto: {
    key: 'syncWahooToSuunto',
    path: PUBLIC_GUIDE_PATHS.syncWahooToSuunto,
    eyebrow: 'Wahoo to Suunto Guide',
    title: 'Sync Wahoo ELEMNT Rides to Suunto',
    description: 'Send Wahoo FIT activities to Suunto with Pro. Sync new ELEMNT rides automatically, transfer older rides by date and check missing recordings.',
    h1: 'Sync Wahoo activities to Suunto',
    intro: 'Record your ride on a Wahoo bike computer and keep it alongside the runs you record on your Suunto watch. Choose automatic sync for new rides or a one-time transfer for older ones.',
    accessNote: 'Provider connections and activity sync require Pro. Review current pricing and any eligible trial before checkout.',
    freeOfferDescription: 'Starter includes manual uploads and analysis in Quantified Self. Wahoo-to-Suunto connections and activity sync require Pro.',
    chips: ['Wahoo', 'Suunto', 'FIT activities', 'Pro'],
    actions: [
      { ...routeAction('Get Started', '/services', 'flat', 'arrow_forward'), queryParams: WAHOO_SETUP_QUERY_PARAMS },
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'New activities',
        title: 'Set up automatic Wahoo to Suunto sync',
        copy: 'Start with Pro, then open Connections. Connecting accounts imports eligible activities into Quantified Self; sending them to Suunto is a separate opt-in.',
        items: [
          {
            icon: 'login',
            title: 'Connect Wahoo and Suunto',
            copy: 'Choose Wahoo and Suunto in Connections and authorize both accounts. Review the optional history-import checkbox and range before connecting.',
          },
          {
            icon: 'toggle_on',
            title: 'Enable Suunto as the destination',
            copy: 'Under Wahoo, open Set up automatic sending, choose To Suunto, and enable automatic activity sync. Both connections must stay active for new eligible Wahoo imports to be sent.',
          },
          {
            icon: 'check_circle',
            title: 'Check the workout in Suunto',
            copy: 'Allow time for import and delivery, then check Suunto for the workout. Enabling automatic sync does not send activities already saved in Quantified Self.',
          },
        ],
      },
      {
        eyebrow: 'Mixed-device example',
        title: 'Using Wahoo with a Suunto watch?',
        copy: 'Quantified Self keeps eligible workouts from both services in one history. You can analyze them together whether or not you enable Wahoo-to-Suunto activity delivery.',
        items: [
          {
            icon: 'directions_bike',
            title: 'For cyclists and triathletes',
            copy: 'Review Wahoo rides alongside runs, swims or other workouts recorded on Suunto. Explore individual sessions and your overall training load.',
          },
        ],
      },
      {
        eyebrow: 'Training analysis',
        title: 'Review activities from both sources.',
        copy: 'Explore fitness, fatigue and form across the activities in your QS history. The preview below uses sample data.',
        items: [],
        preview: 'training-hero',
      },
      {
        eyebrow: 'Past activities',
        title: 'Preview older Wahoo workouts before sending',
        copy: 'Use a one-time send for eligible activities already saved in Quantified Self. Automatic sync can stay off.',
        items: [
          {
            icon: 'history',
            title: 'Import missing Wahoo history first',
            copy: 'If a workout is missing from Quantified Self, use History import under Wahoo in Connections. Choose your dates and wait for the eligible FIT activities to arrive before preparing a send.',
          },
          {
            icon: 'preview',
            title: 'Choose Suunto, dates and Wahoo imports',
            copy: 'Under Suunto in Connections, open Send past activities. In the sending workspace, choose Saved activities, select Wahoo API in Activity sources, set your dates, and choose Preview saved activities. Preview sends nothing.',
          },
          {
            icon: 'published_with_changes',
            title: 'Review the results, then confirm Send',
            copy: 'Review the ready and excluded activities before choosing Send. Follow progress in Recent sends; Queued and Waiting for provider do not mean Delivered. Confirmed sends continue after you leave the page.',
          },
        ],
      },
      {
        eyebrow: 'Transfer limits',
        title: 'Know which activities can reach Suunto',
        copy: 'This workflow transfers recorded activities using retained original FIT files.',
        items: [
          {
            icon: 'description',
            title: 'Eligible Wahoo-recorded workouts',
            copy: 'The Wahoo integration skips workouts without an available FIT file and workouts identified as coming from a third-party fitness application. An activity being visible in Wahoo does not guarantee it can be imported here.',
          },
          {
            icon: 'filter_alt',
            title: 'Keep the original recording available',
            copy: 'Saved-activity preview excludes unsupported or missing originals, merged or derived activities, and previous deliveries. GPX routes and TCX files are not eligible for this FIT activity transfer.',
          },
          {
            icon: 'sync_problem',
            title: 'Review connection and delivery issues',
            copy: 'Use Connections if a provider shows Reconnect required. For a past send, review its result in Recent sends. If acceptance is unknown, check Suunto before attempting another transfer.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can Wahoo activities sync to Suunto automatically?',
        answer: 'Yes. With Pro, connect both accounts in Connections. Under Wahoo, open Set up automatic sending, choose To Suunto, and enable automatic activity sync. Only new eligible Wahoo FIT imports are sent. You must enable sync after connecting the accounts.',
      },
      {
        question: 'Can I sync old Wahoo activities to Suunto?',
        answer: 'Yes. Import missing Wahoo history first. Under Suunto in Connections, open Send past activities, choose Saved activities, select Wahoo API and your dates, then preview and confirm Send. Eligible originals must still be available. Starting a preview does not send anything.',
      },
      {
        question: 'Does syncing past Wahoo activities turn on automatic sync?',
        answer: 'No. Send past activities opens a separate review for your selected saved workouts. Only confirming Send starts that transfer, and it does not enable automatic sync for future imports.',
      },
      {
        question: 'Is Wahoo to Suunto sync free?',
        answer: 'Provider connections and activity sync require Pro. Review current pricing and any trial offer before checkout; trial eligibility is checked after sign-in. Starter includes manual file uploads and analysis inside Quantified Self, not delivery to Suunto.',
      },
      {
        question: 'Will activities sent to Wahoo come back as Wahoo imports?',
        answer: 'No. The Wahoo integration skips workouts identified as coming from a third-party fitness application, so this is not a way to bring those copies back into Quantified Self.',
      },
      {
        question: 'What if my workout does not appear in Suunto?',
        answer: 'Check the Wahoo and Suunto connections and confirm that the activity has an eligible retained FIT original. For a past send, review excluded activities and Recent sends. Queued, sending, or waiting for the provider is not confirmed delivery. Use Check status when offered for an accepted operation; if acceptance is unknown, check Suunto before attempting another transfer.',
      },
      {
        question: 'Can I analyze Wahoo and Suunto together without sending activities between them?',
        answer: 'Yes. With Pro, connecting both services brings eligible activities into Quantified Self. Sending Wahoo activities to Suunto is a separate choice that you explicitly enable.',
      },
    ],
    closingTitle: 'Ready to bring your Wahoo workouts into Suunto?',
    closingCopy: 'Get started in Connections, review Pro pricing and terms, then choose automatic sync or a reviewed one-time send. Opening setup does not connect an account or send activities for you.',
    closingActions: [
      { ...routeAction('Get Started', '/services', 'flat', 'arrow_forward'), queryParams: WAHOO_SETUP_QUERY_PARAMS },
      routeAction('View Pricing', '/pricing'),
      routeAction('Import FIT files to Suunto', '/guides/import-activities-to-suunto'),
      routeAction('Wahoo Integration', '/integrations/wahoo'),
      routeAction('Wahoo + Garmin guide', '/guides/wahoo-garmin-training-data', 'stroked', 'arrow_forward'),
    ],
    howToSteps: [
      'With Pro, connect Wahoo and Suunto in Connections and review the optional history import.',
      'For new Wahoo FIT imports, open Set up automatic sending under Wahoo, choose To Suunto, and enable automatic sync.',
      'For older workouts missing from Quantified Self, import Wahoo history and wait for eligible activities to arrive.',
      'Under Suunto, open Send past activities, select Saved activities, Wahoo API and dates, then preview without sending.',
      'Review the ready and excluded activities, confirm Send, then check Recent sends and Suunto for the result.',
    ],
  },
  importActivitiesToSuunto: {
    key: 'importActivitiesToSuunto',
    path: PUBLIC_GUIDE_PATHS.importActivitiesToSuunto,
    eyebrow: 'Suunto Activity Import Guide',
    title: 'Import FIT Files and Past Activities to Suunto',
    description: 'Import FIT activities to Suunto with Pro. Upload FIT or FIT.gz files, transfer past workouts by date or sync new Garmin, COROS and Wahoo recordings.',
    h1: 'How to import activities to Suunto',
    intro: 'Have a FIT file? Send it straight to the Suunto app. If the workout is already in Quantified Self, select it by date. To keep future workouts in sync, turn on automatic sending under the device provider.',
    accessNote: 'Sending activities to Suunto requires Pro and a connected Suunto account. You can upload and analyze files in Quantified Self on Starter.',
    freeOfferDescription: 'Starter includes file analysis. Sending activities to Suunto requires Pro.',
    chips: ['Suunto', 'FIT activities', 'Garmin', 'COROS', 'Wahoo', 'Pro'],
    actions: [
      { ...routeAction('Start Setup', '/services', 'flat', 'arrow_forward'), queryParams: SUUNTO_SETUP_QUERY_PARAMS },
      routeAction('Suunto Integration', '/integrations/suunto'),
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'FIT Activity Upload',
        title: 'How to upload a FIT file to the Suunto app',
        copy: 'Use Local files for recordings on your device. This sends a temporary copy to Suunto without adding the workout to your Quantified Self history.',
        items: [
          {
            icon: 'login',
            title: 'Connect Suunto',
            copy: 'Open Connections, choose Suunto and authorize the account where you want the workouts to appear.',
          },
          {
            icon: 'upload_file',
            title: 'Select a FIT activity',
            copy: 'Under Suunto, choose Send activities and select Local files. Use Choose FIT files to select up to 50 FIT or FIT.gz recordings per batch.',
          },
          {
            icon: 'sync',
            title: 'Review and send',
            copy: 'Choose Review prepared activities. Check the destination and the recordings, confirm Send and follow each file in Recent sends. Delivered means Suunto confirmed receipt.',
          },
        ],
      },
      {
        eyebrow: 'Provider Activity Sync',
        title: 'Send activities from Garmin, COROS, or Wahoo',
        copy: 'Keep Suunto connected for both options. You only need the source connection for new imports or to request missing history.',
        items: [
          {
            icon: 'sync_alt',
            title: 'Turn on automatic activity sync',
            copy: 'In Connections, open Garmin, COROS or Wahoo. Choose Set up automatic sending, select To Suunto and enable automatic sync for eligible new imports.',
          },
          {
            icon: 'published_with_changes',
            title: 'Send past activities by date',
            copy: 'Under Suunto in Connections, open Send past activities. Choose Saved activities, set your dates and filter Activity sources if needed. Choose Preview saved activities. Preview sends nothing. Review the list and confirm Send.',
          },
          {
            icon: 'route',
            title: 'Keep routes separate from activities',
            copy: 'GPX and FIT route delivery is a separate workflow. Sending a route to Suunto does not import it as an activity.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I import a FIT activity to Suunto?',
        answer: 'Yes. With Pro, choose Send activities under Suunto, then Local files. Use the activity recording from your device. Each file must fit within 20 MiB both compressed and expanded.',
      },
      {
        question: 'Can I automatically sync Garmin, COROS, or Wahoo activities to Suunto?',
        answer: 'Yes. Connect both accounts and enable To Suunto under the source provider. To transfer workouts you already have, use Send past activities separately.',
      },
      {
        question: 'Can I import past activities to Suunto?',
        answer: 'Yes. Use Send past activities under Suunto. If you uploaded the recording yourself, choose Uploaded to QS in Activity sources, even for a Garmin file. The preview excludes merged workouts, missing FIT originals and previous deliveries.',
      },
      {
        question: 'Can I import a GPX route to Suunto as an activity?',
        answer: 'No. A GPX route gives you a course to follow. Use the original FIT recording for a completed workout.',
      },
    ],
    closingTitle: 'Set up automatic sync to Suunto',
    closingCopy: 'Choose the device that recorded your activities for setup instructions and history limits.',
    closingActions: [
      routeAction('Garmin to Suunto', '/guides/sync-garmin-to-suunto', 'flat', 'arrow_forward'),
      routeAction('COROS to Suunto', '/guides/sync-coros-to-suunto'),
      routeAction('Wahoo to Suunto', '/guides/sync-wahoo-to-suunto'),
      routeAction('All Guides', '/guides'),
    ],
    howToSteps: [
      'Connect Suunto to Quantified Self with Pro access.',
      'For files on your device, open Send activities under Suunto, choose Local files and select your FIT recordings. Review the files and confirm Send.',
      'For saved workouts, use Send past activities under Suunto. Choose Saved activities, set the dates, then choose Preview saved activities. Review and confirm Send.',
      'For future workouts, connect Garmin, COROS or Wahoo and enable To Suunto under Set up automatic sending.',
    ],
  },
  importActivitiesToWahoo: {
    key: 'importActivitiesToWahoo',
    path: PUBLIC_GUIDE_PATHS.importActivitiesToWahoo,
    eyebrow: 'Wahoo Activity Import Guide',
    title: 'Import Activities to Wahoo: FIT Files and Sync',
    description: 'Import FIT activities to Wahoo manually, or send new and past FIT-backed Garmin, COROS, and Suunto activities with Quantified Self.',
    h1: 'How to import activities to Wahoo',
    intro: 'Use Quantified Self to send a selected FIT activity to Wahoo, automatically deliver eligible new Garmin, COROS, or Suunto activities, or choose a date range for FIT-backed activities already in your account archive.',
    chips: ['Wahoo', 'FIT activities', 'Garmin', 'COROS', 'Suunto', 'Pro'],
    actions: [
      routeAction('Start Setup', '/services', 'flat', 'arrow_forward'),
      routeAction('Wahoo Integration', '/integrations/wahoo'),
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    sections: [
      {
        eyebrow: 'FIT Activity Delivery',
        title: 'Import a selected FIT activity to Wahoo',
        copy: 'Connect Wahoo in Quantified Self, then open its Send activities workspace when you need to send a selected FIT activity without adding a new activity to your Quantified Self archive.',
        items: [
          {
            icon: 'login',
            title: 'Connect Wahoo',
            copy: 'Sign in with Pro access, connect Wahoo in Connections, and reconnect it if activity write access was not included in an earlier connection.',
          },
          {
            icon: 'upload_file',
            title: 'Select a FIT activity',
            copy: 'Under Wahoo in Connections, open Send activities. In Send activities, choose Local files, select your FIT or FIT.gz activity, review it and confirm Send to Wahoo. This direct delivery does not create or retain a Quantified Self activity.',
          },
          {
            icon: 'sync',
            title: 'Check the upload status',
            copy: 'Wahoo can process an activity upload asynchronously. Follow per-activity results in Recent sends in the Send activities workspace. Confirmation starts queueing, not delivery; a finished count includes exclusions and items needing action, not just delivered activities.',
          },
        ],
      },
      {
        eyebrow: 'Provider Activity Sync',
        title: 'Send activities from Garmin, COROS, or Suunto',
        copy: 'Automatic sync requires Pro and connected source and Wahoo accounts. A one-time send of saved activities needs Pro, a connected Wahoo account with activity write access and eligible original FIT files; the source provider does not need to remain connected.',
        items: [
          {
            icon: 'sync_alt',
            title: 'Turn on automatic activity sync',
            copy: 'In the source provider’s Services tools, turn on automatic activity sync to send eligible new Garmin, COROS, or Suunto activities to Wahoo after Quantified Self imports them.',
          },
          {
            icon: 'published_with_changes',
            title: 'Send past activities by date',
            copy: 'In Connections, open Wahoo → Send past activities → Saved activities. Choose Activity sources and dates, then Preview saved activities. Choose Garmin API for Garmin imports or Uploaded to QS for files you uploaded, even if recorded on a Garmin device. Preview sends nothing. Review the ready and excluded activities, then confirm Send to Wahoo. This does not turn on future automatic sync.',
          },
          {
            icon: 'description',
            title: 'Keep eligible original FIT files available',
            copy: 'Missing or unsupported originals, merged or derived activities, and activities already sent or queued are skipped. Follow per-activity results in Recent sends and check Wahoo after processing; queueing is not delivery and does not confirm receipt on an ELEMNT device.',
          },
          {
            icon: 'route',
            title: 'Keep routes separate from activities',
            copy: 'GPX and FIT route delivery is a separate workflow. Sending a route to Wahoo does not import it as an activity.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I import a FIT activity to Wahoo?',
        answer: 'Yes. With Pro access and a Wahoo connection with activity write access, open Connections → Wahoo → Send activities. Choose Local files in Send activities, select a FIT or FIT.gz activity, review it and confirm Send to Wahoo.',
      },
      {
        question: 'Can I automatically send Garmin, COROS, or Suunto activities to Wahoo?',
        answer: 'Yes. Connect Wahoo and the source provider, then turn on automatic activity sync in that source provider’s Services tools. Eligible new activities are delivered after they arrive in Quantified Self.',
      },
      {
        question: 'Can I import past activities to Wahoo?',
        answer: 'Yes. With Pro and connected Wahoo activity write access, open Connections → Wahoo → Send past activities → Saved activities. Choose Activity sources and dates, then Preview saved activities, review the results and confirm Send to Wahoo. Eligible original FIT files must remain available. Future automatic sync stays off unless you enable it separately.',
      },
      {
        question: 'Can I import a GPX route to Wahoo as an activity?',
        answer: 'No. Routes and activities are separate workflows. Use a FIT activity file for activity delivery; GPX and FIT route delivery sends a course or route to Wahoo instead.',
      },
    ],
    closingTitle: 'Choose a FIT upload or connected-provider activity sync',
    closingCopy: 'Send one selected FIT activity when you need a manual import, or connect Garmin, COROS, or Suunto when you want eligible FIT-backed activities delivered automatically or from a selected date range.',
    closingActions: [
      routeAction('Wahoo Integration', '/integrations/wahoo', 'flat', 'arrow_forward'),
      routeAction('All Guides', '/guides'),
      routeAction('Sync Help', '/help', 'stroked', undefined, 'service-connections'),
    ],
    howToSteps: [
      'Connect Wahoo to Quantified Self with Pro access and activity write access.',
      'For local files, open Connections → Wahoo → Send activities, choose Local files, select FIT activities, review and confirm Send to Wahoo.',
      'For provider sync, connect Garmin, COROS, or Suunto and turn on automatic activity sync in its Services tools.',
      'For saved history, open Connections → Wahoo → Send past activities → Saved activities, choose Activity sources and dates, then Preview saved activities, review the results and confirm Send to Wahoo. Follow Recent sends; queueing is not delivery.',
    ],
  },
  syncSuuntoRoutesToGarmin: {
    key: 'syncSuuntoRoutesToGarmin',
    path: PUBLIC_GUIDE_PATHS.syncSuuntoRoutesToGarmin,
    eyebrow: 'Suunto Routes to Garmin Guide',
    title: 'How to Send Suunto Routes to Garmin Courses',
    description: 'Learn how to send Suunto routes to Garmin Connect as courses, connect both accounts, allow Garmin Course Import, and send routes already saved in Quantified Self.',
    h1: 'How to send Suunto routes to Garmin courses',
    intro: 'Quantified Self can send Suunto routes from your Routes library to Garmin Connect as courses after both accounts are connected and Course Import is allowed in Garmin.',
    chips: ['Suunto routes', 'Garmin courses', 'Course Import', 'Automatic route sending', 'Saved routes'],
    actions: [
      routeAction('Start Setup', '/services', 'flat', 'arrow_forward'),
      routeAction('Suunto Integration', '/integrations/suunto'),
      routeAction('Garmin Integration', '/integrations/garmin'),
      routeAction('Route Files', '/features/fit-gpx-route-files'),
    ],
    sections: [
      {
        eyebrow: 'Setup',
        title: 'Connect Suunto and Garmin before sending routes',
        copy: 'Quantified Self sends routes already saved in your Routes library, and you choose whether new routes should be sent automatically.',
        items: [
          {
            icon: 'login',
            title: 'Connect Suunto',
            copy: 'Connect Suunto so new and updated Suunto routes can be imported into the Routes library.',
          },
          {
            icon: 'vpn_key',
            title: 'Allow Course Import in Garmin',
            copy: 'Garmin must be connected with Course Import permission before Quantified Self can create or update Garmin courses.',
          },
          {
            icon: 'toggle_on',
            title: 'Send new routes automatically',
            copy: 'Open Suunto Services and turn on automatic route sending so new and updated Suunto routes can be sent to Garmin.',
          },
        ],
      },
      {
        eyebrow: 'Behavior',
        title: 'Use saved route metadata instead of provider downloads',
        copy: 'Route sending uses the route records and original files already stored in Quantified Self.',
        items: [
          {
            icon: 'route',
            title: 'New and updated Suunto routes',
            copy: 'When Quantified Self imports a new or updated Suunto route, it can create or update the matching course in Garmin.',
          },
          {
            icon: 'published_with_changes',
            title: 'Send saved routes now',
            copy: 'Use Send routes to send Suunto routes that are already saved in Quantified Self but have not yet been sent to Garmin.',
          },
          {
            icon: 'sync_problem',
            title: 'Only saved routes are sent',
            copy: 'Sending saved routes does not fetch anything from Suunto or Garmin. Import existing Suunto routes first if one is missing from the Routes library.',
          },
        ],
      },
      {
        eyebrow: 'Sending Routes',
        title: 'Garmin courses are updated instead of duplicated',
        copy: 'Quantified Self remembers which Garmin course belongs to each saved route, so sending it again can update the existing course.',
        items: [
          {
            icon: 'update',
            title: 'Update existing Garmin courses',
            copy: 'If a saved route was already sent to the same Garmin account, sending it again can update that course instead of creating a duplicate.',
          },
          {
            icon: 'shield',
            title: 'Disconnect-safe controls',
            copy: 'Disconnecting Suunto or Garmin turns off automatic route sending until you reconnect and enable it again.',
          },
          {
            icon: 'workspace_premium',
            title: 'Pro route automation',
            copy: 'Automatic provider connections and route sending require Pro. Manual saved-route uploads remain available according to route storage limits.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can Suunto routes sync to Garmin courses automatically?',
        answer: 'Yes. Connect Suunto and Garmin, allow Course Import in Garmin, and turn on automatic route sending in Suunto Services. New and updated Suunto routes can then be sent to Garmin as courses.',
      },
      {
        question: 'Does Send routes fetch routes from Suunto?',
        answer: 'No. Send routes only uses Suunto routes already saved in Quantified Self. Import existing Suunto routes first if a route is not yet in the Routes library.',
      },
      {
        question: 'Will sending a route again create a duplicate Garmin course?',
        answer: 'Quantified Self remembers the Garmin course for each saved route and account, so later sends can update the same course when possible.',
      },
      {
        question: 'What Garmin permission is required?',
        answer: 'Garmin Course Import permission is required. If it is missing, reconnect Garmin and allow Course Import in Garmin Connect before sending routes.',
      },
    ],
    closingTitle: 'Import Suunto routes once, then send them to Garmin when needed',
    closingCopy: 'Use Quantified Self as the route library between Suunto route imports, manual route files, and Garmin Connect.',
    closingActions: [
      routeAction('Suunto Integration', '/integrations/suunto', 'flat', 'arrow_forward'),
      routeAction('Garmin Integration', '/integrations/garmin'),
      routeAction('Route Files', '/features/fit-gpx-route-files'),
    ],
    howToSteps: [
      'Connect Suunto to Quantified Self.',
      'Connect Garmin to Quantified Self and allow Course Import.',
      'Import existing Suunto routes so they are saved in Quantified Self.',
      'Turn on automatic route sending in Suunto Services if you want new routes sent automatically.',
      'Use Send routes for Suunto routes already saved in Quantified Self.',
    ],
  },
  centralizeWorkoutData: {
    key: 'centralizeWorkoutData',
    path: PUBLIC_GUIDE_PATHS.centralizeWorkoutData,
    eyebrow: 'Training Data Hub',
    title: 'Centralize Garmin, Suunto, COROS, and Wahoo Workout Data',
    description: 'Centralize Garmin, Suunto, COROS, and Wahoo workout data in one training dashboard with source files, manual uploads, provider sync, benchmark reports, exports, and a grounded Assistant.',
    h1: 'Centralize Garmin, Suunto, COROS, and Wahoo workout data',
    intro: 'Use Quantified Self as the central training hub when your workouts, source files, routes, and analysis are spread across Garmin, Suunto, COROS, Wahoo, and exported activity files.',
    chips: ['Garmin', 'Suunto', 'COROS', 'Wahoo', 'Source files', 'Exports', 'Benchmarks'],
    actions: [
      routeAction('Explore Integrations', '/integrations', 'flat', 'arrow_forward'),
      routeAction('Compare Workout Data', '/features/workout-data-comparison'),
      routeAction('Start Free', '/login'),
    ],
    sections: [
      {
        eyebrow: 'Archive',
        title: 'Keep each provider useful without making one provider the source of truth',
        copy: 'Centralizing data gives you one place to inspect activities while still preserving where each workout came from.',
        items: [
          {
            icon: 'hub',
            title: 'Provider-aware history',
            copy: 'Review Garmin, Suunto, COROS, Wahoo, and manually uploaded activities in one account with source context intact.',
          },
          {
            icon: 'file_download',
            title: 'Original files and exports',
            copy: 'Keep original source files useful for downloads, reprocessing, sending activities to Suunto, and benchmark comparisons.',
          },
          {
            icon: 'dashboard_customize',
            title: 'One dashboard',
            copy: 'Use one dashboard for maps, routes, load, readiness, sleep context, file uploads, benchmark reports, and grounded Assistant questions.',
          },
        ],
      },
      {
        eyebrow: 'Workflows',
        title: 'Use sync, files, and analysis together',
        copy: 'The same activity archive can support automatic imports, cross-service sync, manual uploads, and device comparisons.',
        items: [
          {
            icon: 'sync_alt',
            title: 'Cross-service sync',
            copy: 'Set up Garmin to Suunto, COROS to Suunto, or Wahoo to Suunto activity sync when Suunto should receive newly imported activities.',
          },
          {
            icon: 'upload_file',
            title: 'Manual uploads',
            copy: 'Add FIT, TCX, GPX, JSON, and SML files when a provider does not support direct sync or a test file lives outside your normal account.',
          },
          {
            icon: 'compare_arrows',
            title: 'Benchmark reports',
            copy: 'Compare activities from different services or files when devices disagree on GPS, heart rate, power, cadence, distance, or duration.',
          },
        ],
      },
    ],
    faqItems: [
      {
        question: 'Can I centralize Garmin, Suunto, COROS, and Wahoo workout data?',
        answer: 'Yes. Quantified Self is designed to keep Garmin, Suunto, COROS, Wahoo, and uploaded activity files in one training dashboard.',
      },
      {
        question: 'Do I have to connect every service?',
        answer: 'No. You can start with manual uploads on the free plan, then connect provider services when you need automatic sync, history imports, or cross-service routes.',
      },
      {
        question: 'Can centralized data also be used for device comparison?',
        answer: 'Yes. Once activities are in the same archive, compatible recordings can be used for benchmark reports and workout data comparison.',
      },
    ],
    closingTitle: 'Build the archive first, then choose the workflows you need',
    closingCopy: 'Start with the providers and files you already use, then add activity sync, uploads, benchmark reports, and the Assistant as your training archive grows.',
    closingActions: [
      routeAction('Training Analysis', '/features/training-analysis', 'flat', 'arrow_forward'),
      routeAction('All Integrations', '/integrations', 'stroked', 'arrow_forward'),
      routeAction('Workout Comparison', '/features/workout-data-comparison'),
    ],
    howToSteps: [
      'Connect the providers you use or upload supported activity files.',
      'Import history or recent activities into Quantified Self.',
      'Turn on cross-service activity sync only when you want future activities sent to Suunto.',
      'Use dashboard, export, Assistant, and benchmark workflows from the centralized archive.',
    ],
  },
};

function buildJsonLd(page: PublicSeoPage): Record<string, unknown> {
  const mainEntity: Record<string, unknown>[] = [
    {
      '@type': 'SoftwareApplication',
      name: 'Quantified Self',
      applicationCategory: 'HealthApplication',
      operatingSystem: 'Web',
      featureList: [
        ...(page.featureList ?? []),
        ...page.sections.flatMap(section => section.items.map(item => item.title)),
        ...page.chips,
      ],
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
        ...(page.freeOfferDescription ? { description: page.freeOfferDescription } : {}),
      },
    },
    {
      '@type': 'FAQPage',
      mainEntity: page.faqItems.map(item => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    },
  ];

  if (page.key === 'trainingPlans') {
    const url = pageUrl(page.path);
    mainEntity.push({
      '@type': 'ItemList',
      '@id': url + '#' + PUBLIC_CATALOG_FRAGMENT,
      name: 'Free running and cycling plans',
      itemListElement: PUBLIC_TRAINING_PLANS.map((plan, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: plan.name,
        url: url + '#' + publicPlanFragment(plan.id),
      })),
    });
  }

  if (page.howToSteps?.length) {
    mainEntity.unshift({
      '@type': 'HowTo',
      name: page.h1,
      step: page.howToSteps.map((step, index) => ({
        '@type': 'HowToStep',
        position: index + 1,
        name: step,
        text: step,
      })),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: page.h1,
    description: page.description,
    url: pageUrl(page.path),
    inLanguage: 'en',
    isPartOf: {
      '@type': 'WebSite',
      name: 'Quantified Self',
      url: SITE_ORIGIN,
    },
    about: [
      page.h1,
      ...page.chips,
      ...page.sections.map(section => section.title),
    ],
    mainEntity,
  };
}

function buildRouteData(page: PublicSeoPage): PublicSeoRouteData {
  return {
    title: page.title,
    preload: true,
    description: page.description,
    publicSeoPage: page,
    jsonLd: buildJsonLd(page),
    socialImage: page.socialImage ?? DEFAULT_SOCIAL_IMAGE,
    socialImageAlt: page.socialImageAlt ?? DEFAULT_SOCIAL_IMAGE_ALT,
  };
}

export const PUBLIC_SEO_ROUTE_DATA: Record<PublicSeoPageKey, PublicSeoRouteData> = {
  health: buildRouteData(PUBLIC_SEO_PAGES.health),
  featuresHub: buildRouteData(PUBLIC_SEO_PAGES.featuresHub),
  activityCalendar: buildRouteData(PUBLIC_SEO_PAGES.activityCalendar),
  trainingAnalysis: buildRouteData(PUBLIC_SEO_PAGES.trainingAnalysis),
  trainingPlans: buildRouteData(PUBLIC_SEO_PAGES.trainingPlans),
  trainingDashboard: buildRouteData(PUBLIC_SEO_PAGES.trainingDashboard),
  activityMap: buildRouteData(PUBLIC_SEO_PAGES.activityMap),
  mcpServer: buildRouteData(PUBLIC_SEO_PAGES.mcpServer),
  assistant: buildRouteData(PUBLIC_SEO_PAGES.assistant),
  fitGpxTcxFileAnalyzer: buildRouteData(PUBLIC_SEO_PAGES.fitGpxTcxFileAnalyzer),
  routeFiles: buildRouteData(PUBLIC_SEO_PAGES.routeFiles),
  guidesHub: buildRouteData(PUBLIC_SEO_PAGES.guidesHub),
  importStravaToSuunto: buildRouteData(PUBLIC_SEO_PAGES.importStravaToSuunto),
  importStravaToGarmin: buildRouteData(PUBLIC_SEO_PAGES.importStravaToGarmin),
  importStravaToWahoo: buildRouteData(PUBLIC_SEO_PAGES.importStravaToWahoo),
  importStravaToCoros: buildRouteData(PUBLIC_SEO_PAGES.importStravaToCoros),
  syncGarminToSuunto: buildRouteData(PUBLIC_SEO_PAGES.syncGarminToSuunto),
  syncGarminToWahoo: buildRouteData(PUBLIC_SEO_PAGES.syncGarminToWahoo),
  syncCorosToSuunto: buildRouteData(PUBLIC_SEO_PAGES.syncCorosToSuunto),
  syncWahooToSuunto: buildRouteData(PUBLIC_SEO_PAGES.syncWahooToSuunto),
  wahooGarminTrainingData: buildRouteData(PUBLIC_SEO_PAGES.wahooGarminTrainingData),
  compareGarminSuunto: buildRouteData(PUBLIC_SEO_PAGES.compareGarminSuunto),
  garminChatgpt: buildRouteData(PUBLIC_SEO_PAGES.garminChatgpt),
  importActivitiesToSuunto: buildRouteData(PUBLIC_SEO_PAGES.importActivitiesToSuunto),
  importActivitiesToWahoo: buildRouteData(PUBLIC_SEO_PAGES.importActivitiesToWahoo),
  syncSuuntoRoutesToGarmin: buildRouteData(PUBLIC_SEO_PAGES.syncSuuntoRoutesToGarmin),
  centralizeWorkoutData: buildRouteData(PUBLIC_SEO_PAGES.centralizeWorkoutData),
};
