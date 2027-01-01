import { describe, expect, it } from 'vitest';
import {
  CONNECTED_SERVICES_POLICY_SECTION,
  POLICY_CONTENT,
  POLICIES_AI_AND_PROCESSORS_FRAGMENT,
  POLICIES_COROS_DATA_FRAGMENT,
  POLICIES_GARMIN_DATA_FRAGMENT,
  POLICIES_MCP_CLIENTS_FRAGMENT,
  POLICIES_SUUNTO_DATA_FRAGMENT,
  POLICIES_WAHOO_DATA_FRAGMENT,
} from './policies.content';
import { REQUIRED_POLICY_CONSENT_FORM_CONTROL_NAMES } from './policy-consent-fields';

describe('Policy consent fields', () => {
  it('discloses inactivity deletion separately from downgrade restrictions', () => {
    for (const id of ['data', 'tos']) {
      const copy = POLICY_CONTENT.find(policy => policy.id === id)!.content.join(' ');

      for (const phrase of ['Inactive Free accounts', '12 calendar months', 'earlier six-month policy keep their original deadlines', 'at least 30 days',
        'no purchase is required', 'Active paid memberships', 'trials and gifts', 'grace period']) expect(copy).toContain(phrase);
      expect(copy).toContain('not automatically deleted due to');
      expect(copy).not.toMatch(/\bBasic\b/i);
    }

    const data = POLICY_CONTENT.find(policy => policy.id === 'data')!.content.join(' ');
    expect(data).toContain('Unconfirmed warning delivery prevents deletion');
    expect(data).toContain('changed sign-in address requires a fresh warning period');
    expect(data).toContain('Provider sync and MCP requests do not count');
  });
  it('keeps the lightweight required-consent registry aligned with visible policy controls', () => {
    const requiredPolicyControls = POLICY_CONTENT
      .filter(policy => !!policy.checkboxLabel && !policy.isOptional)
      .map(policy => policy.formControlName);

    expect(requiredPolicyControls).toEqual([...REQUIRED_POLICY_CONSENT_FORM_CONTROL_NAMES]);
  });
});

describe('Built-in Assistant policy', () => {
  it('exempts separately authorized manual measurements from the MCP no-write boundary', () => {
    const content = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_MCP_CLIENTS_FRAGMENT)!.content.join(' ');

    expect(content).toContain('imported Health or Sleep records');
    expect(content).toContain('measurements:write');
    expect(content).toContain('manual entries only');
    expect(content).toContain('client-approved create/edit/permanent deletion');
    expect(content).toContain('only the user can Apply in QS');
    expect(content).toContain('Existing connections must reauthorize');
    expect(content).toContain('The MCP host controls whether it asks on every call');
    expect(content).not.toContain('dashboard settings, body measurements, Health, or sleep records');
  });

  it('discloses deletion cleanup as an explicit approved choice under both existing Training grants', () => {
    const external = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_MCP_CLIENTS_FRAGMENT)?.content.join(' ') ?? '';

    expect(external).toContain('both Training change permissions');
    expect(external).toContain('older, uncompleted copies');
    expect(external).toContain('explicit choice appears in the deletion preview');
    expect(external).toContain('does not require Pro');
    expect(external).toContain('Completed copies and recorded activities stay protected');
    expect(external).toContain('not confirmed removal from a provider app or watch');
    expect(external).toContain('earlier explicit disconnects');
  });
  it('discloses separate optional notes consent, full text and retained client copies', () => {
    const assistant = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_AI_AND_PROCESSORS_FRAGMENT)?.content.join(' ') ?? '';

    const external = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_MCP_CLIENTS_FRAGMENT)?.content.join(' ') ?? '';

    expect(assistant).toContain('Timeline notes');
    expect(assistant).toContain('Timeline notes, Timeline note changes, and Activity tag changes are off by default');
    expect(external).toContain('The separate Change events grant');
    expect(external).toContain('benchmark events cannot be changed');
    expect(assistant).toContain('full private');
    expect(external).toContain('Timeline notes permission');
    expect(external).toContain('an authored pool-swim length when selected');
    expect(external).toContain('Both checkboxes are selected by default when requested; uncheck either before approving.');
    expect(external).toContain('separate dependent change grant');
    expect(external).toContain('Activity descriptions permission');
    expect(external).toContain('Like every requested MCP permission, the checkbox is selected by default');
    expect(external).toContain('Every requested current or future permission starts checked');
    expect(external).toContain('64 KiB of UTF-8 text');
    expect(external).toContain('even without Activity locations permission');
    expect(external).toContain('copies');
  });
  it('documents the bounded MCP-backed Gemini context, exclusions, and retention', () => {
    const topic = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_AI_AND_PROCESSORS_FRAGMENT);

    const content = topic?.content.join(' ') || '';

    expect(CONNECTED_SERVICES_POLICY_SECTION.summary).toContain('built-in Assistant');
    expect(content).toContain("browser's IANA timezone");
    expect(content).toContain('latest six completed conversation turns');
    expect(content).toContain('bounded validated results selected through Quantified Self\'s MCP tools');
    expect(content).toContain('Results are coordinate-free by default');
    expect(content).toContain('Precise activity locations enabled');
    expect(content).toContain('exact activity start/end and MTB jump coordinates');
    expect(content).toContain('Changing a setting starts a fresh chat');
    expect(content).toContain('Coordinate-free saved-route summaries may be selected');
    expect(content).toContain('Direct in-app URLs are withheld from Gemini');
    expect(content).toContain('opaque reference or cursor is rejected');
    expect(content).toContain('route names can contain user- or provider-assigned place information');
    expect(content).toContain('saved-route bounds, route geometry, waypoints');
    expect(content).toContain('bounded chart or map payload share the same server-owned active conversation');
    expect(content).toContain('becomes unavailable about seven days after');
    expect(content).toContain('at most four extra minutes');
    expect(content).toContain('Firestore TTL then deletes it asynchronously');
    expect(content).toContain('built-in Assistant can make the same bounded place-name lookup');
    expect(content).toContain('only the supplied location text');
    expect(content).toContain('displayed geographic tile area');
    expect(content).toContain('deterministically constructs any chart values, map coordinates, labels, and renderer settings');
    expect(content).toContain('saved-route access remains limited to coordinate-free summaries');
    expect(content).not.toContain('AI Insights');
    expect(content).not.toContain('rollback');
  });
});

describe('Wahoo connected-service policy', () => {
  it('documents collection, server-only credentials, disconnect retention, and explicit Wahoo delivery flows', () => {
    const topic = CONNECTED_SERVICES_POLICY_SECTION.topics.find(candidate => candidate.id === POLICIES_WAHOO_DATA_FRAGMENT);
    const content = topic?.content.join(' ') || '';

    expect(topic?.title).toBe('Wahoo Data');
    expect(content).toContain('Only workouts with an available FIT file are imported');
    expect(content).toContain('OAuth credentials are stored server-side');
    expect(content).toContain('does not currently supply daily wellness records for Health');
    expect(content).toContain('Weight profile context or an activity-level VO₂ max estimate');
    expect(content).toContain('it is not stored as a Health record');
    expect(content).toContain('Activities already imported into Quantified Self are retained');
    expect(content).toContain('send a selected FIT activity file or GPX/FIT course/route file directly to Wahoo');
    expect(content).toContain('converts selected GPX routes to FIT in memory');
    expect(content).toContain('automatic/backfill delivery of Suunto routes already saved in Quantified Self');
    expect(content).toContain('updated saved route updates the same Wahoo route');
    expect(content).toContain('Garmin, COROS, or Suunto activities');
    expect(content).toContain('does not create or retain a Quantified Self activity');
    expect(content).toContain('Wahoo-to-Suunto or Wahoo-to-COROS activity sync');
    expect(content).toContain('authored workout recipe, title and scheduled date');
    expect(content).toContain('Connected Pro users can explicitly enable plan sync or send a standalone workout');
    expect(content).toContain('Provider identifiers and operation receipts are retained server-side');
    expect(content).toContain('not receipt by a Wahoo app, ELEMNT computer or watch');
    expect(content).toContain('does not import Wahoo-owned plans or grant assistants permission to send workouts');
    expect(CONNECTED_SERVICES_POLICY_SECTION.topics.flatMap(candidate => candidate.content).join(' '))
      .toContain('explicit QS-authored planned-workout');
  });
});

describe('COROS connected-service policy', () => {
  it('documents COROS Health collection, retention, active account, destinations, and echo protection', () => {
    const topic = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_COROS_DATA_FRAGMENT);

    const content = topic?.content.join(' ') || '';

    expect(topic?.title).toBe('COROS Data');
    expect(content).toContain('daily Health metrics');
    expect(content).toContain('authenticated Health workspace');
    expect(content).toContain('replaces opaque account keys with local account ordinals');
    expect(content).toContain('does not save a preferred source or calculate a cross-provider average');
    expect(content).toContain('detailed HRV samples with an interval mean heart rate');
    expect(content).toContain('referenced from Health instead of copied');
    expect(content).toContain('recoverable legacy Sleep copies can remain until the guarded migration completes');
    expect(content).toContain('calorie field remains provider-native');
    expect(content).toContain('Disconnecting COROS stops future daily Health and sleep imports');
    expect(content).toContain('Deleting your Quantified Self account recursively removes');
    expect(content).toContain('active COROS connection');
    expect(content).toContain('collision-checked partner workout identities');
    expect(content).toContain('exact returned COROS planWorkoutId');
    expect(content).toContain('separately enable COROS Training plan sync or send a standalone workout');
    expect(content).toContain('automatically send new Garmin/Suunto/Wahoo FIT activities');
    expect(content).toContain('Eligible connected Pro users can also send');
    expect(content).toContain('selected GPX/FIT route');
    expect(content).toContain('saved Suunto route delivery');
    expect(content).toContain('Selected route files are parsed and converted to GPX in memory');
    expect(content).toContain('exact-file and semantic FIT fingerprints');
    expect(content).toContain('without storing a duplicate event');
    expect(content).toContain('expire after about 120 days');
  });
});

describe('MCP client access policy', () => {
  it('documents scope, redaction, credential, revocation, and recipient-retention boundaries', () => {
    const topic = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_MCP_CLIENTS_FRAGMENT);

    const content = topic?.content.join(' ') || '';

    expect(topic?.title).toBe('MCP Client Access');
    expect(topic?.summary).toContain('body-measurement');
    expect(content).toContain('only the capabilities you approve');
    expect(content).toContain('Training plan/workout and delivery changes additionally require a bounded preview');
    expect(content).toContain(
      'excludes precise latitude/longitude and first-class body-measurement metrics',
    );
    expect(content).toContain('up to 25 explicitly selected canonical numeric Sports Lib metrics');
    expect(content).toContain('processing-bounded all-history scan');
    expect(content).toContain('Oversized rankings fail instead of returning a partial result');
    expect(content).toContain('jump count is not treated as jump quality');
    expect(content).toContain('Metric permission');
    expect(content).toContain('TSS-based Training impact');
    expect(content).toContain('up to 32 exact activity references');
    expect(content).toContain('one or two dated UTC Training-day outcomes');
    expect(content).toContain('models sustained load rather than measured physiological adaptation');
    expect(content).toContain('Body-measurement permission');
    expect(content).toContain('Activity locations and event changes depend on activity details');
    expect(content).toContain('Event changes');
    expect(content).toContain('bounded body-measurement history');
    expect(content).toContain('provider or manual canonical Health Weight point measurements');
    expect(content).toContain('Workout profile Weight is excluded because it is not a weigh-in');
    expect(content).toContain('identity-free day, week, or month values');
    expect(content).toContain('range of at most 366 days');
    expect(content).toContain('exact source measurement timestamps');
    expect(content).toContain('provider/device metadata');
    expect(content).toContain('bounded chart-ready streams');
    expect(content).toContain('parent event tags');
    expect(content).toContain('1–10 exact case-insensitive tags');
    expect(content).toContain('Activities from the same event share tags');
    expect(content).toContain('personal, health, or location context');
    expect(content).toContain('untrusted labels');
    expect(content).toContain('Tag reads select only the event tag fields');
    expect(content).toContain('separate internal ID fields');
    expect(content).toContain('signed-in application link retains its normal event route');
    expect(content).toContain('built-in Assistant can read current tags only after its separate default-off');
    expect(content).toContain('discover canonical Sports Lib activity types');
    expect(content).toContain('filter bounded newest-first scans');
    expect(content).toContain('explicit IANA timezone');
    expect(content).toContain('case-insensitive part of the route name');
    expect(content).toContain('does not create a reparse, backfill, cache');
    expect(content).toContain('imported device/provider source keys');
    expect(content).toContain('MTB jump measurements');
    expect(content).toContain('Activity-location permission');
    expect(content).toContain('exact activity start/end and MTB jump coordinates');
    expect(content).toContain('nearby-activity searches');
    expect(content).toContain('home, workplace, frequent trailhead');
    expect(content).toContain('Saved-route summary permission');
    expect(content).toContain('Saved-route location permission');
    expect(content).toContain('simplified polyline preview geometry');
    expect(content).toContain('segment endpoints');
    expect(content).toContain('nearby-route search');
    expect(content).toContain('waypoint coordinates');
    expect(content).toContain('Activity and saved-route location permissions are independent');
    expect(content).toContain('only the location text to Mapbox for forward geocoding');
    expect(content).toContain('activity data, route data, account identifiers');
    expect(content).toContain('Original files');
    expect(content).toContain('full-resolution recordings');
    expect(content).toContain('Health metrics permission');
    expect(content).toContain('Body composition additionally requires Body measurements');
    expect(content).toContain('existing grants are not expanded automatically');
    expect(content).toContain('UTC sample times and provider names');
    expect(content).toContain('raw sleep-stage intervals');
    expect(content).toContain('one-call sleep trend');
    expect(content).toContain('preferred daily report');
    expect(content).toContain('latest completed non-nap sleep');
    expect(content).toContain('average/overnight HRV');
    expect(content).toContain('average/minimum sleep heart rate');
    expect(content).toContain('current-versus-usual equivalent 28-day Training totals');
    expect(content).toContain('same live UTC-day Readiness used by Dashboard Today');
    expect(content).toContain('seven-day HRV average and same-source 60-day personal range');
    expect(content).toContain('missing or insufficient-history states');
    expect(content).toContain('does not change the UTC scoring boundary');
    expect(content).toContain('workout plans, and medical advice');
    expect(content).toContain('stored server-side only as hashes');
    expect(content).toContain('becomes active and appears in Connections only after');
    expect(content).toContain('same exact verified client identity');
    expect(content).toContain('leaves its current grant usable');
    expect(content).toContain('rather than creating another logical connection');
    expect(content).toContain('Failed or abandoned reauthorization does not replace');
    expect(content).toContain('Connections -> MCP');
    expect(content).toContain('standard server-to-server token-revocation endpoint');
    expect(content).toContain('Disconnect in Connections remains the authoritative control');
    expect(content).toContain('any older duplicate records');
    expect(content).toContain('without affecting other MCP clients');
    expect(content).toContain('retain data it already received');
  });
});

describe('Garmin and Suunto manual route delivery policy', () => {
  it('documents selected GPX/FIT route delivery and the destination conversion behavior', () => {
    const garminContent = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_GARMIN_DATA_FRAGMENT)?.content.join(' ') || '';

    const suuntoContent = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(candidate => candidate.id === POLICIES_SUUNTO_DATA_FRAGMENT)?.content.join(' ') || '';

    expect(garminContent).toContain('explicitly select a GPX/FIT route file in Garmin Services');
    expect(garminContent).toContain('does not create or retain a Quantified Self route or Garmin delivery metadata');
    expect(suuntoContent).toContain('saved or selected GPX/FIT route to Suunto');
    expect(suuntoContent).toContain('selected FIT routes and saved routes are converted to a compatible GPX route in memory');
    expect(suuntoContent).toContain('Direct selected-file route delivery does not create or retain a Quantified Self route');
    expect(suuntoContent).toContain('Eligible connected Pro users can also select COROS');
  });
});

describe('Suunto Health policy', () => {
  it('states the collection, separation, retention, and deletion boundaries', () => {
    const topic = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(item => item.id === POLICIES_SUUNTO_DATA_FRAGMENT);

    const content = topic?.content.join(' ') || '';

    expect(content).toContain('Connected accounts can also import available 24/7');
    expect(content).toContain('separate from workout FIT metrics and Sleep sessions');
    expect(content).toContain('raw Health webhook samples are not stored');
    expect(content).toContain('authenticated Health workspace');
    expect(content).toContain('replaces opaque account keys with local account ordinals');
    expect(content).toContain('Disconnecting Suunto stops future');
    expect(content).toContain('Deleting your Quantified Self account removes');
  });
});

describe('Garmin Health policy', () => {
  it('documents the source-separated Health workspace presentation', () => {
    const content = CONNECTED_SERVICES_POLICY_SECTION.topics
      .find(item => item.id === POLICIES_GARMIN_DATA_FRAGMENT)?.content.join(' ') || '';

    expect(content).toContain('authenticated Health workspace');
    expect(content).toContain('replaces opaque account keys with local account ordinals');
    expect(content).toContain('does not save a preferred source or calculate a cross-provider average');
  });
});

describe('workout context Health policy', () => {
  it('documents manual Health storage and the on-demand, identity-free workout projection', () => {
    const content = CONNECTED_SERVICES_POLICY_SECTION.content.join(' ');

    expect(content).toContain('Manual Health measurements');
    expect(content).toContain('add, edit, and delete Weight, VO₂ max, body fat, blood pressure, muscle mass, body water percentage, bone mass, and blood oxygen (SpO₂) measurements');
    expect(content).toContain('systolic and diastolic together with any pulse');
    expect(content).toContain('Account deletion removes them');
    expect(content).toContain('Workout context in Health');
    expect(content).toContain('profile context rather than a weigh-in');
    expect(content).toContain('active provider-filtered view has no provider or manual Health Weight');
    expect(content).toContain('never plotted as a weigh-in');
    expect(content).toContain('separate by provider, local account label, and discipline');
    expect(content).toContain('do not copy workout values into Health storage');
    expect(content).toContain('excludes workout identifiers, names, locations, provider account IDs, and raw creator details');
  });
});

describe('Manual Training HR disclosure', () => {
  it('discloses manual HR calibration and formula under independent Training permissions', () => {
    const copy = JSON.stringify(CONNECTED_SERVICES_POLICY_SECTION);
    expect(copy).toContain('threshold/resting/maximum HR'); expect(copy).toContain('HR formula');
    expect(copy).toContain('training-thresholds:read'); expect(copy).toContain('training-thresholds:write');
    expect(copy).toContain('Health history'); expect(copy).toContain('client-approved Apply for future workouts');
  });
});
