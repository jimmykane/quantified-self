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

    expect(await parseGoogleRecording(standard)).toBeNull();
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

  it('skips the workout if neither variant contains a usable position or another sensor sample', async () => {
    const download = vi.fn().mockResolvedValueOnce(tcx(`<Track>${position(start, latitude)}</Track>`))
      .mockResolvedValueOnce(tcx(`<Track>${position(start, longitude)}</Track>`));

    expect(await downloadGoogleRecording(undefined, download)).toBeNull();
    expect(download.mock.calls).toEqual([[false], [true]]);
  });

  it('retains the sport and samples without GPS and requests only one variant when known', async () => {
    const download = vi.fn().mockResolvedValue(tcx(track));
    const result = await downloadGoogleRecording(false, download);
    expect(download).toHaveBeenCalledExactlyOnceWith(true);
    expect(result?.event.getActivities()[0].type).toBe('Running');
    expect(result?.samples['Heart Rate']).toBeGreaterThan(0);
  });
  it('skips summary-only exports even when there are laps and totals', async () => {
    const download = vi.fn().mockResolvedValue(tcx());
    expect(await downloadGoogleRecording(undefined, download)).toBeNull();
    expect(download.mock.calls).toEqual([[false], [true]]);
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
