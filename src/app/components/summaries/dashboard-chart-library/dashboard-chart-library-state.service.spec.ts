import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { DashboardChartLibraryState } from './dashboard-chart-library-state.service';
import { DashboardConfigurationService, DashboardConfigurationConflict, assertDashboardConfigurationCurrent } from '../../../services/dashboard-configuration.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppSleepService } from '../../../services/app.sleep.service';
import { AppRouteService } from '../../../services/app.route.service';
import { DashboardDerivedMetricsService, createDashboardDerivedMetricsMissingState } from '../../../services/dashboard-derived-metrics.service';
import { getDashboardChartCatalog, getAvailableDashboardCharts } from '../../../helpers/dashboard-chart-catalog.helper';
import { AppUserInterface } from '../../../models/app-user.interface';
import { type DashboardTileLaneKey } from '../../../helpers/dashboard-tile-section.helper';

describe('inline chart library state', () => {
  let state: DashboardChartLibraryState;
  let user: AppUserInterface;
  const persistence = { save: vi.fn() };
  const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const dialog = { open: vi.fn() };
  const watch = vi.fn();
  const calendar = getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-activity-calendar')!;
  beforeEach(() => {
    vi.clearAllMocks(); persistence.save.mockResolvedValue(undefined); dialog.open.mockReturnValue({ afterClosed: () => of(false) });
    watch.mockReturnValue(of(createDashboardDerivedMetricsMissingState()));
    TestBed.configureTestingModule({ providers: [DashboardChartLibraryState,
      { provide: DashboardConfigurationService, useValue: persistence }, { provide: AppHapticsService, useValue: haptics }, { provide: MatDialog, useValue: dialog },
      { provide: AppEventService, useValue: { getEventSummariesBy: vi.fn(() => of([])) } }, { provide: AppSleepService, useValue: { watchForDashboard: vi.fn(() => of([])) } },
      { provide: AppRouteService, useValue: { watchHasAnyRoutePreview: vi.fn(() => of(false)) } }, { provide: DashboardDerivedMetricsService, useValue: { watch } },
    ] });
    user = { uid: 'test-owner', settings: { unitSettings: { speedUnits: [], startOfTheWeek: 1 }, dashboardSettings: { tiles: [] } } } as unknown as AppUserInterface;
    state = TestBed.inject(DashboardChartLibraryState);
  });
  it('stages and saves a performance context without changing another tile, then restores it for editing', async () => {
    const entry = getDashboardChartCatalog().find(item => item.definition.id === 'curated-critical-power')!;
    await state.select(user, entry);
    state.updatePerformanceContext('Mountain Biking');
    expect(persistence.save).not.toHaveBeenCalled();
    expect(state.draft()?.['displaySettings']).toEqual({ performanceContext: 'Mountain Biking' });
    await state.save();
    expect(user.settings.dashboardSettings.tiles[0]['displaySettings']).toEqual({ performanceContext: 'Mountain Biking' });
    await state.edit(user, 0);
    expect(state.canConfigure()).toBe(true);
    expect(state.configuring()).toBe(false);
    state.updatePerformanceContext('Cycling');
    await state.save();
    expect(user.settings.dashboardSettings.tiles[0]['displaySettings']).toEqual({ performanceContext: 'Cycling' });
  });
  it('ignores invalid performance changes and changes for other chart kinds', async () => {
    await state.select(user, calendar);
    state.updatePerformanceContext('Cycling');
    expect(state.draft()?.['displaySettings']?.performanceContext).toBeUndefined();
    const entry = getDashboardChartCatalog().find(item => item.definition.id === 'curated-durability')!;
    await state.select(user, entry);
    state.updatePerformanceContext('');
    expect(state.draft()?.['displaySettings']).toBeUndefined();
  });
  it('preserves legacy Sleep presentation and placement when changing its source or range', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-sleep')!.tile);
    tile.order = 0; tile.name = 'My sleep';
    delete tile['healthMetric']; delete tile['healthSection'];
    tile.size = { columns: 2, rows: 2 };
    user.settings.dashboardSettings.tiles = [tile];
    await state.edit(user, 0);
    state.updateHealthSettings({ metric: 'sleep', range: '90d', sourceKey: 'saved-source' });
    await state.save();
    expect(user.settings.dashboardSettings.tiles[0]).toMatchObject({
      name: 'My sleep', order: 0, size: tile.size,
      healthMetric: { metric: 'sleep', range: '90d', sourceKey: 'saved-source' },
    });
    expect(user.settings.dashboardSettings.tiles[0]['healthSection']).toBeUndefined();
  });

  it('initializes silently and opens only one section without querying or saving', async () => {
    expect(haptics.selection).not.toHaveBeenCalled();
    await state.open('kpi'); await state.open('section:activityOverview');
    expect(state.activeLane()).toBe('section:activityOverview');
    expect(watch).not.toHaveBeenCalled(); expect(persistence.save).not.toHaveBeenCalled();
  });
  it('keeps selection and configuration local until Add, then supports guarded Undo', async () => {
    await state.open(calendar.lane); await state.select(user, calendar);
    expect(user.settings.dashboardSettings.tiles).toHaveLength(0);
    expect(persistence.save).not.toHaveBeenCalled();
    await state.save();
    expect(user.settings.dashboardSettings.tiles).toHaveLength(1);
    expect(state.activeLane()).toBeNull(); expect(state.undoAvailable()).toBe(true);
    expect(getAvailableDashboardCharts(calendar.lane, user.settings.dashboardSettings.tiles).some(entry => entry.definition.id === calendar.definition.id)).toBe(false);
    await state.undo(user);
    expect(user.settings.dashboardSettings.tiles).toHaveLength(0);
    expect(user.settings.dashboardSettings.autoTiles?.activityCalendar?.state).toBe('dismissed');
    expect(state.undoAvailable()).toBe(false);
    expect(haptics.success).toHaveBeenCalledTimes(2);
  });
  it('releases an unchanged preview silently without saving or closing the picker', async () => {
    await state.open(calendar.lane); await state.select(user, calendar);
    haptics.selection.mockClear();
    state.clearPreview();
    expect(state.draft()).toBeNull(); expect(state.selected()).toBeNull(); expect(state.editor()).toBeNull();
    expect(state.activeLane()).toBe(calendar.lane);
    expect(haptics.selection).not.toHaveBeenCalled(); expect(persistence.save).not.toHaveBeenCalled();
  });
  it('does not release a configured or changed draft when the chart list is filtered', async () => {
    await state.select(user, getDashboardChartCatalog().find(entry => entry.definition.category === 'custom')!); state.configure();
    const editor = state.editor();
    state.clearPreview(); expect(state.editor()).toBe(editor);
    state.configuring.set(false);
    editor!.customEventRange = '30d'; state.refreshDraft();
    state.clearPreview(); expect(state.editor()).toBe(editor);
    expect(dialog.open).not.toHaveBeenCalled(); expect(persistence.save).not.toHaveBeenCalled();
  });
  it('keeps fixed tile details read-only and ignores settings without feedback', async () => {
    user.settings.dashboardSettings.tiles = [calendar.tile];
    await state.edit(user, calendar.tile.order);
    haptics.selection.mockClear();
    state.configure();
    expect(state.canConfigure()).toBe(false);
    expect(state.configuring()).toBe(false);
    expect(state.draft()).not.toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(persistence.save).not.toHaveBeenCalled();
  });
  it('does not release a preview while its save is pending', async () => {
    let resolve!: () => void; persistence.save.mockReturnValueOnce(new Promise<void>(done => resolve = done));
    await state.select(user, calendar);
    const draft = state.draft(); const saving = state.save();
    state.clearPreview(); expect(state.draft()).toBe(draft);
    resolve(); await saving;
    expect(persistence.save).toHaveBeenCalledOnce();
  });
  it('writes an explicit empty tile list when undoing the first addition on legacy settings', async () => {
    user.settings.dashboardSettings = {} as never;
    await state.select(user, calendar); await state.save(); await state.undo(user);
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    expect(persistence.save.mock.calls.at(-1)?.[2].tiles).toEqual([]);
  });
  it('preserves the draft and original layout when saving fails', async () => {
    await state.open(calendar.lane); await state.select(user, calendar);
    persistence.save.mockRejectedValueOnce(new DashboardConfigurationConflict());
    await state.save();
    expect(state.editor()).not.toBeNull(); expect(state.draft()).not.toBeNull();
    expect(state.error()).toContain('dashboard changed'); expect(user.settings.dashboardSettings.tiles).toHaveLength(0);
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).toHaveBeenCalledTimes(1);
  });
  it('opens existing custom charts for editing in Activity Overview without changing their saved settings', async () => {
    const custom = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.category === 'custom')!.tile);
    custom['dataType'] = 'DeviceName';
    user.settings.dashboardSettings.tiles = [custom];
    await state.edit(user, custom.order);
    expect(state.activeLane()).toBe('section:activityOverview');
    expect(state.editor()?.mode).toBe('edit');
    expect(state.draft()?.['dataType']).toBe('DeviceName');
    expect(user.settings.dashboardSettings.tiles).toEqual([custom]);
    expect(persistence.save).not.toHaveBeenCalled();
  });
  it('requires discarding a dirty draft before switching sections', async () => {
    await state.open('section:activityOverview'); await state.createCustom(user);
    state.editor()!.customEventRange = '30d'; state.refreshDraft();
    await state.open('kpi');
    expect(state.activeLane()).toBe('section:activityOverview'); expect(dialog.open).toHaveBeenCalledTimes(1);
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    await state.open('kpi'); expect(state.activeLane()).toBe('kpi'); expect(state.draft()).toBeNull();
  });
  it('previews an invalid duplicate choice and still guards unsaved changes', async () => {
    user.settings.dashboardSettings.tiles = [calendar.tile];
    await state.open('section:activityOverview'); await state.createCustom(user);
    state.editor()!.category = 'curated'; state.editor()!.curatedChartType = calendar.tile['chartType']; state.refreshDraft();
    expect(state.editor()!.isSaveDisabled).toBe(true);
    expect(state.draft()?.['chartType']).toBe(calendar.tile['chartType']);
    await state.close();
    expect(dialog.open).toHaveBeenCalledOnce(); expect(state.editor()).not.toBeNull();
    expect(persistence.save).not.toHaveBeenCalled();
  });
  it('previews retained chart display settings after changing away and back', async () => {
    const power = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-power-curve')!.tile);
    power['displaySettings'] = { powerCurveCompareMode: 'best30d' };
    user.settings.dashboardSettings.tiles = [power];
    await state.edit(user, power.order);
    state.editor()!.category = 'custom'; state.refreshDraft();
    state.editor()!.syncFormStateFromTile(power); state.refreshDraft();
    expect(state.draft()?.['eventFilters']).toEqual(power['eventFilters']);
    expect(state.draft()?.['displaySettings']).toEqual(power['displaySettings']);
    await state.save();
    expect(user.settings.dashboardSettings.tiles[0]['eventFilters']).toEqual(power['eventFilters']);
  });
  it('requires discarding an open draft before Undo and closes the stale editor after success', async () => {
    await state.select(user, calendar); await state.save();
    await state.open('section:activityOverview'); await state.createCustom(user);
    state.editor()!.customEventRange = '30d'; state.refreshDraft();
    await state.undo(user);
    expect(dialog.open).toHaveBeenCalledOnce(); expect(persistence.save).toHaveBeenCalledTimes(1);
    expect(state.editor()).not.toBeNull(); expect(state.undoAvailable()).toBe(true);
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    await state.undo(user);
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    expect(state.editor()).toBeNull(); expect(state.activeLane()).toBeNull();
  });
  it('disables Undo after another layout change and never removes a different tile', async () => {
    await state.select(user, calendar); await state.save();
    user.settings.dashboardSettings.tiles[0].size.columns = 2;
    state.invalidateUndo(user.settings.dashboardSettings); await state.undo(user);
    expect(state.undoAvailable()).toBe(false); expect(persistence.save).toHaveBeenCalledTimes(1);
    expect(user.settings.dashboardSettings.tiles).toHaveLength(1);
  });
  it('undoes only chart fields when local and persisted event-table filters differ', async () => {
    user.settings.dashboardSettings.eventTableFilters = { searchTerm: 'local search', startDate: 100, endDate: 200 } as never;
    let stored = { tiles: [], eventTableFilters: { searchTerm: 'stored search', startDate: 10, endDate: 20 } };
    persistence.save.mockImplementation(async (_uid, expected, patch) => {
      assertDashboardConfigurationCurrent(stored as never, expected, Object.keys(patch));
      stored = { ...stored, ...structuredClone(patch) };
    });
    await state.select(user, calendar); await state.save();
    user.settings.dashboardSettings.eventTableFilters.searchTerm = 'new local search';
    state.invalidateUndo(user.settings.dashboardSettings);
    expect(state.undoAvailable()).toBe(true);
    await state.undo(user);
    expect(state.error()).toBe('');
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    expect(user.settings.dashboardSettings.eventTableFilters.searchTerm).toBe('new local search');
    expect(stored.tiles).toEqual([]);
    expect(stored.eventTableFilters.searchTerm).toBe('stored search');
    expect(persistence.save.mock.calls.at(-1)?.[2]).not.toHaveProperty('eventTableFilters');
    expect(state.undoAvailable()).toBe(false);
  });
  it('keeps the open draft when a bulk confirmation is cancelled', async () => {
    await state.open(calendar.lane); await state.select(user, calendar);
    await state.bulk(user, 'clear');
    expect(state.draft()).not.toBeNull(); expect(state.activeLane()).toBe(calendar.lane);
    expect(persistence.save).not.toHaveBeenCalled();
  });
  it('clears account-specific drafts and ignores a save completing after the context changes', async () => {
    let resolve!: () => void; persistence.save.mockReturnValueOnce(new Promise<void>(done => resolve = done));
    await state.select(user, calendar); const saving = state.save();
    state.resetContext(); resolve(); await saving;
    expect(state.draft()).toBeNull(); expect(state.undoAvailable()).toBe(false); expect(state.error()).toBe('');
    expect(user.settings.dashboardSettings.tiles).toHaveLength(0);
  });
  it('persists the Today toggle without opening an editor or loading recommendations', async () => {
    await state.bulk(user, 'today');
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(persistence.save).toHaveBeenCalledTimes(1); expect(watch).not.toHaveBeenCalled();
  });
  it.each<DashboardTileLaneKey>(['kpi', 'section:calendar', 'section:health', 'section:trainingState', 'section:performancePower', 'section:activityOverview', 'section:routesMaps'])('preserves every tile when hiding and restoring %s', async lane => {
    user.settings.dashboardSettings.tiles = [structuredClone(calendar.tile)];
    const tiles = user.settings.dashboardSettings.tiles;
    await state.setSectionVisibility(user, lane, false);
    expect(persistence.save).toHaveBeenCalledWith(user.uid, { hiddenSections: [] }, { hiddenSections: [lane] });
    expect(user.settings.dashboardSettings.tiles).toBe(tiles);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([lane]);
    await state.setSectionVisibility(user, lane, true);
    expect(user.settings.dashboardSettings.tiles).toBe(tiles);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([]);
    expect(watch).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledTimes(2); expect(haptics.success).toHaveBeenCalledTimes(2);
  });
  it('undoes visibility without replacing newer tiles or unrelated settings', async () => {
    await state.setSectionVisibility(user, 'section:health', false);
    const tiles = [structuredClone(calendar.tile)];
    user.settings.dashboardSettings.tiles = tiles;
    user.settings.dashboardSettings.showTodaySummary = false;
    await state.undo(user);
    expect(persistence.save.mock.calls.at(-1)?.[2]).toEqual({ hiddenSections: [] });
    expect(user.settings.dashboardSettings.tiles).toBe(tiles);
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([]);
  });
  it('keeps a failed visibility change unchanged and reports the failed save', async () => {
    persistence.save.mockRejectedValueOnce(new DashboardConfigurationConflict());
    await state.setSectionVisibility(user, 'kpi', false);
    expect(user.settings.dashboardSettings.hiddenSections).toBeUndefined();
    expect(state.undoAvailable()).toBe(false); expect(state.busy()).toBe(false);
    expect(state.error()).toContain('dashboard changed');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled();
  });
  it('protects an unsaved draft and clears it only after an accepted visibility change succeeds', async () => {
    await state.select(user, getDashboardChartCatalog().find(entry => entry.definition.category === 'custom')!);
    const editor = state.editor()!;
    editor.customEventRange = '30d'; state.refreshDraft(); haptics.selection.mockClear();
    await state.setSectionVisibility(user, 'section:health', false);
    expect(state.editor()).toBe(editor); expect(persistence.save).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    await state.setSectionVisibility(user, 'section:health', false);
    expect(state.editor()).toBeNull(); expect(state.activeLane()).toBeNull();
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['section:health']);
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('ignores unchanged, invalid and overlapping section visibility requests', async () => {
    await state.setSectionVisibility(user, 'kpi', true);
    await state.setSectionVisibility(user, 'unknown' as never, false);
    expect(persistence.save).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    let finish!: () => void;
    persistence.save.mockReturnValueOnce(new Promise<void>(resolve => finish = resolve));
    const pending = state.setSectionVisibility(user, 'kpi', false);
    await Promise.resolve(); await state.setSectionVisibility(user, 'section:health', false);
    expect(persistence.save).toHaveBeenCalledOnce();
    expect(user.settings.dashboardSettings.hiddenSections).toBeUndefined();
    state.resetContext(); finish(); await pending;
    expect(user.settings.dashboardSettings.hiddenSections).toBeUndefined();
    expect(haptics.success).not.toHaveBeenCalled(); expect(state.undoAvailable()).toBe(false);
  });
  it('reveals a hidden section when a chart is added through the manager, with Undo', async () => {
    user.settings.dashboardSettings.hiddenSections = ['section:health', 'kpi'];
    const entry = getDashboardChartCatalog().find(item => item.definition.id === 'health:steps')!;
    await state.select(user, entry); await state.save();
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['kpi']);
    expect(user.settings.dashboardSettings.tiles).toHaveLength(1);
    await state.undo(user);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['section:health', 'kpi']);
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
  });
  it('can add a removed Calendar while clearing its hidden preference', async () => {
    user.settings.dashboardSettings.hiddenSections = ['section:calendar'];
    await state.setSectionVisibility(user, 'section:calendar', true);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([]);
    expect(user.settings.dashboardSettings.tiles).toEqual([calendar.tile]);
  });
  it.each(['reset', 'all', 'clear'] as const)('clears hidden sections with the %s layout action', async action => {
    user.settings.dashboardSettings.tiles = [structuredClone(calendar.tile)];
    user.settings.dashboardSettings.hiddenSections = ['section:health', 'kpi'];
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    await state.bulk(user, action);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([]);
  });

  it('shows and hides Calendar independently of Today and other saved tiles, with Undo', async () => {
    const custom = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.category === 'custom')!.tile);
    custom.order = 0;
    const original = { ...structuredClone(calendar.tile), order: 1, name: 'My calendar', size: { columns: 2, rows: 2 } };
    user.settings.dashboardSettings = {
      tiles: [custom, original], showTodaySummary: false,
    };
    user.settings.appSettings = { ...user.settings.appSettings, dashboardChartLibrarySeen: { 'section:calendar': 4 } };
    await state.bulk(user, 'calendar');
    expect(user.settings.dashboardSettings.tiles).toEqual([custom]);
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(user.settings.appSettings.dashboardChartLibrarySeen).toEqual({ 'section:calendar': 4 });
    expect(user.settings.dashboardSettings.autoTiles?.activityCalendar?.state).toBe('dismissed');
    expect(state.undoAvailable()).toBe(true);
    expect(state.activeLane()).toBeNull(); expect(state.editor()).toBeNull();
    await state.undo(user);
    expect(user.settings.dashboardSettings.tiles).toEqual([custom, original]);
    await state.bulk(user, 'calendar');
    await state.bulk(user, 'calendar');
    expect(user.settings.dashboardSettings.tiles).toEqual([custom, { ...calendar.tile, order: 1 }]);
    expect(user.settings.dashboardSettings.autoTiles?.activityCalendar?.state).toBe('added');
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(watch).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledTimes(4);
    expect(haptics.success).toHaveBeenCalledTimes(4);
  });
  it('restores Calendar on an intentionally empty dashboard without enabling Today', async () => {
    user.settings.dashboardSettings.showTodaySummary = false;
    await state.bulk(user, 'calendar');
    expect(user.settings.dashboardSettings.tiles).toEqual([calendar.tile]);
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
    await state.undo(user);
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    expect(user.settings.dashboardSettings.showTodaySummary).toBe(false);
  });
  it.each([true, false])('keeps Calendar visibility unchanged when its save fails (visible: %s)', async visible => {
    const before = visible ? [structuredClone(calendar.tile)] : [];
    user.settings.dashboardSettings.tiles = before;
    persistence.save.mockRejectedValueOnce(new DashboardConfigurationConflict());
    await state.bulk(user, 'calendar');
    expect(user.settings.dashboardSettings.tiles).toEqual(before);
    expect(state.error()).toContain('dashboard changed');
    expect(state.undoAvailable()).toBe(false); expect(state.busy()).toBe(false);
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled();
  });
  it('guards repeated Calendar toggles while saving and ignores a completion after switching accounts', async () => {
    let resolve!: () => void;
    persistence.save.mockReturnValueOnce(new Promise<void>(done => resolve = done));
    const saving = state.bulk(user, 'calendar');
    await Promise.resolve();
    await state.bulk(user, 'calendar');
    expect(persistence.save).toHaveBeenCalledOnce(); expect(state.busy()).toBe(true);
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    state.resetContext(); resolve(); await saving;
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
    expect(state.undoAvailable()).toBe(false); expect(state.busy()).toBe(false);
  });
  it('ignores duplicate submissions while a save is pending', async () => {
    let resolve!: () => void; persistence.save.mockReturnValueOnce(new Promise<void>(done => resolve = done));
    await state.select(user, calendar); const saving = state.save(); await state.save();
    expect(state.busy()).toBe(true); expect(persistence.save).toHaveBeenCalledTimes(1);
    resolve(); await saving; expect(state.busy()).toBe(false);
  });
  it('saves independent Health settings and prevents duplicates across placements', async () => {
    const entry=getDashboardChartCatalog().find(item=>item.definition.id==='health:steps')!;
    await state.open(entry.lane);await state.select(user,entry);
    state.updateHealthSettings({metric:'steps',range:'90d',sourceKey:'reading-one'});
    await state.save();
    expect(user.settings.dashboardSettings.tiles[0]['healthMetric']).toEqual({metric:'steps',range:'90d',sourceKey:'reading-one'});
    await state.open(entry.lane);await state.select(user,entry);
    expect(state.editor()?.isSaveDisabled).toBe(true);
  });
  it('moves legacy HRV without changing its configuration and restores it with Undo', async () => {
    const tile=JSON.parse(JSON.stringify(getDashboardChartCatalog().find(item=>item.definition.id==='curated-hrv')!.tile));
    delete tile.healthSection;tile.healthMetric={metric:'heart_rate_variability',range:'1y',sourceKey:'sleep-reading'};tile.size={columns:2,rows:2};
    user.settings.dashboardSettings.tiles=[tile];
    const previous=JSON.parse(JSON.stringify(tile));
    await state.moveHealthTile(user,tile.order,'health');
    expect(user.settings.dashboardSettings.tiles[0]).toEqual({...previous,healthSection:'health'});
    expect(state.undoAvailable()).toBe(true);
    await state.undo(user);expect(user.settings.dashboardSettings.tiles[0]).toEqual(previous);
  });
  it('reveals a hidden destination when moving a chart and restores both changes with Undo', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-hrv')!.tile);
    delete tile['healthSection'];
    user.settings.dashboardSettings = { tiles: [tile], hiddenSections: ['kpi', 'section:health'] };
    await state.moveHealthTile(user, tile.order, 'health');
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['kpi']);
    expect(user.settings.dashboardSettings.tiles[0]['healthSection']).toBe('health');
    await state.undo(user);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['kpi', 'section:health']);
    expect(user.settings.dashboardSettings.tiles).toEqual([tile]);
  });
  it('reveals hidden sections with Add all on a fully configured dashboard', async () => {
    user.settings.dashboardSettings = {
      tiles: getDashboardChartCatalog().map((entry, order) => ({ ...structuredClone(entry.tile), order })),
      showTodaySummary: true, hiddenSections: ['kpi', 'section:health'],
    };
    await state.bulk(user, 'all');
    expect(persistence.save).toHaveBeenCalledOnce();
    expect(user.settings.dashboardSettings.hiddenSections).toEqual([]);
  });
  it('does not start a superseded Calendar restore after the context is destroyed', async () => {
    const pending = state.bulk(user, 'calendar');
    state.resetContext(); await pending;
    expect(persistence.save).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled(); expect(haptics.success).not.toHaveBeenCalled();
    expect(user.settings.dashboardSettings.tiles).toEqual([]);
  });
  it('accepts only one of two simultaneous Calendar restores', async () => {
    let finish!: () => void;
    persistence.save.mockReturnValue(new Promise<void>(resolve => finish = resolve));
    const first = state.bulk(user, 'calendar'); const second = state.bulk(user, 'calendar');
    await Promise.resolve();

    try { expect(persistence.save).toHaveBeenCalledOnce(); }
    finally { finish(); await Promise.all([first, second]); }
  });
  it('leaves a failed move unchanged and reports the persistence error', async () => {
    user.settings.dashboardSettings.hiddenSections = ['section:trainingState'];
    const tile=JSON.parse(JSON.stringify(getDashboardChartCatalog().find(item=>item.definition.id==='curated-sleep')!.tile));
    user.settings.dashboardSettings.tiles=[tile];persistence.save.mockRejectedValueOnce(new Error('offline'));
    await state.moveHealthTile(user,tile.order,'trainingState');
    expect(user.settings.dashboardSettings.tiles[0].healthSection).toBe('health');expect(state.error()).toBe('offline');expect(state.undoAvailable()).toBe(false);
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['section:trainingState']);
  });

});
