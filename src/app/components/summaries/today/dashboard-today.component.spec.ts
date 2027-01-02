import { of } from 'rxjs';
import { TrainingPlansService } from '../../../services/training-plans.service';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { TodayHistoryLineComponent } from './today-history-line.component';
import { DashboardTodayComponent } from './dashboard-today.component';
import { DashboardTodayDataService, type TodayRecordedActivities } from '../../../services/dashboard-today-data.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppColors } from '../../../services/color/app.colors';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import { defaultDashboardTodaySettings } from '../../../helpers/dashboard-today-settings.helper';
import type { AppUserInterface } from '../../../models/app-user.interface';
import { requireTestElement } from '../../../test-support/dom-elements';

const owner = { uid: 'owner' } as AppUserInterface;

const row = { id: 'ride', name: 'Morning mountain bike ride', tags: ['Race'], activityType: 'Mountain Biking',
  duration: '1h 36m', route: ['/user', 'owner', 'event', 'ride'] };

const ready = (): TodayRecordedActivities => ({ ownerUid: 'owner', date: '2026-11-11', status: 'ready', rows: [row], complete: true });

describe('Today recorded activities', () => {
  const users = { user: signal<AppUserInterface | null>(null) };
  const data = { connect: vi.fn(), metrics: signal({}), activities: signal(ready()), retryActivities: vi.fn() };
  const haptics = { selection: vi.fn() };
  const navigation = { prepareReturn: vi.fn() };

  const config = (enabled: boolean) => ({ ...defaultDashboardTodaySettings(), trainingState: false,
    readiness: false, metrics: [], recordedActivities: enabled });

  beforeEach(() => {
    vi.clearAllMocks(); users.user.set(owner); data.activities.set(ready()); data.retryActivities.mockReturnValue(true);
    TestBed.configureTestingModule({ imports: [DashboardTodayComponent], providers: [provideRouter([]),
      { provide: AppUserService, useValue: users }, { provide: AppHapticsService, useValue: haptics },
      { provide: CalendarDayDetailsNavigationService, useValue: navigation },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '' } },
    ] });
    TestBed.overrideComponent(DashboardTodayComponent, { set: { providers: [{ provide: DashboardTodayDataService, useValue: data }] } });
  });

  const render = (enabled = true) => {
    const fixture = TestBed.createComponent(DashboardTodayComponent);

    for (const [key, value] of Object.entries({ account: owner, owner: true, localDate: '2026-11-11',
      settings: config(enabled), readiness: {}, trainingState: {} })) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();

    return fixture;
  };

  it('renders the reused calendar row only when selected, with tags, duration and event navigation', () => {
    const fixture = render(false), host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('app-calendar-activity-row')).toBeNull();
    expect(host.textContent).toContain('No items selected');
    fixture.componentRef.setInput('settings', config(true)); fixture.detectChanges();
    const shared = host.querySelector('app-calendar-activity-row')!;
    expect(shared.textContent).toContain(row.name); expect(shared.textContent).toContain('Race');
    expect(shared.textContent).toContain('1h 36m');
    expect(shared.querySelector('a')?.getAttribute('href')).toBe('/user/owner/event/ride');
    expect(host.querySelector('a[mat-button]')?.getAttribute('href')).toBe('/calendar/day/2026-11-11?from=dashboard');
    expect(host.querySelector('.dashboard-today-empty')).toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('distinguishes loading, empty, failed and partial reads; retry emits one accepted-action haptic', () => {
    const fixture = render(), host = requireTestElement(fixture.nativeElement, HTMLElement);
    data.activities.set({ ...ready(), status: 'loading', rows: [] }); fixture.detectChanges();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(host.textContent).toContain('Loading today’s activities');
    data.activities.set({ ...ready(), rows: [] }); fixture.detectChanges();
    expect(host.textContent).toContain('No activities recorded today.');
    data.activities.set({ ...ready(), status: 'error', rows: [] }); fixture.detectChanges();
    expect(host.textContent).toContain('Unable to load');
    host.querySelector<HTMLButtonElement>('button')!.click();
    expect(data.retryActivities).toHaveBeenCalledTimes(1); expect(haptics.selection).toHaveBeenCalledTimes(1);
    data.retryActivities.mockReturnValue(false); host.querySelector<HTMLButtonElement>('button')!.click();
    expect(haptics.selection).toHaveBeenCalledTimes(1);
    data.activities.set({ ...ready(), complete: false }); fixture.detectChanges();
    expect(host.textContent).toContain('Some activities could not be loaded.');
    expect(host.querySelector('app-calendar-activity-row')).not.toBeNull();
  });
  it('never displays an old owner’s or previous day’s activity rows, including before the data effect reconnects', () => {
    const fixture = render(), host = requireTestElement(fixture.nativeElement, HTMLElement);
    fixture.componentRef.setInput('localDate', '2026-11-12'); fixture.detectChanges();
    expect(host.querySelector('app-calendar-activity-row')).toBeNull();
    fixture.componentRef.setInput('localDate', '2026-11-11');
    users.user.set({ ...owner, uid: 'other' }); fixture.detectChanges();
    expect(host.querySelector('.dashboard-today-activities')).toBeNull();
    users.user.set(owner); fixture.componentRef.setInput('owner', false); fixture.detectChanges();
    expect(host.querySelector('.dashboard-today-activities')).toBeNull();
  });
  it('retains the calendar return date and gives event and full-day navigation one feedback owner each', () => {
    const fixture = render(), host = requireTestElement(fixture.nativeElement, HTMLElement);
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const activity = host.querySelector<HTMLAnchorElement>('app-calendar-activity-row a')!;
    activity.addEventListener('click', event => event.preventDefault()); activity.click();
    expect(navigation.prepareReturn).toHaveBeenCalledWith('/', '2026-11-11');
    expect(haptics.selection).toHaveBeenCalledTimes(1);
    const fullDay = host.querySelector<HTMLAnchorElement>('a[mat-button]')!;
    fullDay.addEventListener('click', event => event.preventDefault()); fullDay.click();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });
});

describe('Today readings', () => {
  function createReadings() {
    const haptics = { selection: vi.fn() };
    const data = { connect: vi.fn(), metrics: signal({}) };
    TestBed.configureTestingModule({ imports: [DashboardTodayComponent], providers: [
      { provide: TrainingPlansService, useValue: { watchActivePlan: () => of(null), watchCalendarRestDay: () => of(null) } },
      provideRouter([]), { provide: AppUserService, useValue: { user: signal(owner) } },
      { provide: AppHapticsService, useValue: haptics },
    ] });
    TestBed.overrideComponent(DashboardTodayComponent, { set: { providers: [{ provide: DashboardTodayDataService, useValue: data }] } });
    const fixture = TestBed.createComponent(DashboardTodayComponent);
    const host = requireTestElement(fixture.nativeElement, HTMLElement);

    return { fixture, host, haptics, data };
  }

  it('keeps the heart rate palette independent of the comparison and follows theme changes', () => {
    const { fixture, host } = createReadings();
    const readiness = { overnightHeartRateReadingText: '58 bpm', overnightHeartRateTone: 'positive', overnightHeartRateBars: [] };
    fixture.componentRef.setInput('settings', { ...defaultDashboardTodaySettings(), trainingState: false,
      readiness: false, metrics: ['overnight-hr'] });
    fixture.componentRef.setInput('readiness', readiness);
    fixture.componentRef.setInput('trainingState', {});
    fixture.componentRef.setInput('localDate', '2027-01-01');
    fixture.detectChanges();

    const row = requireTestElement(host.querySelector('.dashboard-today-overnight-hr'), HTMLElement);
    expect(row.style.getPropertyValue('--qs-today-hr-base')).toBe(AppColors.Red);
    expect(row.dataset.cueTone).toBe('positive');
    fixture.componentRef.setInput('readiness', { ...readiness, overnightHeartRateTone: 'negative' });
    fixture.detectChanges();
    expect(row.style.getPropertyValue('--qs-today-hr-base')).toBe(AppColors.Red);
    expect(row.dataset.cueTone).toBe('negative');
    fixture.componentRef.setInput('darkTheme', true);
    fixture.detectChanges();
    expect(row.style.getPropertyValue('--qs-today-hr-base')).toBe(AppColors.LightestRed);
    expect(row.dataset.cueTone).toBe('negative');
  });

  it('promotes sleep once, keeps custom order, and resets local details without another read', () => {
    const { fixture, host, haptics, data } = createReadings();
    const settings = defaultDashboardTodaySettings();

    const readiness = { score: 0, scoreText: '0/100', label: 'Recover', sleepScore: 0, sleepText: '0/100',
      availableSignalCount: 1, sleepContextText: 'Today', loadBars: [{ key: 'one', heightPercent: 100 }] };

    for (const [key, value] of Object.entries({ account: owner, owner: true, settings, readiness,
      trainingState: { label: 'Balanced', scaleTone: 'positive', scalePosition: 2 }, localDate: '2027-01-01' })) {
      fixture.componentRef.setInput(key, value);
    }

    fixture.detectChanges();
    expect(host.querySelectorAll('.dashboard-today-sleep')).toHaveLength(1);
    expect(host.querySelector('.dashboard-current-state-top .dashboard-today-sleep')?.textContent).toContain('0/100');
    expect(host.querySelector('.dashboard-today-history-bars')).toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
    const toggle = host.querySelector<HTMLButtonElement>('[aria-controls="today-detail-readiness"]')!;
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector<HTMLElement>('#today-detail-readiness')?.hidden).toBe(false);
    host.querySelector<HTMLButtonElement>('[aria-controls="today-detail-sleep"]')!.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector<HTMLElement>('#today-detail-sleep')?.hidden).toBe(false);
    expect(data.connect).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('settings', { ...settings, metrics: ['sleep', 'load'] });
    fixture.detectChanges();
    expect(host.querySelector<HTMLElement>('#today-detail-sleep')?.hidden).toBe(true);
    expect(Array.from(host.querySelectorAll('dt .reading-label'), el => el.textContent)).toEqual(['Sleep', 'Load']);
    fixture.componentRef.setInput('settings', { ...settings, metrics: ['load', 'sleep', 'weight'] });
    fixture.detectChanges();
    expect(host.querySelector('.dashboard-current-state-top .dashboard-today-sleep')).toBeNull();
    expect(Array.from(host.querySelectorAll('.dashboard-today-metrics > div > dt'),
      el => (el.querySelector('.reading-label') ?? el).textContent.trim())).toEqual(['Load', 'Sleep', 'Weight']);
    fixture.componentRef.setInput('readiness', { ...readiness, score: null, sleepScore: null });
    fixture.detectChanges();
    expect(host.querySelector('.dashboard-current-state-top.pending')).toBeNull();
    fixture.componentRef.setInput('settings', settings);
    fixture.detectChanges();
    expect(host.querySelector('.dashboard-current-state-top.pending .dashboard-today-sleep')).not.toBeNull();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('renders only the supplied overnight history and never installs chart input handlers', async () => {
    const chart = { on: vi.fn(), off: vi.fn(), isDisposed: () => false };

    const loader = {
      init: vi.fn().mockResolvedValue(chart), setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => undefined), attachMobileSeriesTapFeedback: vi.fn(),
    };

    TestBed.configureTestingModule({ imports: [TodayHistoryLineComponent], providers: [
      { provide: EChartsLoaderService, useValue: loader }, { provide: LoggerService, useValue: { error: vi.fn() } },
    ] });
    const fixture = TestBed.createComponent(TodayHistoryLineComponent);
    const points = [80, 100, 91].map((heightPercent, i) => ({ heightPercent, current: i === 2 }));
    fixture.componentRef.setInput('points', points);
    fixture.detectChanges();
    await vi.waitFor(() => expect(loader.setOption).toHaveBeenCalledOnce());
    expect(loader.setOption.mock.calls[0][1].series).toEqual([expect.objectContaining({
      type: 'line', silent: true, data: [{ value: 80, symbolSize: 5 }, { value: 100, symbolSize: 5 }, { value: 91, symbolSize: 9 }],
    })]);
    expect(chart.on.mock.calls.map(([event]) => event)).toEqual(['finished']);
    expect(loader.attachMobileSeriesTapFeedback).not.toHaveBeenCalled();
    fixture.componentRef.setInput('darkTheme', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(loader.init).toHaveBeenLastCalledWith(fixture.nativeElement, 'dark', undefined));
    fixture.destroy();
    expect(loader.dispose).toHaveBeenCalledWith(chart);
  });
});
