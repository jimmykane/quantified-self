import { Component, DestroyRef, inject, OnInit, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { WhatsNewFeedComponent } from './whats-new-feed.component';

@Component({
    selector: 'app-whats-new-page',
    standalone: true,
    imports: [PageHeaderComponent, WhatsNewFeedComponent],
    templateUrl: './whats-new-page.component.html',
    styleUrl: './whats-new-page.component.scss',
})
export class WhatsNewPageComponent implements OnInit {
    private readonly whatsNewService = inject(AppWhatsNewService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

    ngOnInit(): void {
        if (this.isBrowser) this.whatsNewService.markAsReadWhenLive(this.destroyRef);
    }
}
