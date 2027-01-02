import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { SessionPresentationService } from '../../services/session-presentation.service';

type FooterMode = 'full' | 'compact' | 'hidden';

@Component({
  selector: 'app-public-layout',
  templateUrl: './public-layout.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class PublicLayoutComponent {
  private readonly session = inject(SessionPresentationService);
  protected readonly signedInFooter = signal<FooterMode>('full');
  protected readonly footer = computed(() => {
    const state = this.session.state();

    return state === 'ready' || state === 'loading-profile' ? this.signedInFooter() : 'full';
  });
}
