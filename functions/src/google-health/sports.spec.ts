import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { googleExerciseTypeSchema } from './constants';
import { downloadGoogleRecording, parseGoogleRecording } from './workout';

// Independent expected outputs for the complete v4 Exercise.ExerciseType snapshot.
// https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints#Exercise.ExerciseType
const expectedBySport = {
  'Aerobics': 'AEROBIC_WORKOUT STEP_AEROBICS',
  'Alpine Skiing': 'DOWNHILL_SKI',
  'American Football': 'FOOTBALL_AMERICAN',
  'Aqua Fitness': 'AQUA_CYCLING WATER_AEROBICS',
  'Aquathlon': 'AQUATHLON',
  'Archery': 'ARCHERY KYUDO',
  'ATV': 'ATV_RIDING',
  'Australian Football': 'FOOTBALL_AUSTRALIAN',
  'Backcountry Skiing': 'BACKCOUNTRY_SKIING',
  'Badminton': 'BADMINTON',
  'Ballet Dancing': 'BALLET',
  'Ballroom Dancing': 'BALLROOM_DANCE',
  'Barre': 'BARRE3 BARRE_CLASS PURE_BARRE',
  'Baseball': 'BASEBALL',
  'Basketball': 'BASKETBALL',
  'Beach Volleyball': 'VOLLEYBALL_BEACH',
  'Biathlon': 'BIATHLON',
  'BMX': 'BMX',
  'Bootcamp': 'BOOTCAMP',
  'Bouldering': 'BOULDERING',
  'Bowling': 'BOWLING',
  'Boxing': 'BOXING',
  'Breathwork': 'PRANAYAMA',
  'Calisthenics': 'BODY_WEIGHT CALISTHENICS',
  'Canoeing': 'CANOEING OUTRIGGER_CANOEING',
  'Canyoning': 'CANYONING',
  'Car Racing': 'RACE_CAR_DRIVING',
  'Cardio Training': 'CARDIO_SCULPT CARDIO_WORKOUT',
  'Cheerleading': 'CHEERLEADING',
  'Chores': `
    CLEANING COOKING GARDENING HOEING HOUSEHOLD_CHORES LAUNDRY MOWING_LAWN SHOVELING WEEDING YARD_WORK`,
  'Circuit Training': 'CIRCUIT_TRAINING',
  'Climbing': 'CLIMBING DEEP_WATER_SOLOING DRY_TOOLING ICE_CLIMBING',
  'Combat': `
    AIKIDO CAPOEIRA CATCH_WRESTLING FENCING HEMA JIU_JITSU KARATE KENDO KRAV_MAGA KUNG_FU LETHWEI
    MARTIAL_ARTS MUAY_THAI SAMBO SAVATE SUMO_WRESTLING WING_CHUN WRESTLING`,
  'Core Training': 'CORE_TRAINING',
  'Cricket': 'CRICKET',
  'Crosscountry Skiing': 'CROSS_COUNTRY_SKI',
  'Crossfit': 'CROSSFIT',
  'Curling': 'CURLING',
  'Cycling': 'BIKEPACKING BIKING OUTDOOR_BIKE',
  'Cyclocross': 'CYCLOCROSS',
  'Dancing': `
    AFROBEATS BACHATA BELLY_DANCE BHANGRA BOLLYWOOD_DANCE BREAKDANCING CLOGGING CONTEMPORARY_DANCE
    COUNTRY_TWO_STEP DANCEHALL_DANCE DANCING FLAMENCO HEELS_DANCE HIP_HOP HOUSE_DANCE KIZOMBA KRUMPING
    LINE_DANCING LYRICAL_DANCE MERENGUE MUSICAL_THEATRE_DANCE POPPING_AND_LOCKING SHUFFLE_DANCE
    SWING_DANCE TANGO TAP_DANCE VOGUING`,
  'Disc Golf': 'DISC_GOLF',
  'Diving': 'DIVING TECHNICAL_DIVING',
  'Driving': 'DRIVING',
  'Duathlon': 'DUATHLON',
  'E-Biking': 'ELECTRIC_BIKE',
  'Elliptical Trainer': 'ELLIPTICAL',
  'Field Hockey': 'FIELD_HOCKEY',
  'Fishing': 'FISHING',
  'Fitness Boxing': 'RUMBLE_BOXING TITLE_BOXING_CLUB',
  'Fitness Dancing': 'DANCE_CARDIO ZUMBA',
  'Fitness Racing': 'HYROX',
  'Floorball': 'FLOORBALL',
  'Free Diving': 'FREEDIVING',
  'Frisbee': 'FRISBEE_PLAYING_GENERAL',
  'Futsal': 'FUTSAL',
  'Golf': 'DRIVING_RANGE GOLF',
  'Gravel Cycling': 'GRAVEL_BIKING',
  'Gymnastics': 'GYMNASTICS',
  'Hand Cycle': 'HAND_CYCLING',
  'Handball': 'HANDBALL',
  'HIIT': 'HIIT',
  'Hiking': 'BACKPACKING HIKING',
  'Hockey': 'HOCKEY',
  'Horseback Riding': 'HORSEBACK_RIDING',
  'Hunting': 'HUNTING',
  'Ice Skating': 'ICE_SKATING',
  'Indoor Climbing': 'INDOOR_CLIMBING',
  'Indoor Cycling': 'ASSAULT_BIKE SPINNING STATIONARY_BIKE',
  'Indoor Rowing': 'ROWING_MACHINE ROW_HOUSE',
  'Indoor Skiing': 'SKI_ERG',
  'Indoor Walking': 'TREADMILL_WALK',
  'Inline Skating': 'ROLLERBLADING',
  'Jazz Dancing': 'JAZZ_DANCE',
  'Judo': 'JUDO',
  'Jump Rope': 'JUMPING_ROPE',
  'Kayaking': 'KAYAKING',
  'Kickboxing': 'CARDIO_KICKBOXING KICKBOXING',
  'Kitesurfing': 'KITESURFING',
  'Lacrosse': 'LACROSSE',
  'Latin Dancing': 'LATIN_BALLROOM SALSA',
  'LES MILLS BODYCOMBAT': 'LES_MILLS_BODY_COMBAT',
  'LES MILLS THE TRIP': 'LES_MILLS_THE_TRIP',
  'Meditation': 'MEDITATE',
  'Mind-Body Training': 'TAI_CHI',
  'Mixed Martial Arts': 'MIXED_MARTIAL_ARTS',
  'Mobility': 'MOBILITY_TRAINING',
  'Modern Dancing': 'MODERN_DANCE',
  'Motocross': 'MOTOCROSS',
  'Motorcycling': 'MOTORCYCLE',
  'Motorsports': 'GO_KARTING',
  'Mountain Biking': 'MOUNTAIN_BIKE',
  'Mountaineering': 'MOUNTAINEERING',
  'Multisport': 'MULTISPORT',
  'Netball': 'NETBALL',
  'Nordic Walking': 'NORDIC_WALKING',
  'Obstacle Racing': 'OBSTACLE_COURSE_RACING',
  'Open Water Swimming': 'SWIMMING_OPEN_WATER',
  'Orienteering': 'ORIENTEERING',
  'Other': `
    EXERCISE_TYPE_UNSPECIFIED ACTIVITY AEROBATICS AXE_THROWING BABY_CARRYING BARRYS BILLIARDS BOCCE_BALL
    BODY_FIT_TRAINING BOLLYX BOULES CANICROSS CARPENTRY CAVING CHILDCARE COLD_PLUNGE CONTRAST_THERAPY
    CORNHOLE CROQUET DARTS ELECTRIC_SCOOTER EQUESTRIAN_SPORTS F45_TRAINING FITNESS_GAMING FOAM_ROLLING
    GROCERY_SHOPPING HOME_IMPROVEMENT HORSESHOES HOUSE_MOVING JET_SKIING LAWN_BOWLING
    MUSICAL_PERFORMANCE ONE_REBEL ORANGETHEORY OTHER PAINTING PETANQUE POLE_FITNESS PVOLVE SAUNA
    SCOOTERING SHOWERING SLACKLINING SOLIDCORE SOMATIC_MOVEMENT SOULCYCLE SPORT STEAM_ROOM
    STROLLER_FITNESS TRAIN_TRAVEL TRAMPOLINE UNICYCLING VR_FITNESS WORKOUT`,
  'Paddling': 'DRAGON_BOATING PADDLEBOARDING SURFSKI',
  'Padel': 'PADEL',
  'Paragliding': 'PARAGLIDING',
  'Parkour': 'PARKOUR',
  'Physical Therapy': 'PHYSICAL_THERAPY',
  'Pickleball': 'PICKELBALL',
  'Pilates': 'CLUB_PILATES MAT_PILATES PILATES PILATES_REFORMER',
  'Platform Tennis': 'PLATFORM_TENNIS',
  'Racket Sport': 'FRONTENIS RACKETLON RACKET_SPORTS WHEELCHAIR_RACKET_SPORTS',
  'Racquet Ball': 'RACQUETBALL',
  'Rock Climbing': 'ROCK_CLIMBING',
  'Roller Skiing': 'ROLLER_SKIING',
  'Rowing': 'ROWING',
  'Rucking': 'RUCKING',
  'Rugby': 'RUGBY',
  'Running': 'INCLINE_RUN RUNNING STROLLER_RUN',
  'Sailing': 'SAILING',
  'Scuba Diving': 'SCUBA_DIVING',
  'Shooting': 'SHOOTING',
  'Skateboarding': 'SKATEBOARDING',
  'Skating': 'FIGURE_SKATING ROLLER_SKATING SKATING SPEED_SKATING',
  'Sky Diving': 'SKYDIVING',
  'Sled Hockey': 'PARA_ICE_HOCKEY',
  'Snorkeling': 'SNORKELING',
  'Snowboarding': 'SNOWBOARDING',
  'Snowmobiling': 'SNOWMOBILING',
  'Snowshoeing': 'SNOWSHOEING',
  'Soccer': 'BLIND_FOOTBALL SOCCER',
  'Softball': 'SOFTBALL',
  'Spearfishing': 'SPEARFISHING',
  'Speed Walking': 'POWER_WALKING RACE_WALKING',
  'Splitboarding': 'SPLITBOARDING',
  'Squash': 'SQUASH',
  'Stair Stepper': 'STAIRCLIMBER',
  'Step Training': 'STEP_TRAINING',
  'Strength Training': `
    BATTLE_ROPES FUNCTIONAL_STRENGTH_TRAINING ISOMETRIC_TRAINING RESISTANCE_BANDS SANDBAG_TRAINING
    SLED_PUSH STRENGTH_TRAINING TRX`,
  'Stretching': 'STRETCHING',
  'Surfing': 'SURFING',
  'Swimming': 'SWIMMING SWIMMING_POOL SYNCHRONIZED_SWIMMING',
  'Swimrun': 'SWIM_RUN',
  'Tabata': 'TABATA_WORKOUT',
  'Table Tennis': 'TABLE_TENNIS',
  'Taekwondo': 'TAEKWONDO',
  'Team Sport': `
    CAMOGIE DODGEBALL FLAG_FOOTBALL GAELIC_FOOTBALL GOALBALL HURLING KABADDI POLO SEPAK_TAKRAW SPIKEBALL
    TCHOUKBALL WHEELCHAIR_RUGBY`,
  'Tennis': 'TENNIS',
  'Track and Field': 'TRACK_AND_FIELD',
  'Track Cycling': 'TRACK_CYCLING',
  'Track Running': 'TRACK_RUN',
  'Trail Running': 'SKYRUNNING TRAIL_RUN',
  'Training': 'CROSS_TRAINING INTERVAL_WORKOUT PLYOMETRICS',
  'Treadmill': 'TREADMILL',
  'Triathlon': 'TRIATHLON',
  'Ultimate Disc': 'ULTIMATE_FRISBEE',
  'Ultra Running': 'ULTRA_RUNNING',
  'Via Ferrata': 'VIA_FERRATA',
  'Video Gaming': 'ESPORTS',
  'Volleyball': 'VOLLEYBALL',
  'Wakeboarding': 'WAKEBOARDING',
  'Wakesurfing': 'WAKESURFING',
  'Walking': 'DOG_WALKING INCLINE_WALK STROLLER_WALK WALKING WALK_WITH_WEIGHTS',
  'Water Running': 'WATER_JOGGING',
  'Water Skiing': 'WATER_SKIING',
  'Water Sport': `
    BODYBOARDING CANOE_POLO FOILING KNEEBOARDING SKIMBOARDING WATER_POLO WATER_SPORT WATER_VOLLEYBALL`,
  'Water Tubing': 'WATER_TUBING',
  'Weight Training': 'FREE_WEIGHTS OLYMPIC_WEIGHTLIFTING POWERLIFTING WEIGHTLIFTING WEIGHT_MACHINES WEIGHTS',
  'Wheel Chair': 'WHEELCHAIR',
  'Wheelchair Basketball': 'WHEELCHAIR_BASKETBALL',
  'Wheelchair Racing': 'RACING_WHEELCHAIR',
  'Wheelchair Tennis': 'WHEELCHAIR_TENNIS',
  'Whitewater Rafting': 'WHITEWATER_RAFTING',
  'Windsurfing': 'WINDSURFING',
  'Winter Sport': 'BOBSLEIGH LUGE SKELETON SKIING SKIJORING SLEDDING SNOW_SPORT',
  'Workout': 'EXERCISE_CLASS OUTDOOR_WORKOUT',
  'Yoga': `
    COREPOWER_YOGA Y7_STUDIO YOGA YOGA_ACRO YOGA_AERIAL YOGA_ASHTANGA YOGA_BIKRAM YOGA_HATHA
    YOGA_KUNDALINI YOGA_POWER YOGA_RESTORATIVE YOGA_VINYASA YOGA_YIN`,
};

const cases = Object.entries(expectedBySport).flatMap(([sport, codes]) =>
  codes.trim().split(/\s+/).map(code => ({ code, sport })));

function recording(sport = 'Other', second = '') {
  const activity = (type: string, minute: number) => {
    const start = `2026-03-01T10:0${minute}:00Z`;

    return `<Activity Sport="${type}"><Id>${start}</Id><Lap StartTime="${start}">
      <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>100</DistanceMeters>
      <Track><Trackpoint><Time>${start}</Time><HeartRateBpm><Value>124</Value></HeartRateBpm></Trackpoint>
      <Trackpoint><Time>2026-03-01T10:0${minute + 1}:00Z</Time><HeartRateBpm><Value>128</Value></HeartRateBpm></Trackpoint></Track>
    </Lap></Activity>`;
  };

  return Buffer.from(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
    <Activities>${activity(sport, 0)}${second ? activity(second, 2) : ''}</Activities></TrainingCenterDatabase>`);
}

describe('Google Health sport classification', () => {
  it('covers all 375 distinct Google exercise types', () => {
    expect(cases).toHaveLength(375);
    expect(new Set(cases.map(item => item.code)).size).toBe(375);
  });

  it.each(cases)('imports $code as $sport from a generic TCX', async ({ code, sport }) => {
    const bytes = recording();
    const result = await parseGoogleRecording(bytes, googleExerciseTypeSchema.parse(code));
    expect(result?.event.getFirstActivity().type).toBe(sport);
    expect(result?.samples['Heart Rate']).toBe(2);
    expect(result?.bytes).toEqual(recording());
  });

  it.each([
    ['Running', 'TRAIL_RUN', 'Trail Running'],
    ['Biking', 'GRAVEL_BIKING', 'Gravel Cycling'],
    ['Biking', 'STATIONARY_BIKE', 'Indoor Cycling'],
    ['Running', 'WALKING', 'Running'],
    ['Trail Running', 'RUNNING', 'Trail Running'],
    ['Running', 'OTHER', 'Running'],
    ['Other', 'FUTURE_RUN', 'Other'],
    ['Other', 'WALKING!', 'Other'],
    ['Other', 'walking', 'Other'],
    ['Other', undefined, 'Other'],
  ])('handles %s with %s', async (file, code, expected) => {
    expect((await parseGoogleRecording(recording(file), code))?.event.getFirstActivity().type).toBe(expected);
  });

  it('does not stamp an exercise-wide sport onto separate legs', async () => {
    const result = await parseGoogleRecording(recording('Other', 'Running'), 'TRIATHLON');
    expect(result?.event.getActivities().map(a => a.type)).toEqual(['Other', 'Running']);
  });

  it('classifies a partial export while keeping its bytes', async () => {
    const partial = recording();

    const download = vi.fn().mockResolvedValueOnce(Buffer.from(partial.toString().replace(/<Track>[\s\S]*?<\/Track>/, '')))
      .mockResolvedValueOnce(partial);

    const result = await downloadGoogleRecording(true, download, 'WALKING');
    expect(download.mock.calls).toEqual([[false], [true]]);
    expect(result?.event.getFirstActivity().type).toBe('Walking');
    expect(result?.bytes).toBe(partial);
  });
});
