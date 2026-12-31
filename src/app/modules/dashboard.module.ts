import { PreferencesSetupComponent } from '../components/preferences-setup/preferences-setup.component';
import { NotificationOfferComponent } from '../components/notification-offer/notification-offer.component';
import { DashboardActionPromptsComponent } from '../components/dashboard/dashboard-action-prompts/dashboard-action-prompts.component';
import { UploadActivitiesComponent } from '../components/upload/upload-activities/upload-activities.component';
import { EventTableModule } from './event-table.module';
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SharedModule } from './shared.module';
import { MaterialModule } from './material.module';
import { DashboardLibraryModule } from './dashboard-library.module';
import { DashboardRoutingModule } from '../dashboard.routing.module';
import { DashboardComponent } from '../components/dashboard/dashboard.component';
import { HistoryImportCardsComponent } from '../components/history-import-progress/history-import-cards.component';

@NgModule({
  imports: [
    PreferencesSetupComponent, CommonModule, SharedModule, MaterialModule, DashboardLibraryModule,
    NotificationOfferComponent, DashboardRoutingModule, UploadActivitiesComponent, EventTableModule, HistoryImportCardsComponent,
  ],
  declarations: [DashboardComponent, DashboardActionPromptsComponent],
})
export class DashboardModule {}
