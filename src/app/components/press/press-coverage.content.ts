import {
  PressPublication,
  FIVE_K_RUNNER_PUBLICATION,
  DC_RAINMAKER_PUBLICATION,
  ANDROID_CENTRAL_PUBLICATION,
  FRAG_FITTY_PUBLICATION,
  YAHOO_TECH_PUBLICATION,
  MONTRE_CARDIO_GPS_PUBLICATION,
  YEU_CHAY_BO_PUBLICATION,
  MOOD_CHECKIN_PUBLICATION,
  SPORT_LIFE_PUBLICATION,
} from './press-publications.content';

export interface PressLink {
  readonly title: string;
  readonly url: string;
}

export interface PressReference extends PressLink, PressPublication {
  readonly year?: number;
  readonly description: string;
  readonly kind: string;
  readonly quote?: string;
  readonly credit?: string;
  readonly additionalLinks?: readonly PressLink[];
}

const FIVE_K_RUNNER_COVERAGE: PressReference = {
  ...FIVE_K_RUNNER_PUBLICATION,
  title: 'After Garmin bought TrainingPeaks: Who’s still independent?',
  year: 2026,
  description: 'Includes Quantified Self among independent platforms for training and athlete analytics, highlighting its open-source foundations.',
  kind: 'Article',
};

const DC_RAINMAKER_COVERAGE: PressReference = {
  ...DC_RAINMAKER_PUBLICATION,
  title: 'Handy Tools & Apps',
  description: 'DC Rainmaker links Quantified Self as a tool for comparing GPS tracks across multiple file types.',
  kind: 'Publisher’s tool list',
  quote: '“This free tool allows quick analysis comparison of GPS tracks from multiple file types.”',
};

const ANDROID_CENTRAL_COVERAGE: PressReference = {
  ...ANDROID_CENTRAL_PUBLICATION,
  title: 'Amazfit vs. Garmin: Which fitness watch offers better value for your money?',
  year: 2025,
  description: 'Nicholas Sutrich describes Quantified Self as the service the publication normally uses to compare smartwatch fitness data.',
  kind: 'Article',
  quote: '“the service we typically use to directly compare smartwatch fitness data.”',
  credit: 'Nicholas Sutrich · September 2025',
};

const FRAG_FITTY_COVERAGE: PressReference = {
  ...FRAG_FITTY_PUBLICATION,
  title: 'Open-Source-Fitness-Apps: 13 freie Tracker im Überblick',
  year: 2026,
  description: 'A German roundup of open-source fitness applications that includes Quantified Self for endurance analysis.',
  kind: 'App roundup',
};

const YAHOO_TECH_COVERAGE: PressReference = {
  ...YAHOO_TECH_PUBLICATION,
  title: 'Amazfit could beat Garmin once and for all if not for this problem',
  year: 2025,
  description: 'Android Central’s smartwatch comparison, syndicated by Yahoo Tech.',
  kind: 'Syndication',
};

const MONTRE_CARDIO_GPS_COVERAGE: PressReference = {
  ...MONTRE_CARDIO_GPS_PUBLICATION,
  title: '9 appli pour le sport et l’outdoor avec une montre GPS comparées',
  year: 2021,
  description: 'Mentions Quantified Self among endurance and outdoor analysis platforms.',
  kind: 'Article',
};

const YEU_CHAY_BO_COVERAGE: PressReference = {
  ...YEU_CHAY_BO_PUBLICATION,
  title: 'Fenix 3HR vs. Magene Mover heart-rate comparison',
  year: 2019,
  description: 'Vietnamese running publication recommends Quantified Self for comparing data between GPX files.',
  kind: 'Device testing article',
};

const MOOD_CHECKIN_COVERAGE: PressReference = {
  ...MOOD_CHECKIN_PUBLICATION,
  title: 'Quantified Self: What Tracking Gives You, and What It Quietly Costs',
  year: 2026,
  description: 'Names Quantified Self as a multi-provider training dashboard for long-term athletic history.',
  kind: 'Article',
};

const SPORT_LIFE_COVERAGE: PressReference = {
  ...SPORT_LIFE_PUBLICATION,
  title: 'How to switch from Garmin to COROS, Suunto or Polar and retain your training history',
  year: 2026,
  description: 'Mentions Quantified Self among training-history migration services. The author prefers SyncMyTracks and RunGap.',
  kind: 'Article',
};

export const FEATURED_PRESS_REFERENCES = [
  FIVE_K_RUNNER_COVERAGE,
  DC_RAINMAKER_COVERAGE,
  ANDROID_CENTRAL_COVERAGE,
  FRAG_FITTY_COVERAGE,
] as const;


export const ADDITIONAL_PRESS_REFERENCES: readonly PressReference[] = [
  YAHOO_TECH_COVERAGE,
  MONTRE_CARDIO_GPS_COVERAGE,
  {
    publication: 'Montre Cardio GPS',
    title: 'The future of Suunto: digital transition and Movescount',
    url: 'https://www.youtube.com/watch?v=n6Azl6mSwLw',
    year: 2020,
    description: 'Includes Quantified Self in the published description of sports analysis partner apps.',
    kind: 'Video',
    logo: 'assets/logos/press/montre.jpg',
    logoAppearance: 'symbol',
  },
  YEU_CHAY_BO_COVERAGE,
  MOOD_CHECKIN_COVERAGE,
  SPORT_LIFE_COVERAGE,
];

export const PRESS_FIELD_REFERENCES: readonly PressReference[] = [
  {
    publication: 'Liviu Nastasa',
    title: 'Garmin FR 945 vs Vantage V (take two)',
    url: 'https://liviunastasa.com/2019/09/17/garmin-fr-945-vs-vantage-v-take-two/',
    year: 2019,
    description: 'Uses Quantified Self to directly compare heart-rate results from Garmin and Polar watches.',
    kind: 'Device comparison',
  },
  {
    publication: 'Liviu Nastasa',
    title: 'Fun measurements with Polar Vantage V, Suunto Spartan Trainer and Fenix 6X',
    url: 'https://liviunastasa.com/2020/04/12/fun-measurements-with-polar-vantage-v-suunto-spartan-trainer-and-fenix-6x/',
    year: 2020,
    description: 'Uses Quantified Self to compare heart rate recorded by several devices.',
    kind: 'Device comparison',
  },
  {
    publication: 'Liviu Nastasa',
    title: 'Polar OH1 vs Polar H10',
    url: 'https://liviunastasa.com/2020/02/22/polar-oh1-vs-polar-h10/',
    year: 2020,
    description: 'Compares the responsiveness of two Polar heart-rate monitors using Quantified Self.',
    kind: 'Sensor comparison',
  },
  {
    publication: 'Fastest Known Time',
    title: 'Kungsleden, Sweden — Vojtech Vomacka',
    url: 'https://fastestknowntime.com/fkt/vojtech-vomacka-kungsleden-sweden-2024-08-07',
    year: 2024,
    description: 'The athlete shared nine Quantified Self recordings in his report of an unsupported route.',
    kind: 'Athlete report',
    logo: 'assets/logos/press/fkt-symbol.png',
    logoAppearance: 'symbol',
  },
  {
    publication: 'The Grumpy Hiker',
    title: 'Part 2: Tried Fitbit, mostly fixed Garmin, more stats',
    url: 'https://thegrumpyhiker.com/part-2-tried-fitbit-mostly-fixed-garmin-more-stats/',
    year: 2021,
    description: 'Uses Quantified Self to compare recordings from Garmin, Polar, and Fitbit.',
    kind: 'Device comparison',
  },
  {
    publication: 'Correr una Maratón',
    title: 'Eduardo Mateos recommends Quantified Self',
    url: 'https://www.correrunamaraton.com/suunto-9/#comment-19279',
    description: 'The author of Correr una Maratón repeatedly recommends QS in responses to readers of his device reviews and GPS guides.',
    kind: 'Reviewer’s recommendations',
    logo: 'assets/logos/press/correr.webp',
    logoAppearance: 'color',
    additionalLinks: [
      { title: 'Garmin Connect guide', url: 'https://www.correrunamaraton.com/garmin-connect-guia-completa/#comment-18843' },
      { title: 'GPS, GLONASS, Galileo and BeiDou', url: 'https://www.correrunamaraton.com/gps-glonass-galileo-beidou-que-es-uso/#comment-19090' },
      { title: 'Polar Verity Sense review', url: 'https://www.correrunamaraton.com/polar-verity-sense-analisis-opinion/#comment-20551' },
      { title: 'Suunto 9 Baro Titanium review', url: 'https://www.correrunamaraton.com/suunto-9-baro-titanium-analisis-opinion/#comment-18999' },
    ],
  },
];

export const PRESS_PROVIDER_REFERENCES: readonly PressReference[] = [
  {
    publication: 'COROS',
    title: 'Supported 3rd Party Apps',
    url: 'https://support.coros.com/hc/en-us/articles/360040256531-Supported-3rd-Party-Apps',
    description: 'COROS lists Quantified Self IO among the supported applications.',
    kind: 'Official app directory',
    logo: 'assets/logos/coros.svg',
  },
  {
    publication: 'Suunto',
    title: 'Get to Know Suunto Partners',
    url: 'https://us.suunto.com/pages/partners/',
    description: 'Lists Quantified Self in the Suunto partner directory.',
    kind: 'Official partner directory',
    logo: 'assets/logos/suunto.svg',
  },
];

export const PRESS_DIRECTORY_REFERENCES: readonly PressReference[] = [
  {
    publication: 'SelfTrials',
    title: 'Quantified Self · SelfTrials',
    url: 'https://selftrials.com/tools/open/quantified-self',
    description: 'An independent index of open-source health and personal tracking tools, with links to the app and source code.',
    kind: 'Tool index',
    logo: 'assets/logos/press/selftrials.svg',
    logoAppearance: 'symbol',
  },
  {
    publication: 'Awesome Garmin',
    title: 'Awesome Garmin',
    url: 'https://abordage.dev/awesome/garmin',
    description: 'Lists the project among tools for collecting and visualizing sports-device data.',
    kind: 'Curated directory',
    logo: 'assets/logos/press/abordage.png',
    logoAppearance: 'symbol',
    additionalLinks: [
      { title: 'Awesome Fitness', url: 'https://abordage.dev/awesome/fitness' },
    ],
  },
  {
    publication: 'TypingMind',
    title: 'Analyze Quantified Self Health',
    url: 'https://www.typingmind.com/skills/jimmykane-analyze-quantified-self-health',
    description: 'Lists the published Quantified Self Health skill with a link to the original project.',
    kind: 'AI skill listing',
    logo: 'assets/logos/press/typingmind.avif',
    logoAppearance: 'symbol',
  },
  {
    publication: 'Tracxn',
    title: 'Quantified Self company profile',
    url: 'https://tracxn.com/d/companies/quantified-self/__V2wWvbrn8FUtYo34YlWv0WKDTmA6j2xkWR136o-h0ew',
    description: 'A public company profile linking to the project’s website.',
    kind: 'Company directory',
    logo: 'assets/logos/press/tracxn.svg',
  },
];

export const PRESS_PROJECT_REFERENCES: readonly PressReference[] = [
  {
    publication: 'Paraschou Design',
    title: 'Quantified Self branding and design',
    url: 'https://www.paraschou.design/portfolio/quantified-self/',
    year: 2020,
    description: 'Alexandros Paraschou’s portfolio entry documents work on Quantified Self’s identity, design and web presence.',
    kind: 'Design portfolio',
    logo: 'assets/logos/press/paraschou.svg',
  },
];

export const PRESS_COVERAGE_GROUPS = [
  { id: 'media', label: 'Articles and mentions', filter: 'Media', references: [...FEATURED_PRESS_REFERENCES, ...ADDITIONAL_PRESS_REFERENCES] },
  { id: 'field', label: 'Used in the field', filter: 'Real-world use', references: PRESS_FIELD_REFERENCES },
  { id: 'provider', label: 'Official provider listings', filter: 'Providers', references: PRESS_PROVIDER_REFERENCES },
  { id: 'directory', label: 'Directories', filter: 'Directories', references: PRESS_DIRECTORY_REFERENCES },
  { id: 'project', label: 'Project history', filter: 'Project history', references: PRESS_PROJECT_REFERENCES },
] as const;

export type PressCoverageGroupId = typeof PRESS_COVERAGE_GROUPS[number]['id'];
