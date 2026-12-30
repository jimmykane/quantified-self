/** Exact build-output expectations, checked against route content by the Node helper tests. */
export const HOME_PRERENDER_METADATA = {
  title: 'Quantified Self – Garmin, Suunto, COROS & Wahoo Training Dashboard with MCP Access',
  description: 'Bring Garmin, Suunto, COROS and Wahoo workouts into one dashboard. Compare GPS tracks, monitor training load and control what AI tools can read via MCP.',
  h1: 'All your training data. Across your devices. Under your control.',
};

export const PRESS_PRERENDER_METADATA = {
  title: 'Press & Recognition',
  description: 'Explore independent media coverage of Quantified Self, official provider listings, and real-world uses by athletes and device reviewers.',
  h1: 'Quantified Self in the wild',
};

export const GUIDE_PRERENDER_METADATA = {
  '/guides/strava-to-garmin': {
    title: 'Strava to Garmin Connect: Import FIT, TCX or GPX Files',
    description: 'Move a workout from Strava to Garmin Connect for free. Find Export Original, import the file on the web and fix common GPX, ZIP and duplicate errors.',
    h1: 'How to transfer Strava activities to Garmin Connect',
  },
  '/guides/strava-to-coros': {
    title: 'Strava to COROS: Transfer FIT Files and Activity History',
    description: 'Export your Strava workouts and send FIT or FIT.gz files to COROS with Quantified Self Pro. Check which files qualify and verify each transfer.',
    h1: 'How to transfer Strava activities to COROS',
  },
  '/guides/sync-garmin-to-wahoo': {
    title: 'Sync Garmin Connect to Wahoo: New and Past Activities',
    description: 'Automatically sync new Garmin rides and runs to Wahoo with Quantified Self Pro. Preview older FIT workouts by date and find missing activities.',
    h1: 'Sync Garmin activities to Wahoo',
  },
  '/guides/sync-garmin-to-suunto': {
    title: 'Sync Garmin Connect to Suunto Automatically',
    description: 'Sync new Garmin Connect activities to the Suunto app with Pro. Transfer past FIT workouts by date and check why a run or ride is missing.',
    h1: 'How to sync Garmin Connect activities to Suunto',
  },
  '/guides/sync-coros-to-suunto': {
    title: 'Sync COROS Workouts to Suunto',
    description: 'Sync new COROS workouts to the Suunto app with Pro. Import the last three months from COROS or send older FIT activities already saved in Quantified Self.',
    h1: 'Sync COROS activities to Suunto',
  },
  '/guides/sync-wahoo-to-suunto': {
    title: 'Sync Wahoo ELEMNT Rides to Suunto',
    description: 'Send Wahoo FIT activities to Suunto with Pro. Sync new ELEMNT rides automatically, transfer older rides by date and check missing recordings.',
    h1: 'Sync Wahoo activities to Suunto',
  },
  '/guides/import-activities-to-suunto': {
    title: 'Import FIT Files and Past Activities to Suunto',
    description: 'Import FIT activities to Suunto with Pro. Upload FIT or FIT.gz files, transfer past workouts by date or sync new Garmin, COROS and Wahoo recordings.',
    h1: 'How to import activities to Suunto',
  },
  '/guides/compare-garmin-suunto-gps': {
    title: 'Compare Garmin and Suunto GPS Tracks',
    description: 'Compare Garmin and Suunto FIT or GPX files from the same run. Overlay GPS tracks, find distance differences and check heart rate when both watches recorded it.',
    h1: 'How to compare Garmin and Suunto GPS tracks',
  },
};

export const GARMIN_CHATGPT_PRERENDER_METADATA = {
  title: 'How to analyze your Garmin data with ChatGPT',
  h1: 'How to analyze your Garmin data with ChatGPT',
  description: 'Analyze Garmin rides in ChatGPT with Quantified Self. See a real race debrief, compare training blocks, and copy questions to try with your own records.',
};

export const COROS_INTEGRATION_PRERENDER_METADATA = {
  title: 'COROS Activity Sync, History Import, and Routes',
  description: 'Send planned workouts to the COROS training calendar, import recent COROS history, and sync activities and routes with Quantified Self.',
  h1: 'COROS Activity Sync, History Import, and Routes',
};

export const PRICING_PRERENDER_METADATA = {
  title: 'Plans & Pricing',
  description: 'Support the development of Quantified Self. Unlock unlimited activity history and seamless sync for Garmin, Suunto, COROS, and Wahoo while helping keep the project independent.',
  h1: 'Plans & pricing',
};

export const RELEASES_PRERENDER_METADATA = {
  title: 'Release Notes',
  description: 'Stay up to date with the latest features, improvements, and bug fixes in Quantified Self.',
  h1: 'Release Notes',
};

export const ACTIVITY_MAP_PRERENDER_METADATA = {
  title: 'GPS Activity Map & Trip Detection',
  description: 'Explore your GPS workouts on one activity map. Filter by sport or date, follow the route of a single workout, or see where you trained on a trip.',
  h1: 'See all your runs, rides and hikes on one map',
  accessNote: 'My Tracks is included with every membership. Activity limits apply. Automatic provider imports and sync require Pro.',
  freeOfferDescription: 'My Tracks mapping is included with free Starter. Activity limits apply. Automatic provider imports and sync require Pro.',
};

export const TRAINING_PLANS_PRERENDER_METADATA = {
  title: 'Training Plans for Running, Cycling & More',
  description: 'Build or generate structured workouts, create free training plans, and explore opt-in daily AI suggestions with Pro. Review workouts or rest before adding.',
  h1: 'Plan workouts for running, cycling, swimming and more',
};

export const TOOLS_COMPARE_PRERENDER_METADATA = {
  title: 'Compare GPX Files Online | FIT & TCX',
  description: 'Compare two GPX tracks on one map and review distance and elevation. FIT and TCX work too. Sign in with a free account to compare your files.',
  h1: 'Compare GPX files online',
  visibleCopy: [
    'Overlay GPS tracks on one map and compare distance, elevation and other recorded data. Use two or more files from the same run, ride or workout to see where your devices disagree.',
    'File comparison is available on Starter',
    'Create a free account or sign in to upload your recordings. Uploads and new comparisons use your activity allowance.',
    'Show sample comparison',
    'Compare Garmin and Suunto GPS tracks',
    'How to compare two GPX files',
    'Try two devices that recorded the same workout. You can also compare GPX with FIT, TCX, JSON or SML activity files.',
    'Choose two or more recordings',
    'Export an activity file from each device, then select both files in Compare. For a benchmark report, use timestamped recordings with overlapping times.',
    'See where the tracks diverge',
    'Look for GPS drift around a sharp turn or under trees. Check how it affects recorded distance, and compare elevation or heart rate when both files contain those measurements.',
    'Save comparisons for later review',
    'Reopen saved comparisons and benchmark reports, add review notes and keep consistent device colors.',
    'Compare two FIT files from the same ride',
    'Export the ride from your watch and bike computer as FIT files. If both recorded power, overlay the traces to see whether they agree on a climb. You can check heart rate or cadence the same way.',
    'Comparison overview and sample',
  ],
};
