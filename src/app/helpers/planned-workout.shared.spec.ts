import {
  ActivityTypes,
  DistanceUnits,
  PaceUnits,
  SpeedUnits,
  SwimPaceUnits,
} from '@sports-alliance/sports-lib';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { isSuuntoGuideManualLapAverageV1, suuntoGuideOptionalReadingsV1 } from '@shared/suunto-guide-presentation';
import {
  INITIAL_MANUAL_WORKOUT_EDITOR_PROFILE_V1,
  WORKOUT_STRUCTURE_MAX_NODES,
  WorkoutStructureValidationError,
  countWorkoutStructureNodesV1,
  deserializeWorkoutStructureV1,
  evaluateWorkoutCompatibilityV1,
  formatWorkoutEndingV1,
  formatWorkoutTargetV1,
  parseWorkoutStructureV1,
  serializeWorkoutStructureV1,
  toFirestoreWorkoutStructureV1,
  type WorkoutStructureV1,
} from '@shared/planned-workout';

const COMPLETE_STRUCTURE_INPUT = {
  version: 1,
  sport: 'run',
  nodes: [
    {
      kind: 'step',
      id: 'warmup',
      purpose: 'warmup',
      ending: { kind: 'time', seconds: 600 },
      targets: [{
        kind: 'heart-rate',
        mode: 'absolute',
        minimumBpm: 120,
        maximumBpm: 140,
      }],
      note: '  Easy start  ',
    },
    {
      kind: 'repeat',
      id: 'main-set',
      count: 4,
      steps: [
        {
          kind: 'step',
          id: 'work',
          purpose: 'work',
          ending: { kind: 'distance', meters: 1000 },
          targets: [
            {
              kind: 'speed',
              mode: 'absolute',
              minimumMetersPerSecond: 1000 / 300,
              maximumMetersPerSecond: 1000 / 240,
              presentation: 'pace',
            },
            {
              kind: 'cadence',
              mode: 'relative',
              minimumPercent: 95,
              maximumPercent: 105,
              reference: { kind: 'preferred-cadence', rpm: 180 },
            },
          ],
        },
        {
          kind: 'step',
          id: 'recovery',
          purpose: 'recovery',
          ending: { kind: 'manual' },
          targets: [],
        },
      ],
    },
  ],
};

describe('Suunto pool-only measured presentation shared with compatibility', () => {
  const step = { kind: 'step', id: 'swim', purpose: 'work', ending: { kind: 'time', seconds: 90 }, targets: [] } as const;
  it('adds SWOLF only after reserving the countdown and instructions', () => {
    const input = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Swimming,
      nodes: [{ ...step, note: 'Aim 30-40 cycles/min' }] });

    const block = input.nodes[0];

    if (block.kind !== 'step') throw new Error('Expected a step');
    expect(suuntoGuideOptionalReadingsV1(block, input.sport)).toEqual(['pace', 'strokeRate', 'swolf']);
    expect(suuntoGuideOptionalReadingsV1(block, input.sport, false)).toEqual(['pace', 'strokeRate', 'heartRate']);
    expect(deserializeWorkoutStructureV1(serializeWorkoutStructureV1(input))).toEqual(input);
    expect(JSON.stringify(input)).not.toContain('swolf');
  });
  it('preserves target counterpart priority instead of forcing SWOLF into a full screen', () => {
    const input = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Swimming, nodes: [{ ...step,
      note: 'Keep it easy', targets: [{ kind: 'heart-rate', mode: 'absolute', minimumBpm: 120, maximumBpm: 140 }] }] });

    const block = input.nodes[0];

    if (block.kind !== 'step') throw new Error('Expected a step');
    expect(suuntoGuideOptionalReadingsV1(block, input.sport)).toEqual(['heartRate', 'pace']);
  });
  it('keeps open-water defaults and excludes non-pool SWOLF averaging', () => {
    const block = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.OpenWaterSwimming, nodes: [step] }).nodes[0];

    if (block.kind !== 'step') throw new Error('Expected a step');
    expect(suuntoGuideOptionalReadingsV1(block, ActivityTypes.OpenWaterSwimming)).toEqual(['pace', 'strokeRate', 'heartRate']);
    expect(isSuuntoGuideManualLapAverageV1('swolf', ActivityTypes.Swimming)).toBe(true);

    for (const sport of [ActivityTypes.OpenWaterSwimming, ActivityTypes.Rowing, ActivityTypes.IndoorRowing])
      expect(isSuuntoGuideManualLapAverageV1('swolf', sport)).toBe(false);
  });
  it('keeps long manual instructions text-only for current and historical field selection', () => {
    const block = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Swimming,
      nodes: [{ ...step, ending: { kind: 'manual' }, note: 'Stay relaxed and focus on a smooth consistent stroke throughout this set' }] }).nodes[0];

    if (block.kind !== 'step') throw new Error('Expected a step');
    expect(suuntoGuideOptionalReadingsV1(block, ActivityTypes.Swimming)).toEqual([]);
    expect(suuntoGuideOptionalReadingsV1(block, ActivityTypes.Swimming, false)).toEqual([]);
  });
});

function expectValidationIssue(
  value: unknown,
  code: WorkoutStructureValidationError['issues'][number]['code'],
  path?: string,
): void {
  try {
    parseWorkoutStructureV1(value);
    throw new Error('Expected workout validation to fail.');
  } catch (error) {
    expect(error).toBeInstanceOf(WorkoutStructureValidationError);
    const issues = (error as WorkoutStructureValidationError).issues;
    expect(issues.some(issue => issue.code === code && (path === undefined || issue.path === path))).toBe(true);
  }
}

describe('planned workout v1 contract', () => {
  it('normalizes Sports Lib activity aliases and trims optional notes', () => {
    const result = parseWorkoutStructureV1(COMPLETE_STRUCTURE_INPUT);

    expect(result.sport).toBe(ActivityTypes.Running);
    expect(result.nodes[0]).toMatchObject({ note: 'Easy start' });
    expect(countWorkoutStructureNodesV1(result)).toBe(4);
  });

  it('round-trips through JSON without changing the canonical v1 value', () => {
    const normalized = parseWorkoutStructureV1(COMPLETE_STRUCTURE_INPUT);
    const serialized = serializeWorkoutStructureV1(normalized);

    expect(deserializeWorkoutStructureV1(serialized)).toEqual(normalized);
    expect(JSON.stringify(deserializeWorkoutStructureV1(serialized))).toBe(serialized);
  });

  it('stores an optional pool length in canonical metres without changing legacy recipes', () => {
    const pool = parseWorkoutStructureV1({
      version: 1, sport: ActivityTypes.Swimming,
      poolLength: { meters: 25, presentation: 'meters' },
      nodes: [{ kind: 'step', id: 'length', purpose: 'work', ending: { kind: 'distance', meters: 25 }, targets: [] }],
    });

    expect(deserializeWorkoutStructureV1(serializeWorkoutStructureV1(pool))).toEqual(pool);
    expect(toFirestoreWorkoutStructureV1(pool)).toEqual(pool);
    expect(parseWorkoutStructureV1(COMPLETE_STRUCTURE_INPUT)).not.toHaveProperty('poolLength');
    expectValidationIssue({ ...pool, sport: ActivityTypes.OpenWaterSwimming }, 'invalid_value', '$.poolLength');
    expectValidationIssue({ ...pool, poolLength: { meters: 0, presentation: 'meters' } }, 'invalid_value', '$.poolLength.meters');
    expectValidationIssue({ ...pool, poolLength: { meters: 1001, presentation: 'meters' } }, 'invalid_value', '$.poolLength.meters');
    expectValidationIssue({ ...pool, poolLength: { meters: 25, presentation: 'laps' } }, 'unknown_discriminant', '$.poolLength.presentation');
    expectValidationIssue({ ...pool, poolLength: { meters: 25, presentation: 'meters', remoteId: 1 } }, 'unknown_field', '$.poolLength.remoteId');
  });

  it('returns a detached Firestore-safe plain JSON value', () => {
    const normalized = parseWorkoutStructureV1(COMPLETE_STRUCTURE_INPUT);
    const firestoreValue = toFirestoreWorkoutStructureV1(normalized);

    expect(firestoreValue).toEqual(normalized);
    expect(firestoreValue).not.toBe(normalized);
    expect(JSON.parse(JSON.stringify(firestoreValue))).toEqual(firestoreValue);
    expect(JSON.stringify(firestoreValue)).not.toContain('undefined');
  });

  it('rejects invalid JSON and unsupported structure versions', () => {
    expect(() => deserializeWorkoutStructureV1('{oops')).toThrow(WorkoutStructureValidationError);
    expectValidationIssue({ ...COMPLETE_STRUCTURE_INPUT, version: 2 }, 'unsupported_version', '$.version');
  });

  it('rejects invalid sports, unknown fields, and unknown discriminants', () => {
    expectValidationIssue({ ...COMPLETE_STRUCTURE_INPUT, sport: 'space jogging' }, 'invalid_value', '$.sport');
    expectValidationIssue({ ...COMPLETE_STRUCTURE_INPUT, provider: 'garmin' }, 'unknown_field', '$.provider');
    expectValidationIssue({
      ...COMPLETE_STRUCTURE_INPUT,
      nodes: [{ kind: 'teleport', id: 'bad' }],
    }, 'unknown_discriminant', '$.nodes[0].kind');
  });

  it.each(['stroke-rate', 'swolf', 'zone-sense', 'heart-rate-percentage'])(
    'rejects uncontracted %s targets in steps and repeat children without changing v1', kind => {
      // Negative inputs, not proposed JSON formats for these targets.
      const targets = [{ kind, mode: 'absolute', minimum: 30, maximum: 40 }];
      const step = { kind: 'step', id: 'swim', purpose: 'work', ending: { kind: 'time', seconds: 90 }, targets };
      const direct = { version: 1, sport: ActivityTypes.Swimming, nodes: [step] };
      expectValidationIssue(direct, 'unknown_discriminant', '$.nodes[0].targets[0].kind');
      expectValidationIssue({ ...direct, nodes: [{ kind: 'repeat', id: 'sets', count: 2, steps: [step] }] },
        'unknown_discriminant', '$.nodes[0].steps[0].targets[0].kind');
      expect(() => deserializeWorkoutStructureV1(JSON.stringify(direct))).toThrow(WorkoutStructureValidationError);
      expect(() => toFirestoreWorkoutStructureV1(direct)).toThrow(WorkoutStructureValidationError);
    });

  it.each(['/Activity/ManualLap/0/StrokeRate/Average', '/Activity/Zones/ZoneSense/Zone1/Duration'])(
    'rejects a provider resource attached to a valid canonical target: %s', resource => {
      expectValidationIssue({ ...COMPLETE_STRUCTURE_INPUT, nodes: [{ ...COMPLETE_STRUCTURE_INPUT.nodes[0],
        targets: [{ ...COMPLETE_STRUCTURE_INPUT.nodes[0].targets[0], resource }] }] },
      'unknown_field', '$.nodes[0].targets[0].resource');
    });

  it('rejects duplicate IDs and nested repeats', () => {
    expectValidationIssue({
      ...COMPLETE_STRUCTURE_INPUT,
      nodes: [COMPLETE_STRUCTURE_INPUT.nodes[0], { ...COMPLETE_STRUCTURE_INPUT.nodes[0] }],
    }, 'duplicate_id', '$.nodes[1].id');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Cycling,
      nodes: [{
        kind: 'repeat',
        id: 'outer',
        count: 2,
        steps: [{ kind: 'repeat', id: 'inner', count: 2, steps: [] }],
      }],
    }, 'unknown_discriminant', '$.nodes[0].steps[0].kind');
  });

  it('rejects non-finite, negative, and inverted scalar ranges', () => {
    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'step',
        id: 'bad-time',
        purpose: 'work',
        ending: { kind: 'time', seconds: Number.POSITIVE_INFINITY },
        targets: [],
      }],
    }, 'invalid_value', '$.nodes[0].ending.seconds');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'step',
        id: 'bad-distance',
        purpose: 'work',
        ending: { kind: 'distance', meters: -1 },
        targets: [],
      }],
    }, 'invalid_value', '$.nodes[0].ending.meters');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Cycling,
      nodes: [{
        kind: 'step',
        id: 'bad-range',
        purpose: 'work',
        ending: { kind: 'time', seconds: 300 },
        targets: [{
          kind: 'power',
          mode: 'absolute',
          minimumWatts: 300,
          maximumWatts: 250,
        }],
      }],
    }, 'inverted_range', '$.nodes[0].targets[0].maximumWatts');
  });

  it('allows zero target bounds while keeping endings and pace speeds positive', () => {
    expect(parseWorkoutStructureV1({
      version: 1,
      sport: ActivityTypes.Cycling,
      nodes: [{
        kind: 'step',
        id: 'coast',
        purpose: 'recovery',
        ending: { kind: 'time', seconds: 60 },
        targets: [{ kind: 'power', mode: 'absolute', minimumWatts: 0, maximumWatts: 50 }],
      }],
    }).nodes[0]).toMatchObject({ targets: [{ minimumWatts: 0, maximumWatts: 50 }] });

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'step',
        id: 'bad-pace',
        purpose: 'work',
        ending: { kind: 'time', seconds: 60 },
        targets: [{
          kind: 'speed',
          mode: 'absolute',
          minimumMetersPerSecond: 0,
          maximumMetersPerSecond: 3,
          presentation: 'pace',
        }],
      }],
    }, 'invalid_value', '$.nodes[0].targets[0]');
  });

  it('enforces node, repeat, and target limits', () => {
    const nodes = Array.from({ length: WORKOUT_STRUCTURE_MAX_NODES + 1 }, (_, index) => ({
      kind: 'step',
      id: `step-${index}`,
      purpose: 'work',
      ending: { kind: 'time', seconds: 1 },
      targets: [],
    }));

    expectValidationIssue({ version: 1, sport: ActivityTypes.Running, nodes }, 'limit_exceeded', '$.nodes');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'repeat',
        id: 'oversized-repeat',
        count: 2,
        steps: nodes,
      }],
    }, 'limit_exceeded', '$.nodes[0].steps');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'repeat',
        id: 'too-many',
        count: 101,
        steps: [{
          kind: 'step',
          id: 'work',
          purpose: 'work',
          ending: { kind: 'time', seconds: 60 },
          targets: [],
        }],
      }],
    }, 'limit_exceeded', '$.nodes[0].count');

    expectValidationIssue({
      version: 1,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'step',
        id: 'too-many-targets',
        purpose: 'work',
        ending: { kind: 'time', seconds: 60 },
        targets: [
          { kind: 'heart-rate', mode: 'absolute', minimumBpm: 120, maximumBpm: 140 },
          { kind: 'power', mode: 'absolute', minimumWatts: 200, maximumWatts: 250 },
          { kind: 'cadence', mode: 'absolute', minimumRpm: 80, maximumRpm: 90 },
        ],
      }],
    }, 'limit_exceeded', '$.nodes[0].targets');
  });
});

describe('planned workout compatibility', () => {
  it.each([
    { kind: 'power', mode: 'absolute', minimumWatts: 180, maximumWatts: 220 },
    { kind: 'cadence', mode: 'absolute', minimumRpm: 80, maximumRpm: 95 },
  ] as const)('accepts the manual editor $kind target', target => {
    const workout: WorkoutStructureV1 = {
      version: 1,
      sport: ActivityTypes.Cycling,
      nodes: [{
        kind: 'step',
        id: 'ride',
        purpose: 'work',
        ending: { kind: 'time', seconds: 1800 },
        targets: [target],
      }],
    };

    expect(evaluateWorkoutCompatibilityV1(workout, INITIAL_MANUAL_WORKOUT_EDITOR_PROFILE_V1)).toEqual({
      compatible: true,
      issues: [],
    });
  });

  it.each([
    ActivityTypes.TrailRunning,
    ActivityTypes.Treadmill,
    ActivityTypes.MountainBiking,
    ActivityTypes.IndoorCycling,
    ActivityTypes.EBiking,
    ActivityTypes.Handcycle,
  ])('accepts the manual editor sport %s', sport => {
    const workout: WorkoutStructureV1 = {
      version: 1,
      sport,
      nodes: [{
        kind: 'step',
        id: 'work',
        purpose: 'work',
        ending: { kind: 'time', seconds: 1800 },
        targets: [],
      }],
    };

    expect(evaluateWorkoutCompatibilityV1(workout, INITIAL_MANUAL_WORKOUT_EDITOR_PROFILE_V1))
      .toEqual({ compatible: true, issues: [] });
  });

  it('reports every unsupported feature instead of degrading the recipe silently', () => {
    const result = evaluateWorkoutCompatibilityV1({
      version: 1,
      sport: ActivityTypes.Swimming,
      nodes: [{
        kind: 'step',
        id: 'trail',
        purpose: 'work',
        ending: { kind: 'manual' },
        targets: [{
          kind: 'cadence',
          mode: 'relative',
          minimumPercent: 95,
          maximumPercent: 105,
          reference: { kind: 'preferred-cadence', rpm: 170 },
        }],
      }],
    }, INITIAL_MANUAL_WORKOUT_EDITOR_PROFILE_V1);

    expect(result.compatible).toBe(false);
    expect(result.issues.map(issue => issue.code)).toEqual([
      'unsupported_ending',
      'unsupported_relative_target',
    ]);
  });
});

describe('planned workout formatting', () => {
  it('uses Sports Lib unit-aware formatters for canonical endings and targets', () => {
    expect(formatWorkoutEndingV1({ kind: 'distance', meters: 1000 })).toContain('Km');
    expect(formatWorkoutEndingV1({ kind: 'kilojoules', kilojoules: 250 })).toContain('kJ');
    expect(formatWorkoutTargetV1({
      kind: 'heart-rate',
      mode: 'absolute',
      minimumBpm: 140,
      maximumBpm: 150,
    })).toBe('140–150 bpm');
    expect(formatWorkoutTargetV1({
      kind: 'speed',
      mode: 'absolute',
      minimumMetersPerSecond: 1000 / 300,
      maximumMetersPerSecond: 1000 / 240,
      presentation: 'pace',
    })).toBe('04:00–05:00 min/km');
  });

  it('honors imperial distance and pace preferences without changing storage', () => {
    const imperial = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
      paceUnits: [PaceUnits.MinutesPerMile],
      speedUnits: [SpeedUnits.MilesPerHour],
    });

    expect(formatWorkoutEndingV1({ kind: 'distance', meters: 1609.344 }, imperial)).toContain('mi');
    expect(formatWorkoutTargetV1({
      kind: 'speed',
      mode: 'absolute',
      minimumMetersPerSecond: 1000 / 300,
      maximumMetersPerSecond: 1000 / 240,
      presentation: 'pace',
    }, imperial)).toContain('min/m');
  });

  it.each([ActivityTypes.Swimming, ActivityTypes.OpenWaterSwimming])('renders %s distance and pace with Sports Lib swim units', sport => {
    const yards = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard],
    });

    expect(formatWorkoutEndingV1({ kind: 'distance', meters: 100 }, yards, undefined, sport))
      .toBe('100 m');

    const target = {
      kind: 'speed', mode: 'absolute', presentation: 'pace',
      minimumMetersPerSecond: 100 / 120,
      maximumMetersPerSecond: 100 / 90,
    } as const;

    expect(formatWorkoutTargetV1(target, undefined, undefined, sport))
      .toBe('01:30–02:00 min/100m');
    expect(formatWorkoutTargetV1(target, yards, undefined, sport))
      .toContain('min/100yd');
  });

  it.each([ActivityTypes.Rowing, ActivityTypes.IndoorRowing, ActivityTypes.VirtualRowing])('renders %s as a 500 m split across distance settings', sport => {
    const imperial = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });
    const ending = { kind: 'distance', meters: 500 } as const;

    const target = { kind: 'speed', mode: 'absolute', presentation: 'pace',
      minimumMetersPerSecond: 500 / 120, maximumMetersPerSecond: 500 / 105 } as const;

    for (const units of [undefined, imperial]) {
      expect(formatWorkoutEndingV1(ending, units, undefined, sport)).toBe('500.0 m');
      expect(formatWorkoutTargetV1(target, units, undefined, sport)).toBe('01m 45s–02m 00s / 500.0 m');
    }
  });
});


describe('bounded early-Lap endings', () => {
  const recipe = (ending: unknown) => ({ version: 1, sport: ActivityTypes.Running,
    nodes: [{ kind: 'step', id: 'work', purpose: 'work', ending, targets: [] }] });

  it.each([undefined, false, true])('preserves optional permission %s and exact numeric limits', allowEarlyLap => {
    for (const ending of [{ kind: 'time', seconds: 90.123 }, { kind: 'distance', meters: 1609.344 }]) {
      const input = recipe({ ...ending, ...(allowEarlyLap === undefined ? {} : { allowEarlyLap }) });
      expect(deserializeWorkoutStructureV1(serializeWorkoutStructureV1(input))).toEqual(input);
      const parsed = parseWorkoutStructureV1(input).nodes[0];

      if (parsed.kind === 'step') expect(formatWorkoutEndingV1(parsed.ending).includes('or Lap')).toBe(allowEarlyLap === true);
    }
  });
  it.each([null, 0, 1, 'true', {}, undefined])('rejects an explicitly invalid permission %s', allowEarlyLap => {
    expect(() => parseWorkoutStructureV1(recipe({ kind: 'time', seconds: 90, allowEarlyLap }))).toThrow();
  });
  it.each([{ kind: 'manual' }, { kind: 'kilojoules', kilojoules: 10 }, { kind: 'repetitions', repetitions: 5 }])(
    'rejects permission on unbounded/other ending $kind', ending => {
      expect(() => parseWorkoutStructureV1(recipe({ ...ending, allowEarlyLap: false }))).toThrow();
    });
});


describe('explicit Garmin power averaging', () => {
  const power = { kind: 'power', mode: 'absolute', minimumWatts: 150, maximumWatts: 200 } as const;

  const recipe = (target: unknown) => ({ version: 1, sport: ActivityTypes.Running, nodes: [
    { kind: 'repeat', id: 'set', count: 2, steps: [
      { kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 60 }, targets: [target] },
    ] },
  ] });

  it.each([3, 10, 30] as const)('round-trips %i seconds without changing bounds or unit-aware values', seconds => {
    const target = { ...power, garminPowerAveragingSeconds: seconds };
    expect(deserializeWorkoutStructureV1(serializeWorkoutStructureV1(recipe(target)))).toEqual(recipe(target));

    for (const units of [undefined, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })]) {
      expect(formatWorkoutTargetV1(target, units)).toBe(`${formatWorkoutTargetV1(power, units)} · Garmin ${seconds}-second average`);
    }

    expect(parseWorkoutStructureV1(recipe(power))).toEqual(recipe(power));
  });
  it.each([undefined, null, 0, 1, 5, 10.5, '10', true, NaN, Infinity])('rejects an explicit invalid window %s', seconds => {
    expect(() => parseWorkoutStructureV1(recipe({ ...power, garminPowerAveragingSeconds: seconds }))).toThrow();
  });
  it('rejects averaging on other target kinds', () => {
    expect(() => parseWorkoutStructureV1(recipe({ kind: 'heart-rate', mode: 'absolute', minimumBpm: 100, maximumBpm: 120,
      garminPowerAveragingSeconds: 10 }))).toThrow();
  });
});
