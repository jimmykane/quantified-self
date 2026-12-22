import { AnalyzeSetupComponent } from '../components/analyze-setup/analyze-setup.component';
import { FirstWorkoutComponent } from '../components/analyze-setup/first-workout.component';
import { ConnectionHistoryOptionComponent, ConnectionHistoryStatusComponent } from '../components/services/connection-history/connection-history.component';
import { NgModule } from '@angular/core';
import { ConnectionsDirectoryComponent } from '../components/services/connections-directory/connections-directory.component';
import { ServicesComponent } from '../components/services/services.component';
import { ServicesRoutingModule } from '../services.routing.module';
import { MaterialModule } from './material.module';
import { SharedModule } from './shared.module';
import { CommonModule } from '@angular/common';
import { HistoryImportFormComponent } from '../components/history-import-form/history-import.form.component';
import { UploadRoutesToServiceComponent } from '../components/upload/upload-routes-to-service/upload-routes-to-service.component';
import { ServicesSuuntoComponent } from '../components/services/suunto/services.suunto.component';
import { ServicesGarminComponent } from '../components/services/garmin/services.garmin.component';
import { ServicesCorosComponent } from '../components/services/coros/services.coros.component';
import { ServicesGoogleHealthComponent } from '../components/services/google-health/services.google-health.component';
import { ServicesWahooComponent } from '../components/services/wahoo/services.wahoo.component';
import { UploadActivitiesToServiceComponent } from '../components/upload/upload-activities-to-service/upload-activities-to-service.component';
import { ServiceConnectionStatusComponent } from '../components/services/service-connection-status/service-connection-status.component';
import { ActivitySyncRouteControlComponent } from '../components/services/activity-sync-route-control/activity-sync-route-control.component';
import { HistoricalActivitySendComponent } from '../components/services/historical-activity-send/historical-activity-send.component';
import { RouteDeliverySyncRouteControlComponent } from '../components/services/route-delivery-sync-route-control/route-delivery-sync-route-control.component';
import { McpConnectionsComponent } from '../components/mcp-connections/mcp-connections.component';
import { ProviderDataFlowMatrixComponent } from '../components/shared/provider-data-flow-matrix/provider-data-flow-matrix.component';
import { GarminPermissionsComponent } from '../components/services/garmin/garmin-permissions.component';

@NgModule({
    imports: [
        CommonModule,
        ConnectionsDirectoryComponent,
        AnalyzeSetupComponent,
        FirstWorkoutComponent,
        ConnectionHistoryOptionComponent,
        ConnectionHistoryStatusComponent,
        SharedModule,
        MaterialModule,
        ServicesRoutingModule,
        McpConnectionsComponent,
        ProviderDataFlowMatrixComponent,
        GarminPermissionsComponent,
    ],
    exports: [],
    declarations: [
        ServicesComponent,
        ServicesSuuntoComponent,
        ServicesGarminComponent,
        ServicesCorosComponent,
        ServicesWahooComponent,
        ServicesGoogleHealthComponent,
        ServiceConnectionStatusComponent,
        ActivitySyncRouteControlComponent,
        HistoricalActivitySendComponent,
        RouteDeliverySyncRouteControlComponent,
        HistoryImportFormComponent,
        UploadRoutesToServiceComponent,
        UploadActivitiesToServiceComponent
    ],
    providers: []
})


export class ServicesModule {
}
