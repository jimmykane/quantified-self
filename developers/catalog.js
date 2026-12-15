// Public tools marked readOnlyHint in the Quantified Self MCP server.
// Each group shares the same base grants. Conditional grants are shown separately.
const catalogGroups = [
  {
    category: 'Activities',
    scopes: [],
    entries: [['list_activity_types', 'Discover canonical sports and activity names for filters.']],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read'],
    entries: [
      ['list_activities', 'Find completed workouts by date or sport and get their activity references.'],
      ['query_activities', 'Search workouts using a date range, a relative period or the full history.'],
      ['query_activities_with_tags', 'Find workouts matching a set of tags and activity filters.'],
      ['list_activity_laps', 'Page through lap times and performance statistics.'],
      ['list_activity_jumps', 'Inspect recorded jumps for a selected activity.'],
      ['list_activity_swim_lengths', 'Inspect individual swim lengths and stroke data.'],
      ['list_activity_chart_metrics', 'Discover recorded streams, units, supported axes and point limits.'],
      ['list_activity_chart_metrics_v2', 'Discover the additional stamina and sustainable distance streams.'],
      [
        'list_activity_chart_metrics_v3',
        'Discover the extended stream catalog including depth, temperature and stroke rate.',
      ],
      ['get_activity_chart_data', 'Read a bounded series over time or distance for a workout chart.'],
      ['get_activity_chart_data_v2', 'Include endurance streams in a workout chart.'],
      [
        'get_activity_chart_data_v3',
        'Chart the extended set of streams available in the original activity file.',
      ],
      ['get_activity_samples', 'Read selected streams at one-second intervals, preserving gaps.'],
      ['get_activity_samples_v2', 'Read individual samples including endurance streams.'],
      ['get_activity_samples_v3', 'Inspect intervals from the extended stream catalog.'],
    ],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read', 'metrics:read'],
    entries: [
      ['get_activity_metrics', 'Read selected performance statistics from an activity.'],
      ['get_activity_overview', 'Combine a workout summary with its available metrics.'],
      ['rank_activities_by_metric', 'Rank completed workouts by a selected statistic.'],
      ['get_training_impact', 'Review contributions to training load, fatigue and freshness.'],
    ],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read', 'activity-location:read'],
    entries: [
      ['find_activities_near_location', 'Find activities close to a place or coordinates.'],
      ['search_activities_near_location', 'Search for completed workouts within a geographic radius.'],
    ],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read', 'activity-descriptions:read'],
    entries: [
      ['get_activity_description', 'Read the private description shared by activities in the same event.'],
    ],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read', 'workout-reflections:read'],
    entries: [['get_workout_reflection', 'Read the athlete’s private reflection on a recorded workout.']],
  },
  {
    category: 'Activities',
    scopes: ['activity-details:read', 'events:write'],
    entries: [['get_event_title', 'Read the current title of the parent event before an edit.']],
  },
  {
    category: 'Metrics',
    scopes: ['metrics:read'],
    entries: [
      ['list_metrics', 'Discover available event statistics and their units.'],
      ['query_metric', 'Aggregate one statistic by local date or sport.'],
      ['query_metrics', 'Compare up to four statistics over the same period.'],
      ['list_training_metrics', 'Discover the supported types of derived training metrics.'],
      ['get_training_metric', 'Read a prepared training metric for a selected period.'],
    ],
  },
  {
    category: 'Sleep',
    scopes: ['sleep:read'],
    entries: [
      ['get_sleep_trend', 'Review changes in sleep and heart rate variability over time.'],
      ['list_sleep_sessions', 'List recorded sleep sessions and their nightly vitals.'],
      ['list_sleep_vitals', 'Discover the sleep measurements available for this account.'],
      [
        'query_sleep_summary',
        'Summarize duration, scores, stages and recorded vitals by day, week or month.',
      ],
    ],
  },
  {
    category: 'Readiness',
    scopes: ['metrics:read', 'sleep:read'],
    entries: [
      ['get_current_readiness', 'Review the current dashboard readiness score and its contributing factors.'],
      ['get_today_readiness', 'Read the earlier readiness calculation for clients using formula 3.'],
      ['get_daily_briefing', 'Compare recent training and sleep in a compact daily summary.'],
      ['get_daily_report', 'Read a daily report with sleep, recorded vitals, readiness and training totals.'],
    ],
  },
  {
    category: 'Readiness',
    scopes: ['metrics:read', 'sleep:read', 'health:read'],
    entries: [['get_readiness_history', 'Review changes in dashboard readiness over a date range.']],
  },
  {
    category: 'Health',
    scopes: ['health:read'],
    entries: [
      ['list_health_metrics', 'Discover available recorded health metrics and supported queries.'],
      ['query_health_metric', 'Read a health measurement over a date range.'],
    ],
  },
  {
    category: 'Health',
    scopes: ['health:read', 'sleep:read'],
    entries: [
      ['get_hrv_personal_range', 'Compare recent heart rate variability with the athlete’s personal range.'],
    ],
  },
  {
    category: 'Measurements',
    scopes: ['measurements:read'],
    entries: [
      ['list_measurement_types', 'Discover available body measurements and their units.'],
      ['query_measurements', 'Review the history of a selected body measurement.'],
    ],
  },
  {
    category: 'Measurements',
    scopes: ['measurements:write'],
    entries: [
      ['list_manual_measurement_types', 'Find measurement types and units supported for manual entry.'],
      ['query_manual_measurements', 'Locate editable, manually recorded measurements.'],
      ['get_manual_measurement', 'Read a manual entry and its current revision.'],
    ],
  },
  {
    category: 'Routes',
    scopes: ['routes:read'],
    entries: [['list_routes', 'Browse saved routes and their summaries.']],
  },
  {
    category: 'Routes',
    scopes: ['routes:read', 'route-location:read'],
    entries: [
      ['find_routes_near_location', 'Find saved routes near a location.'],
      ['search_routes_near_location', 'Search saved routes by proximity to a place or coordinates.'],
      ['get_route_geometry', 'Read a route preview, bounds and segment endpoints.'],
      ['list_route_waypoints', 'Read the coordinates of recorded waypoints along a saved route.'],
    ],
  },
  {
    category: 'Training',
    scopes: ['training-plans:read'],
    entries: [
      ['list_training_plans', 'List the athlete’s training plans.'],
      ['get_training_plan', 'Read a plan’s dates and structure.'],
      ['get_training_plan_phases', 'Inspect the phases defined in a plan.'],
      ['get_training_plan_rest_days', 'List rest days scheduled as part of a plan.'],
      ['get_training_calendar_rest_days', 'Read standalone rest days on the calendar.'],
      ['list_training_plan_templates', 'Browse public and authorized private plan templates.'],
      ['get_training_plan_template', 'Read a template and the workouts it prescribes.'],
      ['get_training_plan_attribution', 'Check the source, author and license for a scheduled plan.'],
      ['list_training_goals', 'Browse calendar goals.'],
      ['get_training_goal', 'Read a goal and its target.'],
      ['get_training_sync_status', 'Check the existing sync status for planned training.'],
      ['get_training_change_status', 'Check the outcome of an earlier change using its proposal reference.'],
    ],
  },
  {
    category: 'Training',
    scopes: ['training-plans:read', 'metrics:read'],
    entries: [['get_training_goals_progress', 'Compare weekly recorded activity against goal targets.']],
  },
  {
    category: 'Training',
    scopes: ['training-thresholds:read'],
    entries: [['get_training_thresholds', 'Read the training thresholds in effect on a selected date.']],
  },
  {
    category: 'Workouts',
    scopes: ['training-plans:read'],
    entries: [
      ['query_planned_workouts', 'Find scheduled workouts matching plan or calendar filters.'],
      ['query_planned_workouts_by_date', 'Browse scheduled workouts in chronological order.'],
      ['get_planned_workout', 'Read the instructions for a scheduled workout.'],
      ['get_planned_workout_v2', 'Include pool length in a scheduled workout prescription.'],
      ['get_planned_workout_v3', 'Read the full prescription including early lap transitions.'],
      ['get_planned_workout_v4', 'Read the full prescription including Garmin power zones.'],
      ['get_planned_workout_completion', 'Check completion of a single planned workout.'],
      ['get_planned_workout_completions', 'Review completion across multiple planned workouts.'],
      ['get_strength_workout_details', 'Inspect prescribed strength exercises and sets.'],
      ['get_workout_prescription_analysis', 'Analyze the targets and structure of a prescribed workout.'],
      [
        'assess_planned_workout_compatibility',
        'Check whether a planned workout is compatible with a provider.',
      ],
      ['list_saved_workouts', 'Browse reusable workout recipes.'],
      ['get_saved_workout', 'Read an unscheduled workout recipe.'],
      ['get_saved_workout_v2', 'Read a recipe including early lap transitions.'],
      ['get_saved_workout_v3', 'Read a recipe including Garmin power zones.'],
    ],
  },
  {
    category: 'Timeline',
    scopes: ['timeline-notes:read'],
    entries: [['query_timeline_notes', 'Read private timeline notes within a date range.']],
  },
  {
    category: 'Timeline',
    scopes: ['timeline-notes:read', 'timeline-notes:write'],
    entries: [['query_editable_timeline_notes', 'Retrieve editable notes and their current revisions.']],
  },
];

const catalog = catalogGroups.flatMap(({ category, scopes, entries }) =>
  entries.map(([name, description]) => {
    let condition = '';

    if (name.startsWith('get_activity_chart_data')) {
      condition = 'Add activity-location:read for location data.';
    } else if (name === 'query_health_metric') {
      condition = 'Add measurements:read for body metrics.';
    } else if (['get_training_plan_template', 'list_training_plan_templates'].includes(name)) {
      condition = 'Add private-plan-templates:read for private templates.';
    } else if (name === 'get_training_change_status') {
      condition =
        'Also requires the original training-plans:write or training-delivery:write grant, or both.';
    }

    const example = Object.keys(tools).find((key) => tools[key].name === name);

    return { name, description, category, scopes, condition, example };
  }),
);
