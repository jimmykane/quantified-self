import { publicSessionFixture } from '../../test-support/session-presentation';
import { queryTestElements } from '../../test-support/dom-elements';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { IntegrationsHubPageComponent } from './integrations-hub-page.component';
import { AppEventService } from '../../services/app.event.service';

describe('IntegrationsHubPageComponent', () => {
  let fixture: ComponentFixture<IntegrationsHubPageComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        IntegrationsHubPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
      providers: [
        publicSessionFixture(),
        { provide: AppEventService, useValue: { getEventMetaDataKeys: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(IntegrationsHubPageComponent);
    fixture.detectChanges();
  });

  it('should render the integration hub headline and provider cards', () => {
    const text = fixture.nativeElement.textContent as string;
    const cards = fixture.nativeElement.querySelectorAll('.integration-card');

    expect(cards.length).toBe(4);
    expect(text).toContain('Integrations for Garmin, Suunto, COROS, and Wahoo');
    expect(text).toContain('Garmin Integration');
    expect(text).toContain('Suunto Integration');
    expect(text).toContain('COROS Integration');
    expect(text).toContain('Wahoo Integration');
    expect(text).toContain('centralize Garmin, Suunto, COROS, and Wahoo workout data');
    expect(text).toContain('Compare workout data across devices');
    expect(text).toContain('benchmark reports, metric overlays, source files, and reviewer-ready exports');
    expect(text).toContain('Set up the connection you need');
    expect(text).toContain('importing activities to Suunto or Wahoo');
    expect(text).toContain('syncing Garmin, COROS, or Wahoo activity data to Suunto');
    expect(text).toContain('Dashboard, history import, and Suunto sync');
    expect(text).not.toMatch(/\bprivate\b/i);
    expect(text).toContain('Activity sync, route imports, and multi-provider route delivery');
    expect(text).toContain('Send Suunto routes to Garmin');
    expect(text).toContain('sending Suunto routes to Garmin');
    expect(text).toContain('Activity sync, FIT uploads, and route delivery');

    const providerFlow = fixture.nativeElement.querySelector(
      'app-public-feature-preview[previewkey="provider-flow"]'
    );

    expect(providerFlow).toBeTruthy();
    expect(providerFlow.hasAttribute('data-nosnippet')).toBe(true);
  });

  it('explains Pro requirements beside the free signup action', () => {
    const text = fixture.nativeElement.querySelector('.hero-section').textContent as string;
    expect(text).toContain('activity or route delivery require Pro');
    expect(text).toContain('start free with manual file uploads and analysis');
    expect(text).toContain('provider permissions and compatibility still apply');
    expect(text).toContain('Get Started Free');
  });

  it('should link to each provider integration page', () => {
    const links = queryTestElements(fixture.nativeElement, 'a', HTMLAnchorElement);
    const hrefs = links.map(link => link.getAttribute('href') ?? '');

    expect(hrefs).toContain('/integrations/garmin');
    expect(hrefs).toContain('/integrations/suunto');
    expect(hrefs).toContain('/integrations/coros');
    expect(hrefs).toContain('/integrations/wahoo');
    expect(hrefs).toContain('/features');
    expect(hrefs).toContain('/features/workout-data-comparison');
    expect(hrefs).toContain('/features/fit-gpx-tcx-file-analyzer');
    expect(hrefs).toContain('/guides');
    expect(hrefs).toContain('/guides/import-activities-to-suunto');
    expect(hrefs).toContain('/guides/import-activities-to-wahoo');
    expect(hrefs).toContain('/guides/sync-garmin-to-suunto');
    expect(hrefs).toContain('/guides/sync-coros-to-suunto');
    expect(hrefs).toContain('/guides/sync-wahoo-to-suunto');
    expect(hrefs).toContain('/guides/sync-suunto-routes-to-garmin-courses');
    expect(hrefs).toContain('/guides/centralize-garmin-suunto-coros-workout-data');
    expect(hrefs).toContain('/login');
    expect(hrefs).toContain('/help#service-connections');
  });
});
