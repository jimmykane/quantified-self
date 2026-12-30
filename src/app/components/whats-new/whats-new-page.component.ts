import { Component, DestroyRef, inject, OnInit, PLATFORM_ID } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { WhatsNewFeedComponent } from './whats-new-feed.component';

@Component({
    selector: 'app-whats-new-page',
    standalone: true,
    imports: [CommonModule, WhatsNewFeedComponent],
  template: `
    <div class="page-container qs-whats-new-page">
      <h1 class="mat-headline-large page-title">Release Notes</h1>
      <app-whats-new-feed></app-whats-new-feed>
    </div>
  `,
    styles: [`
    .page-container {
      padding: var(--space-8) var(--space-4);
      max-width: 900px;
      margin: 0 auto;
    }
    .page-title {
      text-align: center;
      margin-bottom: var(--space-8);
    }
  `]
})
export class WhatsNewPageComponent implements OnInit {
    private readonly whatsNewService = inject(AppWhatsNewService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

    ngOnInit(): void {
        if (this.isBrowser) this.whatsNewService.markAsReadWhenLive(this.destroyRef);
    }
}
