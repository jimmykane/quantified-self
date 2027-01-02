import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { TodayHorizonComponent } from './today-horizon.component';
import { DashboardDailyBriefingComponent } from './dashboard-daily-briefing.component';
import { AppUserService } from '../../../services/app.user.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import type { AppUserInterface } from '../../../models/app-user.interface';
import type { HealthChangeSignal } from '../../../helpers/health-change-summary.helper';
import { requireTestElement } from '../../../test-support/dom-elements';

const owner = { uid: 'owner' } as AppUserInterface;

const evidence: HealthChangeSignal[] = [{ id: 'readiness', label: 'Readiness', sourceLabel: '', state: 'attention',
  statusText: 'Mixed', summaryText: 'Readiness is Mixed', detailText: '' }];

describe('Dashboard daily briefing', () => {
  function render(user = owner) {
    const authenticated = signal<AppUserInterface | null>(owner);
    const haptics = { selection: vi.fn() };
    // No Calendar, Training, Firestore or clock providers: presentation reuses Today inputs only.
    TestBed.configureTestingModule({ imports: [DashboardDailyBriefingComponent], providers: [
      { provide: AppUserService, useValue: { user: authenticated } }, { provide: AppHapticsService, useValue: haptics },
    ] });
    const fixture = TestBed.createComponent(DashboardDailyBriefingComponent);
    fixture.componentRef.setInput('user', user); fixture.componentRef.setInput('signals', evidence); fixture.detectChanges();

    return { fixture, authenticated, haptics, host: requireTestElement(fixture.nativeElement, HTMLElement) };
  }

  it('renders one colored sentence as an accessible Today details control without duplicate metrics', () => {
    const { host, haptics } = render();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Readiness is Mixed.');
    expect(host.querySelector('[aria-label="At a glance"]')?.getAttribute('aria-label')).toBe('At a glance');
    expect(host.querySelector('[aria-label="At a glance"]')?.getAttribute('data-tone')).toBe('caution');
    expect(host.querySelector('h2, h3, dl')).toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('button')?.getAttribute('aria-controls')).toBe('dashboard-today-details');
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Hide Today details: Readiness is Mixed.');
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('keeps the landscape and separate greeting inside the same accessible disclosure', () => {
    const { fixture, host, haptics } = render();
    fixture.componentRef.setInput('greeting', 'Good morning, Morgan'); fixture.detectChanges();
    const button = host.querySelector('button')!;
    const landscape = button.querySelector('.dashboard-briefing-landscape')!;
    expect(landscape.querySelector('app-today-horizon')?.getAttribute('aria-hidden')).toBe('true');
    expect(landscape.querySelector('.dashboard-today-greeting')?.textContent).toBe('Good morning,\nMorgan');
    expect(landscape.nextElementSibling).toBe(button.querySelector('[role=status]'));
    expect(button.querySelector('[role=status]')?.textContent).toBe('Readiness is Mixed.');
    expect(host.querySelector('section, p, br, mat-icon, .dashboard-briefing-dot')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Hide Today details: Good morning, Morgan — Readiness is Mixed.');
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('renders green, caution and unavailable phrases independently in the same sentence', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('greeting', 'Good morning, Morgan');
    fixture.componentRef.setInput('signals', [
      { ...evidence[0], id: 'training-load', state: 'available', summaryText: 'Training state is Balanced' },
      evidence[0],
      { ...evidence[0], id: 'hrv', state: 'within-range' },
    ]); fixture.detectChanges();

    const phrases = () => [...host.querySelectorAll<HTMLElement>('.dashboard-briefing-phrase')]
      .filter(phrase => phrase.dataset.tone !== 'neutral');

    expect(phrases().map(phrase => phrase.dataset.tone)).toEqual(['positive', 'caution', 'positive']);
    expect(host.querySelector('[role=status]')?.textContent).toBe('Training state is Balanced, readiness is Mixed, and 7-day HRV is within your usual range.');
    fixture.componentRef.setInput('signals', [
      { ...evidence[0], id: 'training-load', state: 'available', summaryText: 'Training state is Balanced' },
      { ...evidence[0], state: 'unavailable', summaryText: 'Readiness is unavailable' },
    ]); fixture.detectChanges();
    expect(phrases().map(phrase => phrase.dataset.tone)).toEqual(['positive', 'error']);
  });
  it('requests disclosure once per accepted tap and reflects the parent’s expanded state', () => {
    const { fixture, host, haptics } = render();
    const toggle = vi.fn(); fixture.componentInstance.detailsToggle.subscribe(toggle);
    host.querySelector<HTMLButtonElement>('button')!.click();
    expect(toggle).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('detailsExpanded', false); fixture.detectChanges();
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Show Today details: Readiness is Mixed.');
    expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('does not render another owner and clears on sign-out', () => {
    const { fixture, authenticated, host } = render({ ...owner, uid: 'other' });
    expect(host.querySelector('[aria-label="At a glance"]')).toBeNull();
    fixture.componentRef.setInput('user', owner); fixture.detectChanges(); expect(host.querySelector('[aria-label="At a glance"]')).not.toBeNull();
    authenticated.set(null); fixture.detectChanges(); expect(host.querySelector('[aria-label="At a glance"]')).toBeNull();
  });
  it('updates all scenes when the device time zone changes without reloading Today', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const options = Intl.DateTimeFormat().resolvedOptions();
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions');

    try {
      vi.setSystemTime(new Date('2027-01-01T15:40:00Z'));
      zone.mockReturnValue({ ...options, timeZone: 'Europe/Athens' });
      const { fixture, host } = render();
      fixture.componentRef.setInput('greeting', 'Good afternoon, Morgan');
      fixture.detectChanges();

      for (const background of ['ridges', 'contours', 'ridgeline']) {
        fixture.componentRef.setInput('background', background);
        fixture.detectChanges();
        expect(host.querySelector('.orb path')).not.toBeNull();
      }

      zone.mockReturnValue({ ...options, timeZone: 'America/New_York' });
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(host.querySelector('.orb circle')).not.toBeNull();
    } finally {
      visibility.mockRestore();
      zone.mockRestore();
      vi.useRealTimers();
    }
  });

  it('refreshes the moon and its reflection on every background when Today becomes visible', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ ...Intl.DateTimeFormat().resolvedOptions(), timeZone: 'Europe/Amsterdam' });

    try {
      const { fixture, host } = render();
      fixture.componentRef.setInput('greeting', 'Good evening, Morgan');

      const show = (instant: string) => {
        vi.setSystemTime(new Date(instant));
        document.dispatchEvent(new Event('visibilitychange'));
        fixture.detectChanges();
      };

      const reflection = () => Number(host.querySelector('.glint')?.getAttribute('stroke-opacity'));
      const dimming = () => parseFloat(host.querySelector<HTMLElement>('app-today-horizon')!.style.getPropertyValue('--dimming'));

      for (const background of ['ridges', 'contours', 'ridgeline']) {
        fixture.componentRef.setInput('background', background);
        show('2027-01-02T20:00Z');
        const disc = host.querySelector('.orb')!;
        const face = disc.querySelector('path')!;
        expect(face.getAttribute('transform')).toBe('scale(-1 1)');
        show('2027-01-07T20:00Z');
        expect(reflection()).toBeLessThan(0.01);
        const newMoonDimming = dimming();
        show('2027-01-15T20:00Z');
        expect(face.hasAttribute('transform')).toBe(false);
        const quarter = face.getAttribute('d');
        show('2027-01-22T20:00Z');
        expect(face.getAttribute('d')).not.toBe(quarter);
        expect(reflection()).toBeGreaterThan(0.99);
        expect(dimming()).toBeLessThan(newMoonDimming);
        expect(dimming()).toBeGreaterThan(0);
        show('2027-01-23T12:00Z');
        expect(disc.querySelector('circle')).not.toBeNull();
        expect(disc.querySelector('path')).toBeNull();
        expect(reflection()).toBe(1);
        expect(dimming()).toBe(0);
      }
    } finally {
      visibility.mockRestore();
      zone.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the Ridgeline sun and reflection together over open water from morning to sunset', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });

    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ ...Intl.DateTimeFormat().resolvedOptions(), timeZone: 'Europe/Amsterdam' });

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    try {
      const { fixture, host } = render();
      fixture.componentRef.setInput('greeting', 'Good morning, Morgan');
      fixture.detectChanges();
      let previousX = 71;

      for (const time of ['08:03', '11:45', '15:29']) {
        vi.setSystemTime(new Date(`2027-01-02T${time}:00Z`));
        document.dispatchEvent(new Event('visibilitychange'));
        fixture.detectChanges();

        const sun = host.querySelector<HTMLElement>('.orb:has(circle)')!;
        const x = parseFloat(sun.style.left);
        const glint = host.querySelector('.orbit .glint')?.getAttribute('transform');

        expect(x).toBeGreaterThan(previousX);
        expect(x).toBeLessThan(80);
        expect(parseFloat(host.querySelector<HTMLElement>('app-today-horizon')!.style.getPropertyValue('--sun-x'))).toBeCloseTo(x);
        expect(parseFloat(sun.style.top)).toBeLessThan(45);
        expect(parseFloat(glint!.slice('translate('.length))).toBeCloseTo(x * 10);
        previousX = x;
      }
    } finally {
      visibility.mockRestore();
      zone.mockRestore();
      vi.useRealTimers();
    }
  });

  it('tracks local daylight, catches up after a hidden tab and releases the decorative clock', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });

    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ ...Intl.DateTimeFormat().resolvedOptions(), timeZone: 'UTC' });

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    try {
      vi.setSystemTime(new Date(2027, 0, 1, 11, 59));
      const { fixture, host, haptics, authenticated } = render();
      fixture.componentRef.setInput('greeting', 'Good morning, Morgan');
      fixture.detectChanges();
      const orb = host.querySelector<HTMLElement>('.orb')!;
      const position = () => parseFloat(orb.style.left);
      const beforeNoon = position();
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(position()).toBeGreaterThan(beforeNoon);
      expect(orb.querySelector('circle')).not.toBeNull();
      expect(host.querySelector('.ridgeline-mesh')).not.toBeNull();
      expect(host.querySelector('.topography')).toBeNull();
      fixture.componentRef.setInput('background', 'contours');
      fixture.detectChanges();
      expect(host.querySelector('.topography')).not.toBeNull();
      expect(position()).toBeCloseTo(77.5);
      expect(host.querySelector('.ridgeline-mesh')).toBeNull();
      expect(host.querySelector('.orb')).toBe(orb);
      expect(host.querySelector('.water')).toBeNull();
      const noon = parseFloat(orb.style.top);
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.setSystemTime(new Date(2027, 0, 1, 17));
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(parseFloat(orb.style.top)).toBe(noon);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();
      expect(parseFloat(orb.style.top)).toBeGreaterThan(noon);
      vi.setSystemTime(new Date(2027, 0, 1, 23, 59));
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(orb.querySelector('circle')).toBeNull();
      expect(orb.querySelector('path')).not.toBeNull();
      fixture.componentRef.setInput('background', 'ridges');
      fixture.detectChanges();
      expect(host.querySelector('.water')).not.toBeNull();
      expect(host.querySelector('.topography')).toBeNull();
      expect(haptics.selection).not.toHaveBeenCalled();
      const horizon: TodayHorizonComponent = fixture.debugElement.query(By.directive(TodayHorizonComponent)).componentInstance;
      const lastScene = horizon.sky();
      authenticated.set(null);
      fixture.detectChanges();
      expect(host.querySelector('app-today-horizon')).toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(horizon.sky()).toBe(lastScene);
    } finally {
      visibility.mockRestore();
      zone.mockRestore();
      vi.useRealTimers();
    }
  });

  it('updates from Today assessment resets without keeping a stale caution message', () => {
    const { fixture, host, haptics } = render();
    fixture.componentRef.setInput('signals', evidence.map(signal => ({ ...signal, state: 'loading' }))); fixture.detectChanges();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Today’s training and recovery signals are still loading.');
    expect(host.querySelector('[aria-label="At a glance"]')?.getAttribute('data-tone')).toBe('neutral');
    expect(haptics.selection).not.toHaveBeenCalled();
  });
});
