import { Component, Input } from '@angular/core';

@Component({
    selector: 'app-service-syncing-state',
    template: `
    <div class="service-syncing-state" role="status" aria-live="polite">
      <mat-spinner class="qs-spinner-accent" [diameter]="diameter" aria-hidden="true"></mat-spinner>
      <span>{{ message }}</span>
    </div>
  `,
    styleUrls: ['./service-syncing-state.component.css'],
    standalone: false
})
export class ServiceSyncingStateComponent {
    @Input() message = 'Syncing connection details...';
    @Input() diameter = 30;
}
