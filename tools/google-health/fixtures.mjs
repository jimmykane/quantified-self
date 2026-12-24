import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvalidGoogleRecording, parseGoogleRecording } from '../../functions/lib/functions/src/google-health/workout.js';
import { parseActivityFilePayload } from '../../functions/lib/functions/src/shared/activity-file-parser.js';
import { createParsingOptions } from '../../functions/lib/shared/parsing-options.js';
import { inspectExport } from './compare.mjs';

// The npm package excludes Google's samples. Read the original blobs without modifying either checkout.
const revision = 'feb7b95fd7dde655528e96a29fd46a2471c5b6ed';

export async function validateFixtures() {
  const cwd = fileURLToPath(new URL('../..', import.meta.url));
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' }).trim();
  const repo = process.env.QS_SPORTS_LIB_REPO || resolve(dirname(common), '..', 'sports-lib');

  const read = name => execFileSync('git', ['-C', repo, 'cat-file', 'blob', revision + ':samples/tcx/google-health/' + name + '.tcx'],
    { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });

  const gps = read('gpsTCX'), indoor = read('indoorTCX'), multi = read('multiLapTCX');
  const extensions = read('extensionsTCX'), guide = read('workoutGuide');
  const lapless = indoor.toString().match(/<Activity\b[\s\S]+?<\/Activity>/)[0];

  const mixed = ['<Activities>', '</Activities>'].map((tag, i) =>
    Buffer.from(gps.toString().replace(tag, i ? lapless + tag : tag + lapless)));

  const summary = Buffer.from(gps.toString().replace(/<Track>[\s\S]+?<\/Track>/, ''));

  for (const defaults of [true, false]) {
    const parse = bytes => parseActivityFilePayload(bytes, 'tcx',
      createParsingOptions(defaults ? {} : { tcx: { inferIndoorWithoutPosition: false } }));

    for (const bytes of [gps, summary]) {
      const ride = (await parse(bytes)).getFirstActivity();
      assert.equal(ride.getDuration().getValue(), 1178);
      assert.equal(ride.getDistance().getValue(), 3147.752);
      assert.equal(ride.hasPositionData(), bytes === gps);

      if (bytes === gps) assert.deepEqual(ride.getStreamData('Heart Rate').filter(Number.isFinite), [112, 112]);
    }

    await assert.rejects(parse(indoor), { code: 'EVENT_EMPTY_ERROR' });

    for (const input of mixed) await assert.rejects(parse(input), { code: 'PARSING_LIB_ERROR' });
    const run = (await parse(multi)).getFirstActivity();
    assert.equal(run.getLaps().length, 2);
    assert.deepEqual(run.getStreamData('Heart Rate').filter(Number.isFinite), [120, 140]);
    const ext = (await parse(extensions)).getFirstActivity();
    assert.equal(ext.type, defaults ? 'Indoor Running' : 'Running');
    assert.deepEqual(ext.getStreamData('Cadence'), [null, 85, 86]);
    assert.equal(ext.getStreamData('Speed')[1], 3.125);
    assert.equal(ext.getStreamData('Power')[1], 240);
    const guided = (await parse(guide)).getFirstActivity();
    assert.equal(guided.getDuration().getValue(), 1800);
    assert.equal(guided.getDistance().getValue(), 5000);
    assert.equal(guided.getStreamData('Latitude').filter(Number.isFinite).length, 1);
  }

  assert.equal(await parseGoogleRecording(indoor), null);

  const importedSummary = await parseGoogleRecording(summary);
  assert.ok(importedSummary);
  assert.deepEqual(importedSummary.samples, {});
  assert.equal(importedSummary.event.getFirstActivity().getDuration().getValue(), 1178);
  assert.equal(importedSummary.event.getFirstActivity().getDistance().getValue(), 3147.752);
  assert.equal(importedSummary.event.getFirstActivity().getAllStreams().length, 0);
  assert.deepEqual(importedSummary.bytes, summary);

  for (const bytes of mixed) await assert.rejects(parseGoogleRecording(bytes), InvalidGoogleRecording);

  for (const bytes of [gps, multi, extensions, guide]) {
    assert.ok(await parseGoogleRecording(bytes));

    const comparison = await inspectExport(bytes, {});

    for (const mode of [comparison.default, comparison.preserveSport]) {
      assert.equal(mode.outcome, 'parsed');

      for (const stream of Object.values(mode.legs[0].streams)) assert.equal(stream.matched, stream.raw);
    }
  }

  return { outcome: 'passed', publicFiles: 5, derivedCases: 3, configurations: 2 };
}
