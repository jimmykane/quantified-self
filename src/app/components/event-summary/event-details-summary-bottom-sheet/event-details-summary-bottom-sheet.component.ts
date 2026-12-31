import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatSnackBar } from '@angular/material/snack-bar';
import { DataFeeling, DataRPE, type EventInterface, type User } from '@sports-alliance/sports-lib';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { eventDetailsChanges, eventDetailsValues, feedbackOptions } from '../../../helpers/event-details-form.helper';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { EventDetailsService } from '../../../services/event-details.service';

@Component({
  selector: 'app-event-details-summary-bottom-sheet', standalone: false,
  templateUrl: './event-details-summary-bottom-sheet.component.html',
  styleUrls: ['./event-details-summary-bottom-sheet.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventDetailsSummaryBottomSheetComponent {
  readonly data = inject<{ event: EventInterface; user: User }>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref = inject(MatBottomSheetRef<EventDetailsSummaryBottomSheetComponent>);
  private readonly service = inject(EventDetailsService);
  private readonly haptics = inject(AppHapticsService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly destroyRef = inject(DestroyRef);
  readonly original = eventDetailsValues(this.data.event);
  readonly name = signal(this.original.name);
  readonly description = signal(this.original.description);
  readonly feeling = signal(this.original.feeling);
  readonly rpe = signal(this.original.rpe);
  readonly feelings = feedbackOptions('feeling', this.original.feeling, this.data.user.settings?.unitSettings);
  readonly rpeOptions = feedbackOptions('rpe', this.original.rpe, this.data.user.settings?.unitSettings);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly detailsChanges = computed(() => eventDetailsChanges(this.original,
    { name: this.name(), description: this.description(), feeling: this.feeling(), rpe: this.rpe() }));
  readonly hasChanges = computed(() => Object.keys(this.detailsChanges()).length > 0);
  readonly canSave = computed(() => !this.busy() && this.hasChanges());
  private generation = 0;

  constructor() {
    inject(AppAuthService).user$.pipe(takeUntilDestroyed()).subscribe(user => {
      if (user?.uid === this.data.user.uid) return;
      this.generation++; this.name.set(''); this.description.set('');
      this.rpe.set(null); this.feeling.set(null); this.error.set('');
      this.ref.dismiss();
    });
  }
  setRating(kind: 'feeling' | 'rpe', value: number): void {
    const state = kind === 'rpe' ? this.rpe : this.feeling;

    if (this.busy() || value === state()) return;
    state.set(value); this.haptics.selection();
  }
  close(): void { if (this.busy()) return; this.haptics.selection(); this.generation++; this.ref.dismiss(); }

  async save(): Promise<void> {
    if (!this.canSave()) return;
    this.haptics.selection();
    const changes = this.detailsChanges();
    const generation = this.generation;
    const current = () => !this.destroyRef.destroyed && generation === this.generation;
    this.busy.set(true); this.error.set(''); this.ref.disableClose = true;

    try {
      await this.service.saveEventDetails(this.data.user.uid, this.data.event.getID(), changes);

      if (!current()) return;

      if (changes.name) this.data.event.name = changes.name.after;

      if (changes.description) this.data.event.description = changes.description.after;

      if (changes.feeling) this.data.event.addStat(new DataFeeling(changes.feeling.after));

      if (changes.rpe) this.data.event.addStat(new DataRPE(changes.rpe.after));
      this.haptics.success(); this.snackBar.open('Event details saved', undefined, { duration: 2000 }); this.ref.dismiss(true);
    } catch (error) {
      if (current()) { this.error.set(error instanceof Error ? error.message : 'Could not save event details.'); this.haptics.error(); }
    } finally { this.busy.set(false); this.ref.disableClose = false; }
  }
}
