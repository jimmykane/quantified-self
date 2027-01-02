import { describe, expect, it } from 'vitest';
import { moonPhaseAt } from './moon-phase.helper';

describe('moonPhaseAt', () => {
  // UT phase times from https://www.astropixels.com/ephemeris/phasescat/phases2001.html
  it('tracks full moons through a whole year and into the next', () => {
    const fullMoons = [
      '2027-01-22T12:17Z', '2027-02-20T23:24Z', '2027-03-22T10:44Z', '2027-04-20T22:27Z',
      '2027-05-20T10:59Z', '2027-06-19T00:44Z', '2027-07-18T15:45Z', '2027-08-17T07:29Z',
      '2027-09-15T23:04Z', '2027-10-15T13:47Z', '2027-11-14T03:26Z', '2027-12-13T16:09Z',
      '2028-01-12T04:03Z',
    ];

    for (const instant of fullMoons) {
      expect(moonPhaseAt(new Date(instant)).illumination, instant).toBeGreaterThan(0.999);
    }
  });

  it('distinguishes waxing and waning at the two quarters', () => {
    const first = moonPhaseAt(new Date('2027-06-11T10:56Z'));
    const last = moonPhaseAt(new Date('2027-06-27T04:54Z'));
    expect(first.waxing).toBe(true);
    expect(last.waxing).toBe(false);
    expect(Math.abs(first.illumination - 0.5)).toBeLessThan(0.01);
    expect(Math.abs(last.illumination - 0.5)).toBeLessThan(0.01);
  });

  it('handles two new moons in the same month and the same instant across the date line', () => {
    const second = moonPhaseAt(new Date('2027-08-31T17:41Z'));
    expect(moonPhaseAt(new Date('2027-08-02T10:05Z')).illumination).toBeLessThan(0.001);
    expect(second.illumination).toBeLessThan(0.001);
    expect(moonPhaseAt(new Date('2027-09-01T07:41+14:00'))).toEqual(second);
  });
});
