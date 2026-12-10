import { NgModule } from '@angular/core';
import { MaterialModule } from './material.module';
import { SharedModule } from './shared.module';
import { CommonModule } from '@angular/common';
import { CompactSelectComponent } from '../components/shared/compact-select/compact-select.component';
import { EventRoutingModule } from '../event.routing.module';
import { DetailLoadStatusComponent } from '../components/loading/detail-load-status.component';
import { EventCardComponent } from '../components/event/event.card.component';
import { EventCardMapComponent } from '../components/event/map/event.card.map.component';
import { EventCardLapsComponent } from '../components/event/laps/event.card.laps.component';
import { EventCardSwimLengthsComponent } from '../components/event/swim-lengths/event.card.swim-lengths.component';
import { EventCardJumpsComponent } from '../components/event/jumps/event.card.jumps.component';
import { EventCardChartActionsComponent } from '../components/event/chart/actions/event.card.chart.actions.component';
import { EventCardDevicesComponent } from '../components/event/devices/event.card.devices.component';
import { EventSummaryComponent } from '../components/event-summary/event-summary.component';
import { HeaderStatsComponent } from '../components/header-stats/header-stats.component';
import { ActivitiesTogglesComponent } from '../components/event/activities-toggles/activities-toggles.component';
import { EventCardStatsTableComponent } from '../components/event/stats-table/event.card.stats-table.component';
import { EventCardStatsGridComponent } from '../components/event/stats-grid/event.card.stats-grid.component';
import { EventCardChartComponent } from '../components/event/chart/event.card.chart.component';
import { ActivityToggleComponent } from '../components/event/activity-toggle/activity-toggle.component';
import { EventPowerCurveComponent } from '../components/event/power-curve/event.power-curve.component';
import { EventDurabilityCurveComponent } from '../components/event/durability-curve/event.durability-curve.component';
import { EventCadencePowerComponent } from '../components/event/cadence-power/event.cadence-power.component';
import { EventPerformanceChartsComponent } from '../components/event/performance-charts/event.performance-charts.component';
import { EventDiveProfileComponent } from '../components/event/dive-profile/event.dive-profile.component';
import { EventDiveGasTanksComponent } from '../components/event/dive-gas-tanks/event.dive-gas-tanks.component';
import { LapTypeIconComponent } from '../components/lap-type-icon/lap-type-icon.component';
import { EventDetailsSummaryBottomSheetComponent } from '../components/event-summary/event-details-summary-bottom-sheet/event-details-summary-bottom-sheet.component';
import { EventStatsBottomSheetComponent } from '../components/event/stats-table/event-stats-bottom-sheet/event-stats-bottom-sheet.component';
import { EventDevicesBottomSheetComponent } from '../components/event/devices/event-devices-bottom-sheet/event-devices-bottom-sheet.component';

import { JumpMarkerPopupComponent } from '../components/event/map/popups/jump-marker-popup/jump-marker-popup.component';
import { DeviceNameEditDialogComponent } from '../components/event/activities-toggles/device-name-edit-dialog/device-name-edit-dialog.component';
import { BenchmarkModule } from './benchmark.module';
import { TrainingImpactComponent } from '../components/training-impact/training-impact.component';
import { BenchmarkRRComponent } from '../components/benchmark/benchmark-rr.component';
import { SummaryDisclosureComponent } from '../components/shared/summary-disclosure/summary-disclosure.component';

@NgModule({
    imports: [
        CompactSelectComponent,
        CommonModule,
        SharedModule,
        MaterialModule,
        BenchmarkModule,
        EventRoutingModule,
        DetailLoadStatusComponent,
        EventDurabilityCurveComponent,
        EventCadencePowerComponent,
        TrainingImpactComponent,
        BenchmarkRRComponent,
        SummaryDisclosureComponent,
    ],
    exports: [
        EventSummaryComponent
    ],
    declarations: [
        EventCardComponent,
        EventCardMapComponent,
        EventCardStatsTableComponent,
        EventCardStatsGridComponent,
        EventCardLapsComponent,
        EventCardSwimLengthsComponent,
        EventCardJumpsComponent,
        EventCardChartComponent,
        EventCardChartActionsComponent,
        EventCardDevicesComponent,
        EventSummaryComponent,
        EventDetailsSummaryBottomSheetComponent,
        EventStatsBottomSheetComponent,
        EventDevicesBottomSheetComponent,
        HeaderStatsComponent,
        ActivitiesTogglesComponent,
        ActivityToggleComponent,
        EventPowerCurveComponent,
        EventPerformanceChartsComponent,
        EventDiveProfileComponent,
        EventDiveGasTanksComponent,
        LapTypeIconComponent,
        JumpMarkerPopupComponent,
        DeviceNameEditDialogComponent,
    ]
})


export class EventModule {
}
