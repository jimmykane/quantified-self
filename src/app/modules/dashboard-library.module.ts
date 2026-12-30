import { CompactSelectComponent } from '../components/shared/compact-select/compact-select.component';
import { DashboardTodayComponent } from '../components/summaries/today/dashboard-today.component';
import { DeferredLoadErrorComponent } from '../components/shared/deferred-load-error/deferred-load-error.component';
import { DashboardPerformanceTrendComponent } from '../components/charts/performance-trend/dashboard-performance-trend.component';
import { DashboardHealthChartComponent } from '../components/charts/health/dashboard-health-chart.component';
import { DailyWorkoutSuggestionComponent } from '../components/summaries/daily-workout-suggestion/daily-workout-suggestion.component';
import { DashboardDailyBriefingComponent } from '../components/summaries/dashboard-daily-briefing/dashboard-daily-briefing.component';
import { TimelineNotesWorkspaceComponent } from '../components/timeline-notes/timeline-notes-workspace.component';
import { ActiveSicknessNoteComponent } from '../components/timeline-notes/active-sickness-note.component';
import { CurrentPlanRestDayComponent } from '../components/plans/current-plan-rest-day.component';
import { ActivityCalendarGridComponent } from '../components/calendar/activity-calendar-grid/activity-calendar-grid.component';
import { DashboardChartPreviewComponent } from '../components/summaries/dashboard-chart-library/dashboard-chart-preview.component';
import { DashboardChartThumbnailComponent } from '../components/summaries/dashboard-chart-library/dashboard-chart-thumbnail.component';
import { DashboardTileEditorComponent } from '../components/summaries/dashboard-chart-library/dashboard-tile-editor.component';
import { DashboardChartLibraryComponent } from '../components/summaries/dashboard-chart-library/dashboard-chart-library.component';
import { NgModule } from '@angular/core';
import { MaterialModule } from './material.module';
import { SharedModule } from './shared.module';
import { CommonModule } from '@angular/common';
import { SummariesComponent } from '../components/summaries/summaries.component';
import { EventsMapComponent } from '../components/events-map/events-map.component';
import { TileChartComponent } from '../components/tile/chart/tile.chart.component';
import { TileMapComponent } from '../components/tile/map/tile.map.component';
import { TileChartActionsComponent } from '../components/tile/actions/chart/tile.chart.actions.component';
import { TileMapActionsComponent } from '../components/tile/actions/map/tile.map.actions.component';
import { TileActionsHeaderComponent } from '../components/tile/actions/header/tile.actions.header.component';
import { BenchmarkModule } from './benchmark.module';
import { AppChartsModule } from './app-charts.module';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { DashboardTileEventFiltersComponent } from '../components/tile/event-filters/dashboard-tile-event-filters.component';
import { DashboardTileBoardComponent } from '../components/summaries/dashboard-tile-board/dashboard-tile-board.component';
import { DashboardTileCellComponent } from '../components/summaries/dashboard-tile-cell/dashboard-tile-cell.component';
import { RoutePreviewMapComponent } from '../components/routes/route-preview-map/route-preview-map.component';
import { ActivityCalendarTileComponent } from '../components/calendar/activity-calendar-tile/activity-calendar-tile.component';
import { UploadActivitiesComponent } from '../components/upload/upload-activities/upload-activities.component';
import { EventTableModule } from './event-table.module';

@NgModule({
    imports: [
        CompactSelectComponent,
        CommonModule,
        DashboardTodayComponent,
        DeferredLoadErrorComponent,
        DashboardHealthChartComponent,
        DashboardPerformanceTrendComponent,
        DashboardDailyBriefingComponent,
        DailyWorkoutSuggestionComponent,
        DashboardChartThumbnailComponent,
        SharedModule,
        MaterialModule,
        AppChartsModule,
        BenchmarkModule,
        DragDropModule,
        EventsMapComponent,
        RoutePreviewMapComponent,
        ActivityCalendarTileComponent,
        ActivityCalendarGridComponent,
        TimelineNotesWorkspaceComponent,
        ActiveSicknessNoteComponent,
        CurrentPlanRestDayComponent,
        UploadActivitiesComponent,
        EventTableModule,
    ],
    exports: [SummariesComponent, DashboardChartLibraryComponent],
    declarations: [
        SummariesComponent,
        DashboardChartPreviewComponent,
        DashboardTileEditorComponent,
        DashboardChartLibraryComponent,
        TileChartActionsComponent,
        TileMapActionsComponent,
        TileActionsHeaderComponent,
        TileChartComponent,
        TileMapComponent,
        DashboardTileEventFiltersComponent,
        DashboardTileBoardComponent,
        DashboardTileCellComponent,
    ]
})
export class DashboardLibraryModule { }
