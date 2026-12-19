import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { GoogleHealthError } from './client';
import { downloadGoogleRecording, InvalidGoogleRecording, parseGoogleRecording } from './workout';

const start = '2026-03-01T10:00:00Z';

const track = `<Track><Trackpoint><Time>${start}</Time><HeartRateBpm><Value>124</Value></HeartRateBpm></Trackpoint>
  <Trackpoint><Time>2026-03-01T10:01:00Z</Time><HeartRateBpm><Value>128</Value></HeartRateBpm></Trackpoint></Track>`;

function tcx(data = '') {
  return Buffer.from(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
    <Activities><Activity Sport="Running"><Id>${start}</Id><Lap StartTime="${start}">
    <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>100</DistanceMeters><Calories>7</Calories>
    <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>${data}
    </Lap></Activity></Activities></TrainingCenterDatabase>`);
}

describe('Google Health media', () => {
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
