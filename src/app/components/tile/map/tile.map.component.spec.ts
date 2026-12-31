import { Component, EventEmitter, Input, NO_ERRORS_SCHEMA, Output } from '@angular/core';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TileMapComponent } from './tile.map.component';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { DeferredLoadErrorComponent } from '../../shared/deferred-load-error/deferred-load-error.component';
import { LoggerService } from '../../../services/logger.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { requireTestElement } from '../../../test-support/dom-elements';

@Component({
  selector: 'app-tile-map-actions',
  template: '',
  standalone: false,
})
class MockTileMapActionsComponent {
  @Input() user: any;
  @Input() order?: number;
  @Input() size: any;
  @Input() type: any;
  @Output() editTile = new EventEmitter<number>();
}

@Component({
  selector: 'app-dashboard-tile-event-filters',
  template: '',
  standalone: false,
})
class MockDashboardTileEventFiltersComponent {
  @Input() eventFilters: any;
  @Input() canNavigateNewer = false;
  @Output() rangeChange = new EventEmitter<any>();
  @Output() activityTypesChange = new EventEmitter<any>();
  @Output() navigate = new EventEmitter<any>();
}

@Component({
  selector: 'app-route-preview-map',
  template: '',
  standalone: false,
})
class MockRoutePreviewMapComponent {
  @Input() routes: any[] = [];
  @Input() isLoading = false;
  @Input() mapStyle = 'default';
  @Input() showEndpointMarkers = true;
}

describe('TileMapComponent', () => {
  let fixture: ComponentFixture<TileMapComponent>;
  let component: TileMapComponent;

  async function renderMap(): Promise<void> {
    await TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
      imports: [DeferredLoadErrorComponent],
      providers: [
        { provide: LoggerService, useValue: { captureMessage: vi.fn() } },
        { provide: AppHapticsService, useValue: { selection: vi.fn() } },
      ],
      declarations: [
        TileMapComponent,
        MockTileMapActionsComponent,
        MockDashboardTileEventFiltersComponent,
        MockRoutePreviewMapComponent,
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(TileMapComponent);
    component = fixture.componentInstance;
    component.showActions = true;
    component.events = [];
    component.clusterMarkers = true;
    component.mapStyle = 'default';
    fixture.detectChanges();
  }

  it('should re-emit dashboard manager edit requests from map tile actions', async () => {
    await renderMap();
    const emittedOrders: number[] = [];
    component.editTile.subscribe((order) => emittedOrders.push(order));

    const actionsDebugElement = fixture.debugElement.query(By.directive(MockTileMapActionsComponent));
    const actions = actionsDebugElement.componentInstance as MockTileMapActionsComponent;
    actions.editTile.emit(5);

    expect(emittedOrders).toEqual([5]);
  });
  it('keeps the map header and provides recovery when deferred map code fails', async () => {
    await renderMap();
    await (await fixture.getDeferBlocks())[0].render(DeferBlockState.Error); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.tile-map-title').textContent.trim()).toBe('Map');
    expect(fixture.nativeElement.querySelector('.tile-map-body').textContent).toContain("Map couldn't load");
    expect(fixture.debugElement.query(By.directive(DeferredLoadErrorComponent))).toBeTruthy();
    expect(TestBed.inject(LoggerService).captureMessage).toHaveBeenCalledWith('Deferred content failed to load', expect.objectContaining({
      tags: { operation: 'deferred-load', area: 'dashboard-map' },
    }));
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
  });

  it('should render and re-emit event filter controls', async () => {
    await renderMap();
    const eventFilters = { range: '90d' as const, activityTypes: [] };
    fixture.componentRef.setInput('eventFilters', eventFilters);
    fixture.componentRef.setInput('canNavigateTileEventsNewer', true);
    const ranges: string[] = [];
    const activitySelections: ActivityTypes[][] = [];
    const directions: string[] = [];
    component.eventFilterRangeChange.subscribe(range => ranges.push(range));
    component.eventFilterActivityTypesChange.subscribe(activityTypes => activitySelections.push(activityTypes));
    component.eventFilterNavigate.subscribe(direction => directions.push(direction));

    fixture.detectChanges();

    const headerControls = requireTestElement(fixture.nativeElement.querySelector('.tile-header-controls'), HTMLElement);
    expect(headerControls).toBeTruthy();
    expect(headerControls.querySelector('.tile-event-filter-controls')).toBeTruthy();
    expect(headerControls.querySelector('.actions')).toBeTruthy();

    const filters = fixture.debugElement.query(By.directive(MockDashboardTileEventFiltersComponent))
      .componentInstance as MockDashboardTileEventFiltersComponent;

    expect(filters.eventFilters).toEqual(eventFilters);
    expect(filters.canNavigateNewer).toBe(true);

    filters.rangeChange.emit('30d');
    filters.activityTypesChange.emit([ActivityTypes.Cycling]);
    filters.navigate.emit('newer');

    expect(ranges).toEqual(['30d']);
    expect(activitySelections).toEqual([[ActivityTypes.Cycling]]);
    expect(directions).toEqual(['newer']);
  });

  it('should render map controls in a header and keep the map inside the body', async () => {
    await renderMap();
    await (await fixture.getDeferBlocks())[0].render(DeferBlockState.Complete);
    const section = requireTestElement(fixture.nativeElement.querySelector('section'), HTMLElement);
    const header = requireTestElement(fixture.nativeElement.querySelector('.tile-map-header'), HTMLElement);
    const body = requireTestElement(fixture.nativeElement.querySelector('.tile-map-body'), HTMLElement);

    expect(section.classList.contains('tile-map-layout')).toBe(true);
    expect(section.classList.contains('tile-has-header-controls')).toBe(false);
    expect(header.querySelector('.tile-map-title')?.textContent?.trim()).toBe('Map');
    expect(header.querySelector('.tile-header-controls')).toBeTruthy();
    expect(body.querySelector('app-events-map')).toBeTruthy();
  });

  it('should hide event filters and render the route preview map for routes source tiles', async () => {
    await renderMap();
    fixture.componentRef.setInput('tileName', 'Routes');
    fixture.componentRef.setInput('mapSource', 'routes');
    fixture.componentRef.setInput('showRouteEndpointMarkers', false);
    fixture.componentRef.setInput('routePreviews', [{ id: 'route-1' }]);

    fixture.detectChanges();
    await (await fixture.getDeferBlocks())[0].render(DeferBlockState.Complete);

    const header = requireTestElement(fixture.nativeElement.querySelector('.tile-map-header'), HTMLElement);
    const body = requireTestElement(fixture.nativeElement.querySelector('.tile-map-body'), HTMLElement);
    expect(header.querySelector('.tile-map-title')?.textContent?.trim()).toBe('Routes');
    expect(header.querySelector('.tile-event-filter-controls')).toBeNull();
    expect(fixture.debugElement.query(By.directive(MockDashboardTileEventFiltersComponent))).toBeNull();
    expect(body.querySelector('app-events-map')).toBeNull();
    expect(body.querySelector('app-route-preview-map')).toBeTruthy();

    const routeMap = fixture.debugElement.query(By.directive(MockRoutePreviewMapComponent))
      .componentInstance as MockRoutePreviewMapComponent;

    expect(routeMap.routes).toEqual([{ id: 'route-1' }]);
    expect(routeMap.showEndpointMarkers).toBe(false);
  });

  it.each(['events', 'routes'] as const)('defers the %s renderer while keeping header actions available', async mapSource => {
    await renderMap();
    fixture.componentRef.setInput('mapSource', mapSource);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.tile-map-placeholder')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-events-map, app-route-preview-map')).toBeNull();
    expect(fixture.debugElement.query(By.directive(MockTileMapActionsComponent))).toBeTruthy();
    fixture.componentRef.setInput('routePreviews', [{ id: 'latest-route' }]);
    fixture.detectChanges();
    await (await fixture.getDeferBlocks())[0].render(DeferBlockState.Complete);
    expect(fixture.nativeElement.querySelector('.tile-map-placeholder')).toBeNull();
    expect(fixture.nativeElement.querySelector(mapSource === 'routes' ? 'app-route-preview-map' : 'app-events-map')).toBeTruthy();

    if (mapSource === 'routes') {
      const map = fixture.debugElement.query(By.directive(MockRoutePreviewMapComponent)).componentInstance;
      expect(map.routes).toEqual([{ id: 'latest-route' }]);
      fixture.componentRef.setInput('routePreviews', [{ id: 'updated-route' }]);
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(MockRoutePreviewMapComponent)).componentInstance).toBe(map);
      expect(map.routes).toEqual([{ id: 'updated-route' }]);
    }
  });

  it('should align the map body to the shared chart control band height', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/tile/map/tile.map.component.css');
    const styles = readFileSync(stylePath, 'utf8');

    expect(styles).toContain('grid-template-rows: minmax(var(--tile-header-controls-height, 48px), auto) minmax(0, 1fr);');
    expect(styles).toContain('min-height: var(--tile-header-controls-height, 48px);');
  });

  it('should render a visible drag handle button for desktop drag mode', () => {
    const templatePath = resolve(process.cwd(), 'src/app/components/tile/map/tile.map.component.html');
    const template = readFileSync(templatePath, 'utf8');

    expect(template).toContain('button mat-icon-button cdkDragHandle class="drag-handle-indicator"');
    expect(template).toContain('drag_indicator');
  });
});
