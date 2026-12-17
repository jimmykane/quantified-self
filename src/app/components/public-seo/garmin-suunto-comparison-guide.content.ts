import type { PublicSeoPage } from './public-seo-pages.content';
import { PUBLIC_GUIDE_PATHS } from './public-seo-pages.paths';

export const GARMIN_SUUNTO_COMPARISON_GUIDE: PublicSeoPage = {
  key: 'compareGarminSuunto',
  path: PUBLIC_GUIDE_PATHS.compareGarminSuunto,
  eyebrow: 'GPS comparison guide',
  title: 'Compare Garmin and Suunto GPS Tracks',
  description: 'Compare Garmin and Suunto FIT or GPX files from the same run. Overlay GPS tracks, find distance differences and check heart rate when both watches recorded it.',
  h1: 'How to compare Garmin and Suunto GPS tracks',
  intro: 'Your Garmin says 10.02 km and your Suunto says 10.14 km. Where did the extra 120 metres come from? Start with two recordings of the same run and look for the first place the tracks split.',
  accessNote: 'File comparison is included in the free Starter plan. Sign in to upload your recordings. Uploads and new comparisons count toward your activity allowance.',
  chips: ['Garmin', 'Suunto', 'GPX', 'FIT', 'GPS drift'],
  actions: [
    { label: 'Compare files', routerLink: '/tools/compare', variant: 'flat', icon: 'arrow_forward' },
    { label: 'See a sample report', routerLink: '/features/workout-data-comparison', variant: 'stroked' },
  ],
  sections: [
    {
      eyebrow: 'Before you upload',
      title: 'Choose two independent recordings',
      copy: 'Use the file each watch recorded. A Garmin workout synced to Suunto is still a copy of the Garmin recording.',
      items: [
        { icon: 'route', title: 'For a map, check the timestamps', copy: 'Use GPX tracks or FIT activities with positions and overlapping times. A planned course can show the route you meant to follow, but it cannot show where the watch placed you during the run.' },
        { icon: 'favorite', title: 'For heart rate, keep the original files', copy: 'Use the original FIT files if your GPX exports lack heart rate. If both watches used the same chest strap, the readings come from that strap. To compare wrist sensors, use recordings made with each watch’s own sensor.' },
      ],
    },
    {
      eyebrow: 'Reading the result',
      title: 'Find where the distance changes',
      copy: 'In this example, check the start and finish first. A watch that kept recording through the walk home could account for the whole gap.',
      items: [
        { icon: 'schedule', title: 'Check the shared time', copy: 'Use auto-alignment if the recordings started a few seconds apart. Look for a pause on just one watch before comparing pace or heart rate.' },
        { icon: 'map', title: 'Follow each turn', copy: 'Zoom in on a bend. One trace might cut across the corner while the other follows the path. On a straight stretch, look for a trace that zigzags between buildings.' },
        { icon: 'compare_arrows', title: 'Check the reference', copy: 'The reference is the recording you chose for comparison. To decide which track is closer to the path you ran, check a known landmark or a measured section of the course.' },
      ],
    },
  ],
  howToSteps: [
    'Export one timestamped activity from each device for the same workout.',
    'Sign in to Compare files, select both recordings and create the comparison.',
    'In the benchmark report, choose one recording as the reference and the other as the test. Check the time alignment.',
    'Trace the route on the map, then compare distance, elevation and any sensor readings the two recordings share.',
  ],
  faqItems: [
    { question: 'Can I compare a Garmin FIT file with a Suunto GPX track?', answer: 'Yes. Both files need GPS positions with overlapping timestamps for a track comparison. Other measurements depend on what each file contains.' },
    { question: 'Why does the report say No shared GPS data?', answer: 'Check that you exported two recorded activities for the same time window. Indoor workouts can still be compared using shared measurements such as heart rate.' },
    { question: 'Do I have to connect Garmin and Suunto?', answer: 'No. Upload both files directly on Starter. Connecting provider accounts and syncing activities automatically require Pro.' },
  ],
  closingTitle: 'Compare your own run or ride',
  closingCopy: 'Use Compare for two device recordings. If you only need a copy of your Garmin workout in the Suunto app, use the sync guide.',
  closingActions: [
    { label: 'Compare files', routerLink: '/tools/compare', variant: 'flat', icon: 'arrow_forward' },
    { label: 'Sync Garmin to Suunto', routerLink: '/' + PUBLIC_GUIDE_PATHS.syncGarminToSuunto, variant: 'stroked' },
  ],
};
