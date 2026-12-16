import { Component } from '@angular/core';
import { UploadActivitiesComponent } from '../../upload/upload-activities/upload-activities.component';

/**
 * Owns the desktop Dashboard shell's upload action.
 * AppShellHeader loads this standalone host through a dynamic import so its
 * upload runtime is absent from public-page startup.
 */
@Component({
  selector: 'app-dashboard-header-upload',
  standalone: true,
  imports: [UploadActivitiesComponent],
  templateUrl: './dashboard-header-upload.component.html',
  styleUrls: ['./dashboard-header-upload.component.scss'],
})
export class DashboardHeaderUploadComponent {}
