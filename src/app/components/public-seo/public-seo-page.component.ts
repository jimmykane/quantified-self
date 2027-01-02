import { SectionComponent } from '../shared/section/section.component';
import { SessionPresentationService } from '../../services/session-presentation.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { DeferredLoadErrorComponent } from '../shared/deferred-load-error/deferred-load-error.component';
import { PublicPlanWeekComponent } from './public-plan-week.component';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import type { PublicSeoAction, PublicSeoPage } from './public-seo-pages.content';
import { PublicTrainingCatalogComponent } from './public-training-catalog.component';
import { PublicFeaturePreviewComponent } from './public-feature-preview.component';
import { CompactRowComponent } from '../shared/compact-row/compact-row.component';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';

@Component({
  selector: 'app-public-seo-page',
  standalone: true,
  imports: [SectionComponent, RouterLink, MatButtonModule, MatIconModule, PublicFeaturePreviewComponent, PublicTrainingCatalogComponent, CompactRowComponent, AppChartSharedModule,
    PublicPlanWeekComponent, DeferredLoadErrorComponent],
  templateUrl: './public-seo-page.component.html',
  styleUrls: ['./public-seo-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PublicSeoPageComponent {
  readonly session = inject(SessionPresentationService);
  private readonly route = inject(ActivatedRoute);

  private readonly haptics = inject(AppHapticsService);
  readonly expandedPlan = signal<string | null>(null);

  readonly page = this.route.snapshot.data['publicSeoPage'] as PublicSeoPage;

  readonly actions = computed(() => this.accountActions(this.page.actions));
  readonly closingActions = computed(() => this.accountActions(this.page.closingActions));

  private accountActions(actions: readonly PublicSeoAction[]): PublicSeoAction[] {
    return actions.flatMap(action => {
      if (action.routerLink !== '/login' || this.session.guest()) return [action];

      if (!this.session.ready()) return [];

      return [{ label: 'Dashboard', routerLink: '/dashboard', variant: action.variant, icon: 'dashboard' }];
    });
  }

  toggleWeek(id: string): void {
    this.expandedPlan.update(current => current === id ? null : id);
    this.haptics.selection();
  }
}
