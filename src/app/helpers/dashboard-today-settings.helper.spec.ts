import { describe, it, expect } from 'vitest';
import { defaultDashboardTodaySettings, normalizeDashboardTodaySettings, dashboardTodayDependencies, dashboardTodaySignalVisible } from './dashboard-today-settings.helper';

describe('Today configuration', () => {
  it('keeps legacy summaries and metrics with Recovery off while new-account defaults include Load and Sleep', () => {
    expect(normalizeDashboardTodaySettings(undefined)).toEqual({ version: 1, trainingState: true, readiness: true,
      recovery: false, suggestion: true, recordedActivities: false, metrics: ['load', 'sleep', 'hrv', 'overnight-hr'] });
    expect(defaultDashboardTodaySettings()).toEqual({ version: 1, trainingState: true, readiness: true,
      recovery: false, suggestion: false, recordedActivities: false, metrics: ['load', 'sleep'] });
    expect(normalizeDashboardTodaySettings({ version: 1, metrics: ['load'] }).metrics).toEqual(['load']);
  });
  it.each(['ridges', 'contours'])('preserves %s without changing data dependencies', greetingBackground => {
    const defaults = defaultDashboardTodaySettings();
    const saved = { ...defaults, greetingBackground };
    const normalized = normalizeDashboardTodaySettings(saved);
    expect(normalized).toEqual(saved);
    expect(dashboardTodayDependencies(normalized)).toEqual(dashboardTodayDependencies(defaults));
  });
  it('uses Ridgeline for the default and invalid backgrounds without adding a setting', () => {
    const defaults = defaultDashboardTodaySettings();

    for (const greetingBackground of [undefined, 'ridgeline', null, false, 'unknown', { id: 'contours' }]) {
      expect(normalizeDashboardTodaySettings({ ...defaults, greetingBackground })).toEqual(defaults);
    }
  });
  it.each([
    null, [], false, {},
    { version: 2, recovery: true },
    { version: 1 },
    { version: 1, recovery: null },
    { version: 1, recovery: 'true' },
  ])('does not enable Recovery from missing or invalid settings: %j', value => {
    const settings = normalizeDashboardTodaySettings(value);
    expect(settings.recovery).toBe(false);
    expect(dashboardTodayDependencies(settings).recovery).toBe(false);
  });
  it.each([true, false])('preserves an explicit Recovery choice of %s', recovery => {
    expect(normalizeDashboardTodaySettings({ version: 1, recovery }).recovery).toBe(recovery);
  });
  it('keeps recorded activity rows opt-in independently of the activity count metric', () => {
    for (const value of [undefined, { version: 1 }, { version: 1, recordedActivities: 'true' }]) {
      expect(normalizeDashboardTodaySettings(value).recordedActivities).toBe(false);
    }

    const settings = normalizeDashboardTodaySettings({ version: 1, recordedActivities: true, metrics: [] });
    expect(settings.recordedActivities).toBe(true);
    expect(dashboardTodayDependencies(settings).activities).toBe(true);
    expect(settings.metrics).toEqual([]);
  });
  it('preserves explicit empty selections, order and false flags, without duplicates or unknown IDs', () => {
    const settings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: ['weight', 'tss', 'weight', 'unknown'] };
    expect(normalizeDashboardTodaySettings(settings)).toMatchObject({ trainingState: false, readiness: false, metrics: ['weight', 'tss'] });
    expect(normalizeDashboardTodaySettings({ ...settings, metrics: [] }).metrics).toEqual([]);
    expect(settings.metrics).toHaveLength(4);
  });
  it('loads evidence for visible readiness despite hidden drivers, and skips it for measurement-only layouts', () => {
    expect(dashboardTodayDependencies(defaultDashboardTodaySettings())).toMatchObject({ load: true, sleep: true, recovery: false, activities: false });
    expect(dashboardTodayDependencies({ version: 1, trainingState: false, readiness: false, recovery: false, suggestion: false, recordedActivities: false, metrics: ['weight', 'steps'] }))
      .toEqual({ load: false, sleep: false, recovery: false, activities: false, weight: true, steps: true });
    expect(dashboardTodayDependencies({ ...defaultDashboardTodaySettings(), metrics: ['tss', 'ascent'] }).activities).toBe(true);
  });
  it('keeps hidden drivers out of the greeting, independently of their calculation dependencies', () => {
    const settings = defaultDashboardTodaySettings();
    expect(dashboardTodaySignalVisible('readiness', settings)).toBe(true);
    expect(dashboardTodaySignalVisible('training-load', settings)).toBe(true);
    expect(dashboardTodaySignalVisible('hrv', settings)).toBe(false);
  });
});
