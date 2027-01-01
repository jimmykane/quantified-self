import { publicSessionFixture } from '../../test-support/session-presentation';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ProviderIntegrationPageComponent } from './provider-integration-page.component';
import { AppEventService } from '../../services/app.event.service';
import { IntegrationProviderKey } from './integration-pages.content';
import { AppHapticsService } from '../../services/app.haptics.service';
import { optionalTestElement, queryTestElements } from '../../test-support/dom-elements';

describe('ProviderIntegrationPageComponent', () => {
  let routeStub: { snapshot: { data: { integrationProvider: IntegrationProviderKey } } };
  const selection = vi.fn();

  let account: ReturnType<typeof publicSessionFixture>;

  beforeEach(async () => {
    account = publicSessionFixture();
    selection.mockClear();
    routeStub = {
      snapshot: {
        data: {
          integrationProvider: 'suunto',
        },
      },
    };

    await TestBed.configureTestingModule({
      imports: [
        ProviderIntegrationPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
      providers: [
        account,
        { provide: ActivatedRoute, useValue: routeStub },
        { provide: AppEventService, useValue: { getEventMetaDataKeys: vi.fn() } },
        { provide: AppHapticsService, useValue: { selection } },
      ],
    }).compileComponents();
  });

  function renderProvider(provider: IntegrationProviderKey): ComponentFixture<ProviderIntegrationPageComponent> {
    routeStub.snapshot.data.integrationProvider = provider;
    const fixture = TestBed.createComponent(ProviderIntegrationPageComponent);
    fixture.detectChanges();

    return fixture;
  }

  it('shows connection actions in place of both login links after account startup', () => {
    account.useValue.guest.set(false);
    const fixture = renderProvider('garmin');
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('a[href="/login"], a[href="/services"]')).toBeNull();
    account.useValue.ready.set(true);
    fixture.detectChanges();
    expect(root.querySelectorAll('a[href="/services"]')).toHaveLength(2);
    expect(root.querySelector('a[href="/login"]')).toBeNull();
  });

  it('should render Garmin integration and dashboard search intent', () => {
    const fixture = renderProvider('garmin');
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Garmin Integration, Training Plans, and Dashboard');
    expect(text).toContain('Planned workouts to Garmin');
    expect(text).toContain('What can Quantified Self do with Garmin data?');
    expect(text).toContain('Garmin to Suunto automatic activity sync');
    expect(text).toContain('centralize Garmin, Suunto, and COROS workout data');
    expect(text).not.toMatch(/\bprivate\b/i);
  });

  it('should render Suunto integration content and sync workflows', () => {
    const fixture = renderProvider('suunto');
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Suunto Training Plans, Activity, and Route Sync');
    expect(text).toContain('Send planned workouts and sync activities and routes with Suunto');
    expect(text).toContain('Planned workouts as SuuntoPlus Guides');
    expect(text).toContain('Import routes from Suunto');
    expect(text).toContain('Send Suunto routes to Garmin');
    expect(text).toContain('Can Suunto routes sync to Garmin courses?');
    expect(text).toContain('FIT activity upload');
    expect(text).toContain('GPX and FIT route upload');
    expect(text).toContain('FIT sources are converted to GPX for Suunto');
    expect(text).toContain('Can Quantified Self sync routes with Suunto?');
    expect(text).toContain('source-attributed 24/7 Health');
    expect(text).toContain('Does the Suunto connection import 24/7 Health metrics?');
    expect(text).toContain('Connected Suunto accounts can import available 24/7 Activity');
    expect(Array.from(fixture.nativeElement.querySelectorAll('a')).map((link: HTMLAnchorElement) => link.getAttribute('href')))
      .toContain('/guides/import-activities-to-suunto');
  });

  it('should render COROS integration content and provider limits', () => {
    const fixture = renderProvider('coros');
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('COROS Activity Sync, History Import, and Routes');
    expect(text).toContain('send planned workouts to your COROS calendar');
    expect(text).toContain('Planned workouts to COROS');
    expect(text).toContain('COROS to Suunto automatic activity sync');
    expect(text).toContain('Send activities to COROS');
    expect(text).toContain('Send routes to COROS');
    expect(text).toContain('GPX and FIT route delivery');
    expect(text).toContain('COROS history import');
    expect(text).toContain('one active COROS account');
    expect(text).toContain('Connection health check');
    expect(text).toContain('What happens if COROS is no longer connected?');
    expect(text).toContain('turns off related automatic activity and saved-route settings');
  });

  it('should render Wahoo import, explicit delivery, and retention boundaries', () => {
    const fixture = renderProvider('wahoo');
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Wahoo Integration for Activity Sync, Training Plans, and Analysis');
    expect(text).toContain('Planned workouts to Wahoo');
    expect(text).toContain('New workout imports');
    expect(text).toContain('Wahoo history import');
    expect(text).toContain('Can I sync Wahoo activities to Suunto automatically?');
    expect(text).toContain('does not delete activities already imported');
    expect(text).toContain('Direct GPX/FIT course/route delivery');
    expect(text).toContain('Garmin, COROS, and Suunto to Wahoo sync');
    expect(text).toContain('Wahoo-owned plans are not imported or forwarded between providers');
    expect(text).toContain('Wahoo to COROS sync');
    expect(Array.from(fixture.nativeElement.querySelectorAll('a')).map((link: HTMLAnchorElement) => link.getAttribute('href')))
      .toContain('/guides/import-activities-to-wahoo');
  });

  it.each(['garmin', 'wahoo', 'suunto', 'coros'] as const)('links %s to its Strava guide and sync instructions', provider => {
    const root: HTMLElement = renderProvider(provider).nativeElement;
    const sync = { garmin: 'garmin-to-suunto', suunto: 'garmin-to-suunto', wahoo: 'garmin-to-wahoo', coros: 'coros-to-suunto' };
    expect(root.querySelector('a[href="/guides/sync-' + sync[provider] + '"]')).toBeTruthy();
    const link = root.querySelector<HTMLAnchorElement>('a[href="/guides/strava-to-' + provider + '"]')!;
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    link.click();
    expect(selection).toHaveBeenCalledOnce();
  });

  it.each(['garmin', 'wahoo'] as const)('links %s visitors to the Garmin-to-Wahoo guide with one haptic on selection', provider => {
    const fixture = renderProvider(provider);
    const link = optionalTestElement(fixture.nativeElement.querySelector('a[href="/guides/sync-garmin-to-wahoo"]'), HTMLAnchorElement);
    expect(link?.textContent).toContain('Garmin to Wahoo Activity Sync');
    expect(selection).not.toHaveBeenCalled();
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    link.click();
    expect(selection).toHaveBeenCalledTimes(1);
  });

  it('should expose public CTAs, support links, and the integrations hub link', () => {
    const fixture = renderProvider('garmin');
    const links = queryTestElements(fixture.nativeElement, 'a', HTMLAnchorElement);
    const hrefs = links.map(link => link.getAttribute('href') ?? '');

    expect(hrefs).toContain('/login');
    expect(hrefs).toContain('/pricing');
    expect(hrefs).toContain('/integrations');
    expect(hrefs).toContain('/features/workout-data-comparison');
    expect(hrefs).toContain('/features/fit-gpx-tcx-file-analyzer');
    expect(hrefs).toContain('/guides/centralize-garmin-suunto-coros-workout-data');
    expect(hrefs).toContain('/help#service-connections');
  });
});
