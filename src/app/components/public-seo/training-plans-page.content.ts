import type { PublicFeaturePreviewKey } from './public-feature-preview.types';
import { TRAINING_PLANS_ACCESS_NOTE } from './training-plans-access.content';
import { WORKOUT_GENERATION_SECTION } from './workout-generation.content';

/** Concise metadata shared by the public Training Plans route and its structured data. */
export const TRAINING_PLANS_SEO_CONTENT = {
  title: 'Training Plans for Running, Cycling & More',
  description: 'Build or generate structured workouts, create free training plans, and explore opt-in daily AI suggestions with Pro. Review workouts or rest before adding.',
  h1: 'Plan workouts for running, cycling, swimming and more',
  intro: 'Build a dated plan with named phases or start with one standalone workout. Work directly in Quantified Self, keep scheduled work separate from completed activities, and connect other tools only when you choose.',
  accessNote: TRAINING_PLANS_ACCESS_NOTE,
  featureList: [
    'Running, cycling, swimming, walking, hiking, rowing and strength plans included on the free tier',
    'Standalone structured workouts without a plan',
    'AI workout generation using selected recovery, training and Timeline context',
    'Opt-in daily workout or rest suggestions included with Pro',
    'Dated plan calendars with colors, history, and shifting',
    'Custom plan phases with inclusive dates, descriptions, and colors',
    'Planned-workout overlays kept separate from completed activity totals',
  ],
  socialImageAlt: 'Synthetic purple running and cycling training plan calendar with structured workout examples',
  freeOfferDescription: 'Training plans and standalone structured workouts created in Quantified Self',
} as const;

/** Long-form Training Plans sections loaded with the public feature-page content. */
export const TRAINING_PLANS_PAGE_SECTIONS = [
  WORKOUT_GENERATION_SECTION,
  {
    eyebrow: 'Plan or Standalone',
    title: 'Plan with or without a training plan',
    copy: 'A standalone workout is first-class: create it without a plan, then attach it later if your schedule grows. Keep multiple dated plans, with one active at a time for calendar overlays, and leave the others available in Training Plans.',
    items: [
      {
        icon: 'collections_bookmark',
        title: 'Eight free running and cycling plans',
        copy: 'Browse the plan library, inspect weekly training time and workouts, and fit a plan to your event date. Review overlaps before adding a paused copy to your calendar.',
      },
      {
        icon: 'event_available',
        title: 'Standalone when that is all you need',
        copy: 'Schedule one workout by date without creating a plan. Move the same workout into a plan later without replacing its identity.',
      },
      {
        icon: 'calendar_month',
        title: 'Multiple plans, one active calendar',
        copy: 'Create multiple dated plans and keep one active at a time. Active-plan and standalone workouts appear on calendar surfaces; inactive plans remain in Training Plans.',
      },
      {
        icon: 'palette',
        title: 'Dates, colors, skips, shifts, and history',
        copy: 'Give each plan a color, select any date in its range, keep skipped workouts visible, shift the plan dates, and use revision history when a change needs to be restored.',
      },
      {
        icon: 'view_timeline',
        title: 'Name the stages of your plan',
        copy: 'Use Plan actions → Phases to add up to 32 named date ranges, such as Base, Build, Recovery, or Taper. Choose custom names, optional descriptions, and colors. Dates include both endpoints; gaps and single-day phases are allowed, while overlaps are rejected. Confirm any extension of the plan range. Shift dates moves phases with the workouts, and history can restore phase edits.',
      },
    ],
    preview: 'training-plans' satisfies PublicFeaturePreviewKey,
  },
  {
    eyebrow: 'Structured Workouts',
    title: 'Build the workout you mean',
    copy: 'The interval editor supports running, cycling, pool and open-water swimming, walking, hiking, rowing and indoor rowing with date-only scheduling, time, distance, or lap-button-ended steps, fixed repeats, and up to two different absolute or relative heart-rate, power, speed/pace, or cadence targets per step. Relative targets use an explicit saved reference snapshot. Lap-ended steps wait for your button press, without a time or distance limit; Garmin, Suunto, and COROS support this ending for compatible workouts. Wahoo requires a supported numeric ending. The separate strength editor supports ordered named exercises, individual sets with repetitions or timed holds, optional external load in your selected kg or lb unit, and optional rest after each set. Swim and rowing distance steps use metres. Rowing pace is a 500 m split; swim pace follows your /100 m or /100 yd setting. Pool workouts can store an optional physical pool length in metres or yards, separately from step distance; open-water workouts have no pool length.',
    items: [
      {
        icon: 'directions_run',
        title: 'Running sports',
        copy: 'Create Running, Trail Running, and Treadmill workouts with warmup, work, recovery, cooldown, rest, or other steps.',
      },
      {
        icon: 'directions_bike',
        title: 'Cycling sports',
        copy: 'Create Cycling, Mountain Biking, Indoor Cycling, E-Biking, and Hand Cycle workouts using the same structure.',
      },
      {
        icon: 'pool',
        title: 'Pool and open-water swimming',
        copy: 'Create either Swimming or Open Water Swimming workouts with metre-based distance steps or timed steps. Suunto uses the matching Guide activity. Garmin supports compatible target-free pool swims with an optional pool length, while open water uses Garmin Generic after mapping review, not a native swim profile. Generic works only on some devices; native sport tracking and display are not guaranteed, and QS keeps your authored sport. COROS open-water delivery is unavailable. Wahoo supports timed, untargeted pool and open-water swimming with account/device-tested native profiles and interval playback. Distance endings and intensity targets remain unsupported; Wahoo does not send the selected pool length. A Garmin cloud check is not proof of watch receipt.',
      },
      {
        icon: 'hiking',
        title: 'Walking, hiking, and rowing',
        copy: 'Create Walking, Hiking, Rowing, or Indoor Rowing workouts. Suunto Guides recommend the matching exercise profile. Wahoo supports outdoor Walking/Hiking with timed steps and no intensity targets; distance and intensity targets are unsupported for these Wahoo profiles. Garmin delivers these sports as Generic after mapping review, not their native sport profiles. Generic works only on some devices; native sport tracking and display are not guaranteed, and QS keeps your authored sport. COROS delivery for these sports remains unsupported. Wahoo supports timed, untargeted outdoor and indoor rowing with account/device-tested native profiles and interval playback. Distance endings and intensity targets remain unsupported. Cloud acceptance does not prove app or watch visibility.',
      },
      {
        icon: 'fitness_center',
        title: 'Strength training',
        copy: 'Build ordered exercises and sets with reps or timed holds, optional external load in your selected kg or lb unit, and rest. Suunto sends a degraded Gym Guide with manual rep transitions, never native strength tracking. Garmin strength mapping is implemented for supported exercise names, with live delivery verification pending; Wahoo supports timed strength sets and rests as Gym workouts; repetition sets remain unsupported, and exercise/load instructions are not native tracking. COROS supports compatible complete strength workouts with fixed loads in kilograms. Check delivery in the COROS app and availability on your device.',
      },
      {
        icon: 'repeat',
        title: 'Clear limits, predictable recipes',
        copy: 'Use up to 100 total nodes, fixed repeat counts up to 100, no nested repeats, and up to two different supported target kinds per step. Choose absolute values or percentages of an explicit reference, as a range or single value.',
      },
    ],
  },
  {
    eyebrow: 'Calendar Context',
    title: 'Keep planned work separate from completed training',
    copy: 'Planned workouts and authored phase labels provide calendar context. Every calendar date remains selectable, while planned and completed entries retain separate meaning and actions.',
    items: [
      {
        icon: 'event_note',
        title: 'Visible across calendar surfaces',
        copy: 'See standalone and active-plan workouts on the main Calendar, dashboard Activity Calendar tile, and Today mini-calendar. Skipped workouts remain visible and marked.',
      },
      {
        icon: 'calculate',
        title: 'Completed totals remain unchanged',
        copy: 'A planned workout never adds distance, duration, ascent, load, or workout count to completed-activity totals.',
      },
      {
        icon: 'view_timeline',
        title: 'Phase context on days without workouts',
        copy: 'The main Calendar shows the active plan’s phases, including days without workouts. Select a paused or archived plan in Plans to see its own phases. Phase labels do not generate workouts, prescribe intensity, change readiness, or mark completion, and phase metadata stays in Quantified Self.',
      },
      {
        icon: 'monitoring',
        title: 'Training analysis uses recorded evidence',
        copy: 'Training analysis continues to use imported or uploaded completed activities. A plan does not become completed training until a recorded activity exists.',
      },
    ],
  },
] as const;
