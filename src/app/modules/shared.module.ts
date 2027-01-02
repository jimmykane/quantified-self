import { ActivityFilterPickerComponent } from '../components/shared/activity-filter-picker/activity-filter-picker.component';
import { MergedActivitiesToggleComponent } from '../components/shared/merged-activities-toggle/merged-activities-toggle.component';
import { TableDateFilterComponent } from '../components/shared/table-date-filter/table-date-filter.component';
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MaterialModule } from './material.module';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { PrivacyIconComponent } from '../components/privacy-icon/privacy-icon.component';
import { EventActionsComponent } from '../components/event-actions/event.actions.component';
import { ConfirmationDialogComponent } from '../components/confirmation-dialog/confirmation-dialog.component';
import { DataTypeIconComponent } from '../components/data-type-icon/data-type-icon.component';

import { RouterModule } from '@angular/router';

import { EventSearchComponent } from '../components/event-search/event-search.component';
import { ActivityTypesFilterMenuComponent } from '../components/activity-types-filter-menu/activity-types-filter-menu.component';
import { ActivityTypesMultiSelectComponent } from '../components/activity-types-multi-select/activity-types-multi-select.component';
import { ActivityTypeIconComponent } from '../components/activity-type-icon/activity-type-icon.component';

import { ServiceSyncingStateComponent } from '../components/shared/service-syncing-state/service-syncing-state.component';
import { ServiceSourceIconComponent } from '../components/event-summary/service-source-icon/service-source-icon.component';
import { StatusInfoComponent } from '../components/shared/status-info/status-info.component';
import { BottomSheetHeaderComponent } from '../components/shared/bottom-sheet-header/bottom-sheet-header.component';
import { PeekPanelComponent } from '../components/shared/peek-panel/peek-panel.component';
import { MaterialPillTabsComponent } from '../components/shared/material-pill-tabs/material-pill-tabs.component';
import { MaterialPillTabDirective } from '../components/shared/material-pill-tabs/material-pill-tab.directive';
import { EventSectionHeaderComponent } from '../components/event/section-header/event.section-header.component';
import { SummaryPrimaryInfoComponent } from '../components/shared/summary-primary-info/summary-primary-info.component';
import { HeroMetricsComponent } from '../components/shared/hero-metrics/hero-metrics.component';
import { MapActivityPopupComponent } from '../components/shared/map-activity-popup/map-activity-popup.component';
import { MapLayersActionsComponent } from '../components/map/map-layers-actions/map-layers-actions.component';
import { MyTracksMapLayersControlComponent } from '../components/map/my-tracks-map-layers-control/my-tracks-map-layers-control.component';
import { MapLayersMenuPanelComponent } from '../components/map/shared/map-layers-menu-panel.component';
import { EventIntensityZonesComponent } from '../components/event/intensity-zones/event.intensity-zones.component';
import { MenuRadioListComponent } from '../components/shared/menu-radio-list/menu-radio-list.component';
import { EventChartExportActionsComponent } from '../components/event/chart-export/event-chart-export-actions.component';
import { EventCardChartPanelComponent } from '../components/event/chart/panel/event.card.chart.panel.component';
import { DashboardActionPromptComponent } from '../components/dashboard/dashboard-action-prompt/dashboard-action-prompt.component';
import { WorkspaceSectionNavigationComponent } from '../components/shared/workspace-section-navigation/workspace-section-navigation.component';
import { DurabilityReadingGuideComponent } from '../components/shared/durability-reading-guide/durability-reading-guide.component';
import { ListBackDirective } from '../directives/list-back.directive';
import { BackDismissDirective } from '../directives/back-dismiss.directive';
import { SectionComponent } from '../components/shared/section/section.component';
import { PageHeaderComponent } from '../components/shared/page-header/page-header.component';
import { MetricIndicatorComponent } from '../components/shared/metric-indicator/metric-indicator.component';
import { AppChartSharedModule } from './app-chart-shared.module';
import { MyTracksTripsPanelComponent } from '../components/shared/my-tracks-trips-panel/my-tracks-trips-panel.component';

@NgModule({
    imports: [
        CommonModule,
        ActivityFilterPickerComponent,
        MergedActivitiesToggleComponent,
        TableDateFilterComponent,
        MaterialModule,
        RouterModule,
        ReactiveFormsModule,
        FormsModule,
        ServiceSourceIconComponent,
        DataTypeIconComponent,
        ActivityTypeIconComponent,
        PageHeaderComponent,
        SectionComponent,
        BackDismissDirective,
        ListBackDirective,
        MetricIndicatorComponent,
        AppChartSharedModule,
        EventIntensityZonesComponent,
        EventChartExportActionsComponent,
    ],
    declarations: [
        PrivacyIconComponent,
        EventActionsComponent,
        ConfirmationDialogComponent,
        EventSearchComponent,
        ActivityTypesFilterMenuComponent,
        ActivityTypesMultiSelectComponent,
        ServiceSyncingStateComponent,
        StatusInfoComponent,
        BottomSheetHeaderComponent,
        PeekPanelComponent,
        MaterialPillTabsComponent,
        MaterialPillTabDirective,
        EventSectionHeaderComponent,
        SummaryPrimaryInfoComponent,
        HeroMetricsComponent,
        MapActivityPopupComponent,
        MapLayersActionsComponent,
        MyTracksMapLayersControlComponent,
        MapLayersMenuPanelComponent,
        MenuRadioListComponent,
        EventCardChartPanelComponent,
        DashboardActionPromptComponent,
        WorkspaceSectionNavigationComponent,
        DurabilityReadingGuideComponent,
        MyTracksTripsPanelComponent,
    ],
    providers: [],
    exports: [
        EventChartExportActionsComponent,
        TableDateFilterComponent,
        MergedActivitiesToggleComponent,
        CommonModule,
        MaterialModule,
        RouterModule,
        AppChartSharedModule,
        PrivacyIconComponent,
        EventActionsComponent,
        ConfirmationDialogComponent,
        DataTypeIconComponent,
        ReactiveFormsModule,
        FormsModule,
        EventSearchComponent,
        ActivityTypesFilterMenuComponent,
        ActivityTypesMultiSelectComponent,
        ActivityTypeIconComponent,
        ServiceSyncingStateComponent,
        ServiceSourceIconComponent,
        StatusInfoComponent,
        BottomSheetHeaderComponent,
        PeekPanelComponent,
        MaterialPillTabsComponent,
        MaterialPillTabDirective,
        EventSectionHeaderComponent,
        SummaryPrimaryInfoComponent,
        HeroMetricsComponent,
        MapActivityPopupComponent,
        MapLayersActionsComponent,
        EventIntensityZonesComponent,
        MenuRadioListComponent,
        EventCardChartPanelComponent,
        DashboardActionPromptComponent,
        WorkspaceSectionNavigationComponent,
        DurabilityReadingGuideComponent,
        PageHeaderComponent,
        SectionComponent,
        BackDismissDirective,
        ListBackDirective,
        MetricIndicatorComponent,
        MyTracksTripsPanelComponent,
    ]
})


export class SharedModule {
}
