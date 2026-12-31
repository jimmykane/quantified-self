import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import { SummaryDisclosureComponent } from '../shared/summary-disclosure/summary-disclosure.component';
import { AppHapticsService } from '../../services/app.haptics.service';
import { FEATURED_PRESS_REFERENCES, PRESS_COVERAGE_GROUPS, PressCoverageGroupId, PressReference } from './press-coverage.content';
import { PressPublicationMarkComponent } from './press-publication-mark.component';

@Component({
  selector: 'app-press-page',
  standalone: true,
  imports: [MatButtonModule, MatIconModule, AppChartSharedModule, PressPublicationMarkComponent, SummaryDisclosureComponent],
  templateUrl: './press-page.component.html',
  styleUrls: ['./press-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PressPageComponent {
  private readonly haptics = inject(AppHapticsService);
  private readonly featureRail = viewChild<ElementRef<HTMLDivElement>>('featureRail');
  private swipeStart: Touch | undefined;
  readonly featured = FEATURED_PRESS_REFERENCES;
  readonly featuredIndex = signal(0);
  readonly featuredReference = computed(() => this.featured[this.featuredIndex()]);
  readonly groups = PRESS_COVERAGE_GROUPS;
  readonly filter = signal<PressCoverageGroupId | 'all'>('all');
  readonly query = signal('');
  readonly visibleGroups = computed(() => {
    const filter = this.filter();
    const query = this.query().trim().toLocaleLowerCase();

    return this.groups.filter(group => filter === 'all' || group.id === filter).map(group => {
      const references = group.references.filter(reference => !query || [
        reference.publication, reference.title, reference.description, reference.kind,
        ...(reference.additionalLinks?.map(link => link.title) ?? []),
      ].join(' ').toLocaleLowerCase().includes(query));

      const byPublication = new Map<string, PressReference[]>();

      for (const reference of references) {
        const entries = byPublication.get(reference.publication) ?? [];
        entries.push(reference);
        byPublication.set(reference.publication, entries);
      }

      return { ...group, references, publications: [...byPublication.values()] };
    }).filter(group => group.references.length > 0);
  });
  readonly referenceCount = computed(() => this.visibleGroups().reduce((count, group) =>
    count + group.references.reduce((total, reference) => total + 1 + (reference.additionalLinks?.length ?? 0), 0), 0));

  selectFeature(index: number): void {
    if (index === this.featuredIndex()) return;
    this.featuredIndex.set(index);
    this.haptics.selection();
    const rail = this.featureRail()?.nativeElement;
    const selected = rail?.querySelectorAll('button')[index];

    if (rail && selected) {
      const railBounds = rail.getBoundingClientRect();
      const buttonBounds = selected.getBoundingClientRect();

      if (buttonBounds.left < railBounds.left) {
        rail.scrollLeft += buttonBounds.left - railBounds.left;
      } else if (buttonBounds.right > railBounds.right) {
        rail.scrollLeft += buttonBounds.right - railBounds.right;
      }
    }
  }

  moveFeature(direction: number): void {
    this.selectFeature((this.featuredIndex() + direction + this.featured.length) % this.featured.length);
  }

  onFeatureKey(event: Event, direction: number): void {
    event.preventDefault();
    this.moveFeature(direction);
    this.featureRail()?.nativeElement.querySelectorAll('button')[this.featuredIndex()]?.focus({ preventScroll: true });
  }

  startSwipe(event: TouchEvent): void {
    this.swipeStart = event.touches[0];
  }

  endSwipe(event: TouchEvent): void {
    const start = this.swipeStart;
    this.swipeStart = undefined;
    const end = event.changedTouches[0];

    if (!start || !end) return;
    const delta = end.clientX - start.clientX;

    if (Math.abs(delta) > 45 && Math.abs(delta) > Math.abs(end.clientY - start.clientY)) {
      this.moveFeature(delta < 0 ? 1 : -1);
    }
  }

  selectFilter(filter: PressCoverageGroupId | 'all'): void {
    if (filter === this.filter()) return;
    this.filter.set(filter);
    this.haptics.selection();
  }
}
