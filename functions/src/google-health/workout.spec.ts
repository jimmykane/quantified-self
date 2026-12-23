import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { GoogleHealthError } from './client';
import { downloadGoogleRecording, InvalidGoogleRecording, parseGoogleRecording } from './workout';

const start = '2026-03-01T10:00:00Z';

const track = `<Track><Trackpoint><Time>${start}</Time><HeartRateBpm><Value>124</Value></HeartRateBpm></Trackpoint>
  <Trackpoint><Time>2026-03-01T10:01:00Z</Time><HeartRateBpm><Value>128</Value></HeartRateBpm></Trackpoint></Track>`;

const latitude = '<LatitudeDegrees>51.5</LatitudeDegrees>';
const longitude = '<LongitudeDegrees>-0.1</LongitudeDegrees>';

function position(time: string, coordinates: string) {
  return `<Trackpoint><Time>${time}</Time><Position>${coordinates}</Position></Trackpoint>`;
}

function tcx(data = '') {
  return Buffer.from(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
    <Activities><Activity Sport="Running"><Id>${start}</Id><Lap StartTime="${start}">
    <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>100</DistanceMeters><Calories>7</Calories>
    <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>${data}
    </Lap></Activity></Activities></TrainingCenterDatabase>`);
}

describe('Google Health media', () => {
  it.each([
    ['latitude only', position(start, latitude)],
    ['longitude only', position(start, longitude)],
    ['staggered coordinates', position(start, latitude) + position('2026-03-01T10:00:01Z', longitude)],
    ['different timestamps in the same second', position(start, latitude) + position('2026-03-01T10:00:00.250Z', longitude)],
  ])('tries partialData when the standard export has %s', async (_label, points) => {
    const standard = tcx(`<Track>${points}</Track>`);
    const partial = tcx(track);
    const download = vi.fn().mockResolvedValueOnce(standard).mockResolvedValueOnce(partial);

    expect(await parseGoogleRecording(standard)).toMatchObject({ samples: {} });
    const recording = await downloadGoogleRecording(true, download);
    expect(download.mock.calls).toEqual([[false], [true]]);
    expect(recording?.bytes).toBe(partial);
    expect(recording?.samples).toEqual({ 'Heart Rate': 2 });
  });

  it('counts only paired coordinates and keeps a usable standard recording', async () => {
    const points = position(start, latitude) + position('2026-03-01T10:00:01Z', latitude + longitude)
      + position('2026-03-01T10:00:02Z', longitude);

    const download = vi.fn().mockResolvedValue(tcx(`<Track>${points}</Track>`));
    const recording = await downloadGoogleRecording(true, download);
    expect(recording?.samples).toMatchObject({ Latitude: 1, Longitude: 1 });
    expect(download).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('keeps independent sensor samples without treating a lone coordinate as GPS', async () => {
    const standard = tcx(track.replace('<HeartRateBpm>', `<Position>${latitude}</Position><HeartRateBpm>`));
    const download = vi.fn().mockResolvedValue(standard);
    const recording = await downloadGoogleRecording(true, download);
    expect(recording?.samples).toEqual({ 'Heart Rate': 2 });
    expect(recording?.bytes).toBe(standard);
    expect(download).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('retains the standard summary when neither variant contains usable sensor samples', async () => {
    const standard = tcx(`<Track>${position(start, latitude)}</Track>`);

    const download = vi.fn().mockResolvedValueOnce(standard)
      .mockResolvedValueOnce(tcx(`<Track>${position(start, longitude)}</Track>`));

    expect(await downloadGoogleRecording(undefined, download)).toMatchObject({ bytes: standard, samples: {} });
    expect(download.mock.calls).toEqual([[false], [true]]);
  });

  it('retains the sport and samples without GPS and requests only one variant when known', async () => {
    const download = vi.fn().mockResolvedValue(tcx(track));
    const result = await downloadGoogleRecording(false, download);
    expect(download).toHaveBeenCalledExactlyOnceWith(true);
    expect(result?.event.getActivities()[0].type).toBe('Running');
    expect(result?.samples['Heart Rate']).toBeGreaterThan(0);
  });
  it.each(['', `<Track><Trackpoint><Time>${start}</Time></Trackpoint>
    <Trackpoint><Time>2026-03-01T10:01:00Z</Time></Trackpoint></Track>`])('retains timed lap summaries with no samples', async data => {
    const bytes = tcx(data);
    const download = vi.fn().mockResolvedValue(bytes);
    const recording = await downloadGoogleRecording(undefined, download);
    expect(recording).toMatchObject({ bytes, samples: {} });
    expect(download.mock.calls).toEqual([[false], [true]]);
    const activity = recording!.event.getFirstActivity();
    expect(activity.getDuration()?.getValue()).toBe(60);
    expect(activity.getDistance()?.getValue()).toBe(100);
    expect(activity.getStat('Energy')?.getValue()).toBe(7);
    expect(activity.getAllStreams()).toHaveLength(0);
  });

  it('accepts a known non-GPS summary with zero distance and keeps its verified sport', async () => {
    const bytes = Buffer.from(tcx().toString().replace('Sport="Running"', 'Sport="Other"')
      .replace('<DistanceMeters>100', '<DistanceMeters>0'));

    const download = vi.fn().mockResolvedValue(bytes);
    const recording = await downloadGoogleRecording(false, download, 'WALKING');
    expect(recording).toMatchObject({ bytes, samples: {} });
    expect(recording?.event.getFirstActivity().type).toBe('Walking');
    expect(recording?.event.getFirstActivity().getDuration()?.getValue()).toBe(60);
    expect(recording?.event.getFirstActivity().getDistance()?.getValue()).toBe(0);
    expect(download).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('uses the partial summary when the standard export only has a dated activity', async () => {
    const lapless = Buffer.from(tcx().toString().replace(/<Lap[\s\S]+?<\/Lap>/, '<Notes>Strength</Notes>'));
    const summary = tcx();
    const download = vi.fn().mockResolvedValueOnce(lapless).mockResolvedValueOnce(summary);
    expect(await downloadGoogleRecording(true, download)).toMatchObject({ bytes: summary, samples: {} });
    expect(download.mock.calls).toEqual([[false], [true]]);
  });

  it('keeps a valid standard summary if partial data is unavailable, but propagates permission failures', async () => {
    const summary = tcx();
    const download = vi.fn().mockResolvedValueOnce(summary).mockRejectedValueOnce(new GoogleHealthError('unavailable'));
    expect(await downloadGoogleRecording(true, download)).toMatchObject({ bytes: summary, samples: {} });
    const denied = vi.fn().mockResolvedValueOnce(summary).mockRejectedValueOnce(new GoogleHealthError('forbidden'));
    await expect(downloadGoogleRecording(true, denied)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it.each([
    { name: 'offset-free start', standard: Buffer.from(tcx().toString().replaceAll(start, '2026-03-01T10:00:00')) },
    { name: 'offset-free later lap', standard: Buffer.from(tcx().toString().replace('</Activity>',
      '<Lap StartTime="2026-03-01T10:01:00"><TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>25</DistanceMeters></Lap></Activity>')) },
    { name: 'negative distance', standard: Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>-10')) },
  ])('tries partial media when the standard summary contains $name', async ({ standard }) => {
    const partial = tcx(track);
    const download = vi.fn().mockResolvedValueOnce(standard).mockResolvedValueOnce(partial);
    expect(await downloadGoogleRecording(true, download)).toMatchObject({ bytes: partial, samples: { 'Heart Rate': 2 } });
    expect(download.mock.calls).toEqual([[false], [true]]);
  });

  it('surfaces a malformed standard summary when partial media has no sufficient recording', async () => {
    const invalid = Buffer.from(tcx().toString().replaceAll(start, '2026-03-01T10:00:00'));
    const lapless = Buffer.from(tcx().toString().replace(/<Lap[\s\S]+?<\/Lap>/, '<Notes>Strength</Notes>'));
    const download = vi.fn().mockResolvedValueOnce(invalid).mockResolvedValueOnce(lapless);
    await expect(downloadGoogleRecording(true, download)).rejects.toBeInstanceOf(InvalidGoogleRecording);
    expect(download.mock.calls).toEqual([[false], [true]]);
  });

  it('selects a valid summary from either variant when only the other summary is malformed', async () => {
    const invalid = Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>-10'));
    const summary = tcx();

    for (const [standard, partial] of [[invalid, summary], [summary, invalid]]) {
      const download = vi.fn().mockResolvedValueOnce(standard).mockResolvedValueOnce(partial);
      expect(await downloadGoogleRecording(true, download)).toMatchObject({ bytes: summary, samples: {} });
      expect(download.mock.calls).toEqual([[false], [true]]);
    }
  });

  it('does not mask permission or transient unavailable errors when a rejected summary has no replacement', async () => {
    const invalid = Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>-10'));

    for (const code of ['forbidden', 'unavailable'] as const) {
      const download = vi.fn().mockResolvedValueOnce(invalid).mockRejectedValueOnce(new GoogleHealthError(code));
      await expect(downloadGoogleRecording(true, download)).rejects.toMatchObject({ code });
      expect(download.mock.calls).toEqual([[false], [true]]);
    }
  });

  it('continues to reject malformed XML or mixed lapless standard exports without requesting partial media', async () => {
    const mixed = Buffer.from(tcx(track).toString().replace('</Activities>', '<Activity Sport="Biking"/></Activities>'));

    for (const bytes of [Buffer.from('<broken>'), mixed]) {
      const download = vi.fn().mockResolvedValueOnce(bytes).mockResolvedValueOnce(tcx(track));
      await expect(downloadGoogleRecording(true, download)).rejects.toBeInstanceOf(InvalidGoogleRecording);
      expect(download).toHaveBeenCalledExactlyOnceWith(false);
    }
  });

  it.each([
    ['missing lap time', (bytes: string) => bytes.replace(` StartTime="${start}"`, '')],
    ['zero duration', (bytes: string) => bytes.replace('<TotalTimeSeconds>60', '<TotalTimeSeconds>0')],
  ] as const)('does not save a summary with %s', async (_label, modify) => {
    const result = await parseGoogleRecording(Buffer.from(modify(tcx().toString())));
    expect(result).toBeNull();
  });

  it.each([
    ['negative duration', (bytes: string) => bytes.replace('<TotalTimeSeconds>60', '<TotalTimeSeconds>-60')],
    ['invalid calendar date', (bytes: string) => bytes.replaceAll(start, '2026-02-31T10:00:00Z')],
    ['ambiguous local lap time', (bytes: string) => bytes.replaceAll(start, '2026-03-01T10:00:00')],
  ] as const)('rejects a malformed summary with %s', async (_label, modify) => {
    const bytes = Buffer.from(modify(tcx().toString()));
    await expect(parseGoogleRecording(bytes)).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });

  it.each([
    ['ambiguous second lap start', ' StartTime="2026-03-01T10:01:00"', ''],
    ['ambiguous second lap end point', ' StartTime="2026-03-01T10:01:00Z"',
      '<Track><Trackpoint><Time>2026-03-01T10:02:30</Time></Trackpoint></Track>'],
    ['ambiguous second lap fallback start', '',
      '<Track><Trackpoint><Time>2026-03-01T10:01:00</Time></Trackpoint></Track>'],
  ])('does not save a multi-lap summary with %s', async (_label, time, points) => {
    const second = `<Lap${time}><TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>25</DistanceMeters>${points}</Lap>`;
    const bytes = Buffer.from(tcx().toString().replace('</Activity>', `${second}</Activity>`));
    await expect(parseGoogleRecording(bytes)).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });

  it.each([
    ['explicit offset', ' StartTime="2026-03-01T11:01:00+01:00"', ''],
    ['timed point fallback', '', '<Track><Trackpoint><Time>2026-03-01T10:01:00Z</Time></Trackpoint></Track>'],
  ])('accepts a multi-lap summary with a valid second lap %s', async (_label, time, points) => {
    const second = `<Lap${time}><TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>25</DistanceMeters>${points}</Lap>`;
    const bytes = Buffer.from(tcx().toString().replace('</Activity>', `${second}</Activity>`));
    const result = await parseGoogleRecording(bytes);
    const activity = result?.event.getFirstActivity();
    expect(result).toMatchObject({ samples: {} });
    expect(activity?.getLaps()).toHaveLength(2);
    expect(activity?.startDate).toEqual(new Date(start));
    expect(activity?.endDate).toEqual(new Date('2026-03-01T10:02:00Z'));
    expect(activity?.getDuration()?.getValue()).toBe(120);
    expect(activity?.getDistance()?.getValue()).toBe(125);
  });

  it.each(['', ' xmlns="urn:test"'])('ignores a nested unowned lap with ambiguous timing (%s)', async namespace => {
    const extension = `<Extensions><Lap${namespace} StartTime="2026-03-01T10:02:00">
      <Track><Trackpoint><Time>2026-03-01T10:02:00</Time></Trackpoint></Track></Lap></Extensions>`;

    const recording = await parseGoogleRecording(tcx(extension));
    expect(recording).toMatchObject({ samples: {} });
    const activity = recording?.event.getFirstActivity();
    expect(activity?.startDate).toEqual(new Date(start));
    expect(activity?.endDate).toEqual(new Date('2026-03-01T10:01:00Z'));
    expect(activity?.getLaps()).toHaveLength(1);
    expect(activity?.getDuration()?.getValue()).toBe(60);
  });

  it('does not use a timestamp from an unowned lap to accept a summary without a source start', async () => {
    const extension = `<Extensions><Lap xmlns="urn:test" StartTime="2026-03-01T10:02:00Z">
      <Track><Trackpoint><Time>2026-03-01T10:02:00Z</Time></Trackpoint></Track></Lap></Extensions>`;

    const bytes = Buffer.from(tcx(extension).toString().replace(` StartTime="${start}"`, ''));
    expect(await parseGoogleRecording(bytes)).toBeNull();
  });

  it('does not save a positive-duration summary when another source lap has a negative timer', async () => {
    const second = '<Lap StartTime="2026-03-01T10:02:00Z"><TotalTimeSeconds>-1</TotalTimeSeconds><DistanceMeters>25</DistanceMeters></Lap>';
    const bytes = Buffer.from(tcx().toString().replace('</Activity>', `${second}</Activity>`));
    await expect(parseGoogleRecording(bytes)).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });

  it('preserves a timed summary with a trailing zero-duration lap', async () => {
    const second = '<Lap StartTime="2026-03-01T10:01:00Z"><TotalTimeSeconds>0</TotalTimeSeconds><DistanceMeters>0</DistanceMeters></Lap>';
    const bytes = Buffer.from(tcx().toString().replace('</Activity>', `${second}</Activity>`));
    const recording = await parseGoogleRecording(bytes);
    expect(recording).toMatchObject({ samples: {} });
    expect(recording?.event.getFirstActivity().getDuration()?.getValue()).toBe(60);
  });

  it.each([
    ['negative distance', (bytes: string) => bytes.replace('<DistanceMeters>100', '<DistanceMeters>-10')],
    ['negative calories', (bytes: string) => bytes.replace('<Calories>7', '<Calories>-10')],
    ['nonfinite calories', (bytes: string) => bytes.replace('<Calories>7', '<Calories>Infinity')],
    ['negative average heart rate', (bytes: string) => bytes.replace('</Lap>', '<AverageHeartRateBpm><Value>-10</Value></AverageHeartRateBpm></Lap>')],
    ['negative maximum heart rate', (bytes: string) => bytes.replace('</Lap>', '<MaximumHeartRateBpm><Value>-10</Value></MaximumHeartRateBpm></Lap>')],
  ] as const)('rejects a timed summary containing %s', async (_label, modify) => {
    const bytes = Buffer.from(modify(tcx().toString()));
    await expect(parseGoogleRecording(bytes)).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });

  it('accepts a timed summary that legitimately contains zero distance and calories', async () => {
    const bytes = Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>0')
      .replace('<Calories>7', '<Calories>0'));

    const recording = await parseGoogleRecording(bytes);
    expect(recording).toMatchObject({ samples: {} });
    expect(recording?.event.getFirstActivity().getDistance()?.getValue()).toBe(0);
    expect(recording?.event.getFirstActivity().getDuration()?.getValue()).toBe(60);
  });
  it('recovers detail from partialData and never retries a permission failure as a partial export', async () => {
    const download = vi.fn().mockResolvedValueOnce(tcx()).mockResolvedValueOnce(tcx(track));
    expect(await downloadGoogleRecording(true, download)).not.toBeNull();
    const denied = vi.fn().mockRejectedValue(new GoogleHealthError('forbidden'));
    await expect(downloadGoogleRecording(true, denied)).rejects.toMatchObject({ code: 'forbidden' });
    expect(denied).toHaveBeenCalledTimes(1);
  });
  it('skips a stamped lapless Google activity but rejects a document without activities', async () => {
    const lapless = tcx().toString().replace(/<Lap[\s\S]+?<\/Lap>/, '<Notes>Strength</Notes>');

    expect(await parseGoogleRecording(Buffer.from(lapless))).toBeNull();
    await expect(parseGoogleRecording(Buffer.from('<TrainingCenterDatabase/>'))).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });

  it('rejects malformed or mixed lapless activities without a partial save', async () => {
    await expect(parseGoogleRecording(Buffer.from('<broken>'))).rejects.toBeInstanceOf(InvalidGoogleRecording);
    const mixed = tcx(track).toString().replace('</Activities>', '<Activity Sport="Biking"/></Activities>');
    await expect(parseGoogleRecording(Buffer.from(mixed))).rejects.toBeInstanceOf(InvalidGoogleRecording);
  });
});
