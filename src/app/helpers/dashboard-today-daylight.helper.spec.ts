import { describe, expect, it } from 'vitest';
import { todayHorizonAt } from './dashboard-today-daylight.helper';
import coordinates from './time-zone-coordinates.json';

describe('Today landscape daylight', () => {
  const athens = (iso: string) => todayHorizonAt(new Date(iso + 'Z'), 'Europe/Athens');

  it('crosses the Athens horizon near the January and June almanac times', () => {
    // All instants are UTC. In Athens, Jan 1 is about 07:41–17:16 and Jun 21 is 06:02–20:50.
    for (const [rise, set] of [['2027-01-01T05:41Z', '2027-01-01T15:16Z'],
      ['2027-06-21T03:02Z', '2027-06-21T17:50Z']]) {
      const around = (iso: string) => [-3, 3].map(minutes =>
        todayHorizonAt(new Date(Date.parse(iso) + minutes * 60_000), 'Europe/Athens').moon);

      expect(around(rise)).toEqual([true, false]);
      expect(around(set)).toEqual([false, true]);
    }
  });

  it('warms the sky before sunset and darkens it gradually through twilight', () => {
    const noon = athens('2027-01-01T10:28');
    const golden = athens('2027-01-01T14:50');
    const twilight = athens('2027-01-01T15:25');
    const dark = athens('2027-01-01T16:30');

    expect(noon.x).toBeCloseTo(77.5, 0);
    expect(golden.x).toBeGreaterThan(noon.x);
    expect(golden.y).toBeGreaterThan(noon.y);
    expect(golden.dusk).toBeGreaterThan(noon.dusk);
    expect(golden.night).toBe(0);
    expect(twilight.sunX).toBeGreaterThan(90);
    expect(twilight.x).toBeLessThan(65);
    expect(twilight.night).toBeGreaterThan(0);
    expect(twilight.night).toBeLessThan(100);
    expect(dark.night).toBe(100);
  });

  it('fades all terrain through both horizon crossings without a lighting jump when the orb changes', () => {
    const midday = athens('2027-01-01T10:28');
    expect(midday).toMatchObject({ shade: 0, dimming: 0, lunar: null, moonlight: 1 });

    for (const [start, direction] of [['2027-01-01T04:30Z', -1], ['2027-01-01T14:10Z', 1]] as const) {
      const at = (minute: number) => todayHorizonAt(new Date(Date.parse(start) + minute * 60_000), 'Europe/Athens');
      let prev = at(0);
      let swaps = 0;

      for (let minute = 1; minute <= 135; minute++) {
        const next = at(minute);

        if (next.moon !== prev.moon) swaps++;

        const delta = direction * (next.shade - prev.shade);
        expect(delta).toBeGreaterThanOrEqual(-0.005);
        expect(delta).toBeLessThan(3);
        prev = next;
      }

      expect(swaps).toBe(1);
      expect(direction * (prev.dimming - at(0).dimming)).toBeGreaterThan(20);
    }
  });

  it('keeps the terrain lighter under a full moon and the daytime reflection independent of phase', () => {
    const dark = athens('2027-01-07T20:00');
    const bright = athens('2027-01-22T20:00');
    expect(dark.dimming).toBeCloseTo(38, 0);
    expect(bright.dimming).toBeCloseTo(24, 0);
    expect(bright.shade).toBeLessThan(dark.shade);
    expect(athens('2027-01-07T15:00')).toMatchObject({ lunar: null, moonlight: 1 });
    expect(athens('2027-01-22T15:00')).toMatchObject({ lunar: null, moonlight: 1 });
  });

  it('recomputes for travel, including aliases and the international date line', () => {
    const now = new Date('2027-01-01T11:00Z');
    const at = (zone: string) => todayHorizonAt(now, zone);

    expect(at('Europe/Athens').moon).toBe(false);
    expect(at('America/Los_Angeles').moon).toBe(true);
    expect(at('Pacific/Kiritimati').moon).toBe(true);
    expect(at('Asia/Calcutta')).toEqual(at('Asia/Kolkata'));
    expect(at('Asia/Calcutta').moon).toBe(false);
  });

  it('moves smoothly through the daylight saving change and local midnight', () => {
    for (const instant of ['2027-03-28T01:00Z', '2027-10-31T01:00Z', '2027-06-20T21:00Z']) {
      const after = todayHorizonAt(new Date(instant), 'Europe/Athens');
      const before = todayHorizonAt(new Date(Date.parse(instant) - 60_000), 'Europe/Athens');

      expect(after.x - before.x).toBeGreaterThan(0);
      expect(after.x - before.x).toBeLessThan(0.1);
    }
  });

  it('keeps the correct orb through polar day and polar night', () => {
    for (const hour of [0, 6, 12, 18]) {
      const at = (month: number) => todayHorizonAt(new Date(Date.UTC(2027, month, 21, hour)), 'Arctic/Longyearbyen');

      expect(at(5).moon).toBe(false);
      expect(at(11).moon).toBe(true);
    }
  });

  it('keeps the original local clock for unavailable or non-geographic zones', () => {
    for (const zone of ['', 'UTC', 'Etc/GMT+2', 'Unknown/City', 'constructor']) {
      const at = (hour: number) => todayHorizonAt(new Date(2027, 0, 1, hour), zone);

      expect(at(5).moon).toBe(true);
      expect(at(6).moon).toBe(false);
      expect(at(12)).toMatchObject({ moon: false, x: 77.5, night: 0 });
      expect(at(18).moon).toBe(true);
      expect(at(5).shade).toBeGreaterThan(at(6).shade);
      expect(at(19).dimming).toBeGreaterThan(at(18).dimming);
    }
  });

  it('has bounded scene coordinates across the geographic zone table', () => {
    for (const [zone, [latitude, longitude]] of Object.entries(coordinates)) {
      expect(Math.abs(latitude)).toBeLessThan(90);
      expect(Math.abs(longitude)).toBeLessThanOrEqual(180);
      const scene = todayHorizonAt(new Date('2028-02-29T04:30Z'), zone);

      for (const value of [scene.x, scene.sunX, scene.y, scene.night, scene.dusk, scene.shade, scene.dimming, scene.reflection * 100]) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(100);
      }
    }
  });
});
