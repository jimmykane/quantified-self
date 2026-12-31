import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProviderDataFlowMatrixComponent } from './provider-data-flow-matrix.component';
import {
  buildProviderDataFlowSummary,
  buildPublicProviderDataFlowRows,
} from './provider-data-flow-matrix.helper';
import { requireTestElement } from '../../../test-support/dom-elements';

describe('ProviderDataFlowMatrixComponent', () => {
  let fixture: ComponentFixture<ProviderDataFlowMatrixComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ProviderDataFlowMatrixComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(ProviderDataFlowMatrixComponent);
  });

  it('builds the public capability grid from the production activity and route registries', () => {
    const rows = buildPublicProviderDataFlowRows();
    fixture.componentRef.setInput('rows', rows);
    fixture.componentRef.setInput('interactive', false);
    fixture.componentRef.setInput('showRouteState', false);
    fixture.detectChanges();

    const garminRow = rows.find(row => row.sourceServiceName === ServiceNames.GarminAPI);
    const suuntoRow = rows.find(row => row.sourceServiceName === ServiceNames.SuuntoApp);
    const text = fixture.nativeElement.textContent as string;

    expect(garminRow?.cells.find(cell => cell.destinationServiceName === ServiceNames.SuuntoApp)?.routes
      .map(route => route.kind)).toEqual(['activity']);
    expect(suuntoRow?.cells.find(cell => cell.destinationServiceName === ServiceNames.GarminAPI)?.routes
      .map(route => route.kind)).toEqual(['route']);
    expect(text).toContain('Garmin');
    expect(text).toContain('Suunto');
    expect(text).toContain('COROS');
    expect(text).toContain('Wahoo');
    expect(text).toContain('Activity');
    expect(text).toContain('Route');
    expect(text).not.toContain('Available');
    expect(fixture.nativeElement.querySelectorAll('button')).toHaveLength(0);
  });

  it('renders only the compact table instead of duplicating the responsive matrix', () => {
    fixture.componentRef.setInput('rows', buildPublicProviderDataFlowRows());
    fixture.componentRef.setInput('compact', true);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.provider-data-flow-matrix__table')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.provider-data-flow-matrix__mobile')).toBeNull();
    const scrollRegion = fixture.nativeElement.querySelector('.provider-data-flow-matrix__scroll');
    expect(scrollRegion.getAttribute('tabindex')).toBe('0');
    expect(scrollRegion.getAttribute('aria-label')).toContain('scroll horizontally');
  });

  it('announces checking and confirmed warnings on the route controls in both layouts', () => {
    const summary = buildProviderDataFlowSummary({
      uid: 'test-user',
      serviceConnectionState: {
        garmin: true, suunto: true, coros: false, wahoo: false, googleHealth: false,
      },
      checkingServices: new Set(['coros']),
      activityRouteSettings: {
        GarminAPI_to_COROSAPI: { enabled: true },
        GarminAPI_to_WahooAPI: { enabled: true },
      },
    });

    fixture.componentRef.setInput('rows', summary.matrixRows);
    fixture.detectChanges();
    const presentation = fixture.componentInstance.presentationRows();
    fixture.detectChanges();
    expect(fixture.componentInstance.presentationRows()).toBe(presentation);

    for (const selector of ['.provider-data-flow-matrix__table', '.provider-data-flow-matrix__mobile']) {
      const layout = fixture.nativeElement.querySelector(selector);
      const checking = layout.querySelector('button[aria-label^="Manage activity delivery from Garmin to COROS"]');
      const warning = layout.querySelector('button[aria-label^="Manage activity delivery from Garmin to Wahoo"]');
      expect(checking?.getAttribute('aria-label')).toContain('Checking…');
      expect(checking.textContent).toContain('Checking…');
      expect(warning?.getAttribute('aria-label')).toContain('Needs connection');
      expect(warning.textContent).toContain('Needs connection');
    }

    fixture.componentRef.setInput('showRouteState', false);
    fixture.detectChanges();
    expect(fixture.componentInstance.presentationRows()).not.toBe(presentation);
    const hiddenState = fixture.nativeElement.querySelector('button[aria-label^="Manage activity delivery from Garmin to COROS"]');
    expect(hiddenState.getAttribute('aria-label')).not.toContain('Checking');

    fixture.componentRef.setInput('interactive', false);
    fixture.detectChanges();
    const passiveState = fixture.nativeElement.querySelector('span[aria-label="Activity delivery from Garmin to COROS"]');
    expect(passiveState).toBeTruthy();
    expect(passiveState.querySelector('small')).toBeNull();
  });

  it('emits the selected live route and preserves active connection state', () => {
    const summary = buildProviderDataFlowSummary({
      uid: 'test-user',
      serviceConnectionState: {
        garmin: true,
        suunto: true,
        coros: false,
        wahoo: false,
      },
      activityRouteSettings: {
        GarminAPI_to_SuuntoApp: { enabled: true },
      },
    });

    const selectedRoutes: string[] = [];
    fixture.componentRef.setInput('rows', summary.matrixRows);
    fixture.componentInstance.routeSelect.subscribe(route => selectedRoutes.push(route.id));
    fixture.detectChanges();

    const activeRoute = requireTestElement(fixture.nativeElement.querySelector(
      '.provider-data-flow-matrix__route--active',
    ), HTMLButtonElement);

    activeRoute.click();

    expect(activeRoute.textContent).toContain('On');
    expect(selectedRoutes).toEqual(['activity-GarminAPI_to_SuuntoApp']);
    expect(fixture.nativeElement.querySelectorAll(
      'thead .provider-data-flow-matrix__provider-status',
    )).toHaveLength(2);
  });
});
