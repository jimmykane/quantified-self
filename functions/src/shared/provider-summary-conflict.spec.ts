import { EventImporterFIT, EventImporterGPX, EventImporterTCX } from '@sports-alliance/sports-lib';
import { SYNTHETIC_START, syntheticProviderFit, syntheticProviderTcx } from '../../test-utils/provider-summary-recording';
import { createParsingOptions } from '../../../shared/parsing-options';
import { readProviderSummaryStart } from './provider-summary-conflict';
import { XmlDOMParser } from './xml-parser';

vi.unmock('@sports-alliance/sports-lib');

describe('provider summary-only evidence', () => {
  it('uses the original start of a valid single Generic FIT with zero record samples', async () => {
    const bytes = syntheticProviderFit();
    const parsed = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer, createParsingOptions());
    expect(parsed.getActivities()).toHaveLength(1);
    expect(parsed.getActivities()[0].type).toBe('Generic');
    expect(readProviderSummaryStart({ bytes, format: 'fit' })).toBe(+parsed.getActivities()[0].startDate);
    expect(readProviderSummaryStart({ bytes, format: 'fit' })).toBe(SYNTHETIC_START);
  });

  it('rules out an indoor Crosstrainer with heart-rate records and no GPS', async () => {
    const bytes = syntheticProviderFit({ sampled: true });
    const parsed = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer, createParsingOptions());
    expect(parsed.getActivities()).toHaveLength(1);
    expect(parsed.getActivities()[0].type).toBe('Crosstrainer');
    expect(readProviderSummaryStart({ bytes, format: 'fit' })).toBeUndefined();
  });

  it('rejects mixed, unsupported and malformed FIT evidence even when a summary is present', () => {
    const valid = syntheticProviderFit();
    const corrupt = Buffer.from(valid);
    corrupt[corrupt.length - 1] ^= 0xff;

    for (const bytes of [syntheticProviderFit({ sessions: 2 }), syntheticProviderFit({ sport: 18 }),
      syntheticProviderFit({ sport: 253 }), syntheticProviderFit({ subSport: 253 }), syntheticProviderFit({ unknownMessage: true }),
      valid.subarray(0, -2), Buffer.concat([valid, valid]), corrupt]) {
      expect(readProviderSummaryStart({ bytes, format: 'fit' })).toBeUndefined();
    }
  });

  it.each(['2023-02-31T22:13:20.000Z', '2023-11-14T24:00:00.000Z',
    '2023-11-14T22:13:20.0001Z', '2023-11-14T22:13:20.000+14:30'])(
    'keeps the ordinary review outcome for a malformed or unrepresentable TCX timestamp %s', timestamp => {
      const iso = new Date(SYNTHETIC_START).toISOString();
      const bytes = Buffer.from(syntheticProviderTcx().toString().replaceAll(iso, timestamp));
      expect(readProviderSummaryStart({ bytes, format: 'tcx' })).toBeUndefined();
    });

  it.each(['2023-11-14T22:13:20.0000Z', '2023-11-14T17:13:20-05:00'])(
    'accepts an alternative TCX timestamp representation of the exact source start %s', timestamp => {
      const iso = new Date(SYNTHETIC_START).toISOString();
      const bytes = Buffer.from(syntheticProviderTcx().toString().replace('<Id>' + iso, '<Id>' + timestamp));
      expect(readProviderSummaryStart({ bytes, format: 'tcx' })).toBe(SYNTHETIC_START);
    });

  it('recognizes the original start in a TCX lap summary and rejects trackpoint or opaque extension evidence', async () => {
    const bytes = syntheticProviderTcx();
    const parse = (input: Buffer) => EventImporterTCX.getFromXML(new XmlDOMParser().parseFromString(input.toString()), createParsingOptions());
    const parsed = await parse(bytes);
    expect(parsed.getActivities()).toHaveLength(1);
    expect(readProviderSummaryStart({ bytes, format: 'tcx' })).toBe(+parsed.getActivities()[0].startDate);

    const time = new Date(SYNTHETIC_START).toISOString();
    const gps = `<Position><LatitudeDegrees>1</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position>`;
    const heartRate = '<HeartRateBpm><Value>140</Value></HeartRateBpm>';

    for (const sample of [gps, heartRate]) {
      const sampled = syntheticProviderTcx(`<Track><Trackpoint><Time>${time}</Time>${sample}</Trackpoint></Track>`);
      expect((await parse(sampled)).getActivities()).toHaveLength(1);
      expect(readProviderSummaryStart({ bytes: sampled, format: 'tcx' })).toBeUndefined();
    }

    for (const invalid of [syntheticProviderTcx('<Extensions><Unknown/></Extensions>'), bytes.subarray(0, -10),
      Buffer.from(bytes.toString().replace('<DistanceMeters>0', '<DistanceMeters>0x10'))]) {
      expect(readProviderSummaryStart({ bytes: invalid, format: 'tcx' })).toBeUndefined();
    }
  });

  it('treats a GPX recorded track as sampled and point-free GPX as insufficient evidence', async () => {
    const time = new Date(SYNTHETIC_START).toISOString();
    const point = `<trkpt lat="1" lon="2"><time>${time}</time></trkpt>`;
    const gpx = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${point}</trkseg></trk></gpx>`;
    expect((await EventImporterGPX.getFromString(gpx, XmlDOMParser)).getActivities()).toHaveLength(1);
    expect(readProviderSummaryStart({ bytes: Buffer.from(gpx), format: 'gpx' })).toBeUndefined();
    expect(readProviderSummaryStart({ bytes: Buffer.from(gpx.replace(point, '')), format: 'gpx' })).toBeUndefined();
  });
});
