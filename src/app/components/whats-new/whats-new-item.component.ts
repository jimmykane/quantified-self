import { Component, computed, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ChangelogPost, coerceChangelogPostDate } from '../../services/app.whats-new.service';
import { MatButtonModule } from '@angular/material/button';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MarkdownPipe } from '../../helpers/markdown.pipe';

@Component({
    selector: 'app-whats-new-item',
    standalone: true,
    imports: [CommonModule, MatButtonModule, MatExpansionModule, MatTooltipModule, MarkdownPipe],
    templateUrl: './whats-new-item.component.html',
    styleUrls: ['./whats-new-item.component.scss']
})
export class WhatsNewItemComponent {
    public post = input.required<ChangelogPost>();
    public displayMode = input<'compact' | 'full'>('full');
    public isUnread = input<boolean>(false);
    public expanded = input<boolean>(false);
    public notificationLayout = input(false);

    public postClick = output<void>();
    public readonly displayDate = computed(() => coerceChangelogPostDate(this.post().date));

    public onCardClick() {
        if (this.displayMode() === 'compact') {
            this.postClick.emit();
        }
    }
}
