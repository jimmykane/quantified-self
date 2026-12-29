export interface PressReference {
  readonly publication: string;
  readonly title: string;
  readonly url: string;
  readonly year?: number;
  readonly description: string;
  readonly logo?: string;
}

export const ANDROID_CENTRAL_COVERAGE: PressReference = {
  publication: 'Android Central',
  title: 'Amazfit vs. Garmin: Which fitness watch offers better value for your money?',
  url: 'https://www.androidcentral.com/wearables/its-very-difficult-to-choose-between-amazfit-and-garmin',
  year: 2025,
  description: 'Nicholas Sutrich describes Quantified Self as the service his publication normally uses to compare smartwatch fitness data.',
  logo: 'assets/logos/press/android-central.svg',
};

export const FIVE_K_RUNNER_COVERAGE: PressReference = {
  publication: 'the5krunner',
  title: 'After Garmin bought TrainingPeaks: Who’s still independent?',
  url: 'https://the5krunner.com/2026/07/24/coach-platforms-still-independent-after-garmin/',
  year: 2026,
  description: 'Includes Quantified Self among independent platforms for athlete analytics, training logs and planning, highlighting its multi-provider dashboard and open-source foundations.',
};

export const FRAG_FITTY_COVERAGE: PressReference = {
  publication: 'Frag Fitty',
  title: 'Open-Source-Fitness-Apps: 13 freie Tracker im Überblick',
  url: 'https://fragfitty.de/artikel/open-source-fitness-apps-self-hosted',
  year: 2026,
  description: 'A German roundup of open-source fitness applications that includes Quantified Self for endurance analysis.',
  logo: 'assets/logos/press/frag-fitty.svg',
};

export const YAHOO_TECH_COVERAGE: PressReference = {
  publication: 'Yahoo Tech',
  title: 'Amazfit could beat Garmin once and for all if not for this problem',
  url: 'https://tech.yahoo.com/wearables/articles/amazfit-could-beat-garmin-once-145300155.html',
  year: 2025,
  description: 'Android Central’s smartwatch comparison, syndicated by Yahoo Tech.',
  logo: 'assets/logos/press/yahoo-tech.svg',
};

export const FEATURED_PRESS_REFERENCES = [
  ANDROID_CENTRAL_COVERAGE,
  FIVE_K_RUNNER_COVERAGE,
  FRAG_FITTY_COVERAGE,
  YAHOO_TECH_COVERAGE,
] as const;

export const ADDITIONAL_PRESS_REFERENCES: readonly PressReference[] = [
  FRAG_FITTY_COVERAGE,
  YAHOO_TECH_COVERAGE,
  {
    publication: 'Montre Cardio GPS',
    title: '9 appli pour le sport et l’outdoor avec une montre GPS comparées',
    url: 'https://www.montre-cardio-gps.fr/9-appli-pour-le-sport-et-loutdoor-avec-une-montre-gps-comparees/',
    year: 2021,
    description: 'Mentions Quantified Self among available endurance and outdoor analysis platforms.',
  },
  {
    publication: 'Correr una Maratón',
    title: 'Suunto 9: Prueba, análisis completo y opinión',
    url: 'https://www.correrunamaraton.com/suunto-9/',
    year: 2021,
    description: 'Reviewer Eduardo Mateos recommends using Quantified Self to compare recordings in the article’s discussion.',
  },
];

export const PRESS_PROVIDER_REFERENCES: readonly PressReference[] = [
  {
    publication: 'COROS',
    title: 'Supported 3rd Party Apps',
    url: 'https://support.coros.com/hc/en-us/articles/360040256531-Supported-3rd-Party-Apps',
    description: 'Lists Quantified Self IO among the supported applications.',
  },
  {
    publication: 'Suunto',
    title: 'Get to Know Suunto Partners',
    url: 'https://us.suunto.com/pages/partners/',
    description: 'Lists Quantified Self in the Suunto partner directory.',
  },
];

export const PRESS_FIELD_REFERENCES: readonly PressReference[] = [
  {
    publication: 'Fastest Known Time',
    title: 'Kungsleden, Sweden — Vojtech Vomacka',
    url: 'https://fastestknowntime.com/fkt/vojtech-vomacka-kungsleden-sweden-2024-08-07',
    year: 2024,
    description: 'The athlete shared nine Quantified Self recordings in his report of an unsupported route.',
  },
  {
    publication: 'Liviu Nastasa',
    title: 'Fun measurements with Polar Vantage V, Suunto Spartan Trainer and Fenix 6X',
    url: 'https://liviunastasa.com/2020/04/12/fun-measurements-with-polar-vantage-v-suunto-spartan-trainer-and-fenix-6x/',
    year: 2020,
    description: 'Uses Quantified Self to compare heart rate recorded by several devices.',
  },
  {
    publication: 'Liviu Nastasa',
    title: 'Polar OH1 vs Polar H10',
    url: 'https://liviunastasa.com/2020/02/22/polar-oh1-vs-polar-h10/',
    year: 2020,
    description: 'Compares the responsiveness of two Polar heart-rate monitors using Quantified Self.',
  },
  {
    publication: 'The Grumpy Hiker',
    title: 'Part 2: Tried Fitbit, mostly fixed Garmin, more stats',
    url: 'https://thegrumpyhiker.com/part-2-tried-fitbit-mostly-fixed-garmin-more-stats/',
    year: 2021,
    description: 'Uses Quantified Self to compare activity recordings from Garmin, Polar and Fitbit.',
  },
];
