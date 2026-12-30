import { FitEncoder } from 'fit-file-parser/encoder';
import { describe, expect, it, vi } from 'vitest';
import { describeFIT } from './store';
import { createCOROSActivityFITFixture } from '../../test-utils/coros-activity-fit';

vi.unmock('@sports-alliance/sports-lib');

function updateFixtureCRC(fit: Buffer): Buffer {
  fit.writeUInt32LE(fit.length - 16, 4); // 14-byte header and two-byte file CRC.
  fit.writeUInt16LE(FitEncoder.calculateCRC(fit.subarray(0, 12)), 12);
  fit.writeUInt16LE(FitEncoder.calculateCRC(fit.subarray(0, -2)), fit.length - 2);

  return fit;
}

describe('recording review', () => {
  it('reads the recorded sport and mapped Wahoo category from actual FIT bytes', async () => {
    const summary = await describeFIT(createCOROSActivityFITFixture({ sport: 1 }), 'Run.fit', 'wahoo');
    expect(summary.name).toBe('Run.fit');
    expect(summary.sport).toContain('Running');
    expect(summary.warnings).toContain('Wahoo activity category: RUNNING.');
  });
  it.each([false, true])('shows the Fishing GPS fallback notice without changing the source sport (GPS=%s)', async withGPS => {
    const input = createCOROSActivityFITFixture({ sport: 29, withGPS }), original = Buffer.from(input);
    const summary = await describeFIT(input, 'Fishing.fit', 'coros');
    expect(summary.sport).toBe('Fishing');
    expect(summary.warnings).toEqual(['COROS receives eligible GPS Fishing as GPS Cardio.']);
    expect(input).toEqual(original);
  });
  it.each([false, true])('shows Diving-to-Generic and depth display notices without requiring GPS (GPS=%s)', async withGPS => {
    const input = createCOROSActivityFITFixture({ sport: 53, withGPS, withDepth: true }), original = Buffer.from(input);
    const summary = await describeFIT(input, 'Dive.fit', 'coros');
    expect(summary.sport).toBe('Diving');
    expect(summary.warnings).toEqual(['COROS receives eligible Diving as Generic, with or without GPS. Depth stays in the FIT, but COROS may not display it or a dive profile.']);
    expect(input).toEqual(original);
  });
  it.each([[4, 14], [18, 0], [18, undefined]])('shows the Generic fallback for sport %i / sub-sport %s without changing the source', async (sport, subSport) => {
    for (const withGPS of [false, true]) {
      const input = createCOROSActivityFITFixture({ sport, subSport, withSubSport: subSport !== undefined, withGPS });
      const original = Buffer.from(input);
      const summary = await describeFIT(input, 'Activity.fit', 'coros');
      expect(summary.sport).toBe(sport === 4 ? 'Indoor Rowing' : 'Multisport');
      expect(summary.warnings).toEqual([sport === 4
        ? 'COROS receives eligible Indoor Rowing as Generic, with or without GPS.'
        : 'COROS receives eligible single-session Multisport as Generic, with or without GPS.']);
      expect(input).toEqual(original);
    }
  });
  it.each([false, true])('shows the Ice Skating fallback without changing its source or requiring GPS (GPS=%s)', async withGPS => {
    const input = createCOROSActivityFITFixture({ sport: 33, withGPS }), original = Buffer.from(input);
    const summary = await describeFIT(input, 'Activity.fit', 'coros');
    expect(summary.sport).toBe('Ice Skating');
    expect(summary.warnings).toEqual(['COROS receives eligible Ice Skating as Generic, with or without GPS.']);
    expect(input).toEqual(original);
  });
  it.each([undefined, 0])('shows the Mobility fallback for sub-sport %s with or without GPS', async subSport => {
    for (const withGPS of [false, true]) {
      const input = createCOROSActivityFITFixture({ sport: 86, subSport, withSubSport: subSport !== undefined, withGPS });
      const original = Buffer.from(input);
      const summary = await describeFIT(input, 'Mobility.fit', 'coros');
      expect(summary.sport).toBe('Mobility');
      expect(summary.warnings).toEqual(['COROS receives eligible Mobility as Generic, with or without GPS.']);
      expect(input).toEqual(original);
    }
  });
  it.each([[29, 0], [53, 0], [4, 14], [18, 0], [33, 0], [86, 0]])('does not advertise a single-session fallback for multi-session sport %i', async (sport, subSport) => {
    const summary = await describeFIT(createCOROSActivityFITFixture({ sport, subSport, withSubSport: true, sessionCount: 2 }), 'Multi.fit', 'coros');
    expect(summary.warnings).toEqual([]);
  });
  it.each(['suunto', 'wahoo'] as const)('keeps %s previews free of COROS-specific notices', async provider => {
    for (const [sport, subSport] of [[29, 0], [53, 0], [4, 14], [18, 0], [33, 0], [86, 0]]) {
      const summary = await describeFIT(createCOROSActivityFITFixture({ sport, subSport, withSubSport: true }), 'Activity.fit', provider);
      const wahooCategory = sport === 4 ? 'FE_ROWER' : sport === 18 ? 'MULTISPORT' : sport === 33 ? 'SKATING_ICE' : undefined;
      expect(summary.warnings).toEqual(provider === 'wahoo' && wahooCategory ? [`Wahoo activity category: ${wahooCategory}.`] : []);
    }
  });
  it.each([1, 5, 85])('leaves unrelated sport %i previews unchanged', async sport => {
    const summary = await describeFIT(createCOROSActivityFITFixture({ sport }), 'Activity.fit', 'coros');
    expect(summary.warnings).toEqual([]);
  });
  it.each([[4, undefined], [4, 0], [4, 20], [4, 26], [18, 80], [18, 255], [33, 80], [33, 255], [86, 80], [86, 81], [86, 255]])('does not advertise an unverified sub-type (%i/%s)', async (sport, subSport) => {
    const summary = await describeFIT(createCOROSActivityFITFixture({ sport, subSport, withSubSport: subSport !== undefined }), 'Activity.fit', 'coros');
    expect(summary.warnings).toEqual([]);
  });
  it('rejects a course even when it contains session-like recording messages', async () => {
    const course = createCOROSActivityFITFixture({ headerSize: 14 });
    course[27] = 6; // Synthetic file_id type, after its fixed definition and data header.
    await expect(describeFIT(updateFixtureCRC(course), 'Course.fit', 'wahoo')).rejects.toMatchObject({
      code: 'invalid-argument', message: 'Choose a recorded activity FIT. Send course files from Routes.',
      diagnostic: { validationCheck: 'file_id_not_activity', fitFileType: 6 },
    });
  });

  it.each([
    ['file_id_missing', (fit: Buffer) => {
      fit[17] = 3;

      return fit;
    }],
    ['file_id_multiple', (fit: Buffer) => Buffer.concat([fit.subarray(0, 30), fit.subarray(26, 30), fit.subarray(30)])],
    ['file_id_type_missing', (fit: Buffer) => {
      fit[20] = 9;

      return fit;
    }],
    ['file_id_type_invalid', (fit: Buffer) => {
      fit[27] = 255;

      return fit;
    }],
    ['fit_invalid_timestamp', (fit: Buffer) => {
      fit[38] = 0x85;

      return fit;
    }], // Signed type on the Session timestamp.
  ] as const)('reports the exact recording check %s', async (validationCheck, mutate) => {
    // The synthetic summary-only fixture places File ID first and Session second.
    const fit = updateFixtureCRC(mutate(createCOROSActivityFITFixture({ headerSize: 14, summaryOnly: true })));
    await expect(describeFIT(fit, 'Broken.fit', 'suunto')).rejects.toMatchObject({
      code: 'invalid-argument', diagnostic: { validationCheck },
    });
  });

  it('reports the FIT reader checksum failure before confirmation', async () => {
    const fit = createCOROSActivityFITFixture();
    fit[fit.length - 1] ^= 0xff;
    await expect(describeFIT(fit, 'Broken.fit', 'suunto')).rejects.toMatchObject({
      code: 'invalid-argument', diagnostic: { validationCheck: 'fit_message_reader', fitReaderCode: 'invalid_crc' },
    });
  });
});
