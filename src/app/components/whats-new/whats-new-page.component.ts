import { Component, effect, inject, PLATFORM_ID, untracked } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { WhatsNewFeedComponent } from './whats-new-feed.component';
import { LoggerService } from '../../services/logger.service';

@Component({
    selector: 'app-whats-new-page',
    standalone: true,
    imports: [CommonModule, WhatsNewFeedComponent],
  template: `
    <div class="page-container qs-whats-new-page">
      <h1 class="mat-headline-large page-title">Release Notes</h1>
      @if (whatsNewService.loadStatus() === 'unavailable') {
        <p role="status">Release notes are temporarily unavailable.</p>
      } @else {
        @if (whatsNewService.loadStatus() === 'snapshot' || whatsNewService.loadStatus() === 'cached') {
          <p role="status">Showing the last available release notes. New updates may take time to appear.</p>
        }
        <app-whats-new-feed></app-whats-new-feed>
      }
    </div>
  `,
    styles: [`
    .page-container {
      padding: 32px 16px;
      max-width: 900px;
      margin: 0 auto;
    }
    .page-title {
      text-align: center;
      margin-bottom: 32px;
    }
  `]
})
export class WhatsNewPageComponent {
    protected readonly whatsNewService = inject(AppWhatsNewService);
    private readonly logger = inject(LoggerService);
    private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
    private markedAsRead = false;

    private readonly markLiveNotesAsRead = effect(() => {
        if (!this.isBrowser || this.markedAsRead || this.whatsNewService.loadStatus() !== 'live') return;

        this.markedAsRead = true;
        untracked(() => {
            void this.whatsNewService.markAsRead().catch(error => {
                this.logger.warn('[WhatsNewPageComponent] Could not mark release notes as read.', error);
            });
        });
    });
}
