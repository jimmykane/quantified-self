import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { DataDistance, DataSwimDistance, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import type {
  DerivedTrainingBuildEventSuggestion,
  DerivedTrainingBuildRaceSuggestion,
  DerivedTrainingDiscipline,
  SetTrainingBuildBenchmarkRequest,
  SetTrainingBuildBenchmarkResponse,
  TrainingBuildBenchmarkSelection,
  TrainingBuildDurationWeeks,
} from '@shared/derived-metrics';
import { getTrainingSportDefinition } from '@shared/training-disciplines';
import { resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import { formatSleepDuration } from '../../helpers/dashboard-sleep-chart.helper';
import { getNumberFormatter } from '../../helpers/number-format.helper';
import { resolveTrainingEventDisplayLabel } from '../../helpers/training-event-label.helper';
import { AppFunctionsService } from '../../services/app.functions.service';
import { AppHapticsService } from '../../services/app.haptics.service';

type TrainingBuildReferenceMode = 'event' | 'period';

type TrainingBuildEventDateFilter = 'all' | 'recent' | 'earlier';

type TrainingBuildEventSort = 'latest' | 'longest' | 'highest-load';

export type TrainingBuildEventSuggestionsState = 'ready' | 'loading' | 'unavailable';

interface TrainingBuildEventOption extends DerivedTrainingBuildEventSuggestion {
  isEligible: boolean;
  detailsText: string;
  displayLabel: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TAGGED_RACES_COLLAPSED_LIMIT = 3;
const EVENT_DETAILS_UNAVAILABLE = 'Activity details unavailable';

export interface TrainingBuildBenchmarkDialogData {
  discipline: DerivedTrainingDiscipline;
  asOfDayMs: number;
  suggestedRaces: DerivedTrainingBuildRaceSuggestion[];
  suggestedEvents?: DerivedTrainingBuildEventSuggestion[];
  eventSuggestionsState?: TrainingBuildEventSuggestionsState;
  selection: TrainingBuildBenchmarkSelection | null;
  unitSettings?: UserUnitSettingsInterface | null;
}

export interface TrainingBuildEventSuggestionsUpdate {
  asOfDayMs: number;
  suggestedRaces: DerivedTrainingBuildRaceSuggestion[];
  suggestedEvents: DerivedTrainingBuildEventSuggestion[];
  state: TrainingBuildEventSuggestionsState;
}

@Component({
  selector: 'app-training-build-benchmark-dialog',
  templateUrl: './training-build-benchmark-dialog.component.html',
  styleUrls: ['./training-build-benchmark-dialog.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TrainingBuildBenchmarkDialogComponent {
  public readonly disciplineLabel: string;
  public mode: TrainingBuildReferenceMode;
  public durationWeeks: TrainingBuildDurationWeeks;
  public eventId: string | null;
  public periodEndDate: string;
  public isSaving = false;
  public errorMessage: string | null = null;
  public visibleSuggestedRaces: TrainingBuildEventOption[] = [];
  public displayedSuggestedRaces: TrainingBuildEventOption[] = [];
  public visibleSuggestedEvents: TrainingBuildEventOption[] = [];
  public eventEligibilityCutoffDayMs = 0;
  public hiddenOverlappingEventCount = 0;
  public eventSuggestionsState: TrainingBuildEventSuggestionsState;
  public eventDateFilter: TrainingBuildEventDateFilter = 'all';
  public eventSort: TrainingBuildEventSort = 'latest';
  public isRaceListExpanded = false;
  public selectedEvent: TrainingBuildEventOption | null = null;
  public selectedBuildStartDayMs: number | null = null;
  public selectedBenchmarkEndDayMs: number | null = null;
  public saveActionLabel = 'Save benchmark';
  public canSave = true;

  constructor(
    @Inject(MAT_DIALOG_DATA) public readonly data: TrainingBuildBenchmarkDialogData,
    private readonly dialogRef: MatDialogRef<TrainingBuildBenchmarkDialogComponent>,
    private readonly functionsService: AppFunctionsService,
    private readonly snackBar: MatSnackBar,
    private readonly changeDetector: ChangeDetectorRef,
    private readonly haptics: AppHapticsService,
  ) {
    this.disciplineLabel = (getTrainingSportDefinition(data.discipline)?.label || data.discipline).toLowerCase();
    const selection = data.selection;
    this.durationWeeks = selection?.durationWeeks || 12;
    this.mode = selection?.mode === 'period' ? 'period' : 'event';
    this.eventId = selection?.mode === 'event' ? selection.eventId : null;
    this.eventSuggestionsState = data.eventSuggestionsState || 'ready';
    this.periodEndDate = selection?.mode === 'period'
      ? this.formatDateInput(selection.endDayMs)
      : this.formatDateInput(this.defaultPeriodEndDayMs());
    this.refreshEventOptions();
  }

  public selectMode(mode: TrainingBuildReferenceMode): void {
    if (this.isSaving || mode === this.mode) {
      return;
    }

    this.mode = mode;
    this.refreshSaveActionLabel();
    this.errorMessage = null;
    this.haptics.selection();
  }

  public updateEventSuggestions(update: TrainingBuildEventSuggestionsUpdate): void {
    this.data.asOfDayMs = update.asOfDayMs;
    this.data.suggestedRaces = update.suggestedRaces;
    this.data.suggestedEvents = update.suggestedEvents;
    this.eventSuggestionsState = update.state;
    this.refreshEventOptions();
    this.changeDetector.markForCheck();
  }

  public selectDurationWeeks(durationWeeks: TrainingBuildDurationWeeks): void {
    if (this.isSaving || durationWeeks === this.durationWeeks) {
      return;
    }

    const previousAutomaticPeriodEndDate = this.formatDateInput(this.defaultPeriodEndDayMs());

    const usesAutomaticPeriodEndDate = this.data.selection?.mode !== 'period'
      && this.periodEndDate === previousAutomaticPeriodEndDate;

    this.durationWeeks = durationWeeks;
    this.haptics.selection();

    if (usesAutomaticPeriodEndDate) {
      this.periodEndDate = this.formatDateInput(this.defaultPeriodEndDayMs());
    }

    this.refreshEventOptions();

    if (this.selectedEvent && !this.selectedEvent.isEligible) {
      this.eventId = null;
      this.refreshSelectedEvent();

      if (this.mode === 'event') {
        this.errorMessage = `That event overlaps your current ${durationWeeks}-week build. Choose an earlier event or a shorter build.`;

        return;
      }
    }

    const periodEndDayMs = this.parseDateInput(this.periodEndDate);

    if (this.mode === 'period' && periodEndDayMs !== null && !this.isPeriodEndDayEligible(periodEndDayMs)) {
      this.errorMessage = this.periodOverlapErrorMessage();

      return;
    }

    this.errorMessage = null;
  }

  public selectEvent(eventId: string): void {
    if (this.isSaving || eventId === this.eventId) {
      return;
    }

    this.eventId = eventId;
    this.refreshSelectedEvent();
    this.errorMessage = null;

    if (this.selectedEvent?.isEligible) {
      this.haptics.selection();
    }
  }

  public selectEventOption(value: unknown): void {
    const eventId = `${value || ''}`.trim();

    if (!eventId) {
      return;
    }

    this.selectEvent(eventId);
  }

  public selectEventDateFilter(value: TrainingBuildEventDateFilter): void {
    if (this.isSaving || value === this.eventDateFilter) {
      return;
    }

    this.eventDateFilter = value;
    this.refreshEventOptions();
    this.haptics.selection();
  }

  public selectEventSort(value: TrainingBuildEventSort): void {
    if (this.isSaving || value === this.eventSort) {
      return;
    }

    this.eventSort = value;
    this.refreshEventOptions();
    this.haptics.selection();
  }

  public toggleRaceList(): void {
    if (this.isSaving) {
      return;
    }

    this.isRaceListExpanded = !this.isRaceListExpanded;
    this.refreshDisplayedSuggestedRaces();
    this.haptics.selection();
  }

  public updatePeriodEndDate(value: string): void {
    if (this.isSaving) {
      return;
    }

    this.periodEndDate = value;
    this.refreshSaveActionLabel();
    const endDayMs = this.parseDateInput(value);
    this.errorMessage = endDayMs !== null && !this.isPeriodEndDayEligible(endDayMs)
      ? this.periodOverlapErrorMessage()
      : null;
  }

  public async save(): Promise<void> {
    if (this.isSaving) {
      return;
    }

    const selection = this.buildSelection();

    if (!selection) {
      return;
    }

    await this.persist(selection);
  }

  public async clear(): Promise<void> {
    await this.persist(null);
  }

  private buildSelection(): TrainingBuildBenchmarkSelection | null {
    if (this.mode === 'event') {
      if (!this.selectedEvent || !this.selectedEvent.isEligible) {
        this.errorMessage = 'Choose an eligible historical event.';

        return null;
      }

      return { mode: 'event', durationWeeks: this.durationWeeks, eventId: this.selectedEvent.eventId };
    }

    const endDayMs = this.parseDateInput(this.periodEndDate);

    if (endDayMs === null) {
      this.errorMessage = 'Choose the final day of the historical build.';

      return null;
    }

    if (!this.isPeriodEndDayEligible(endDayMs)) {
      this.errorMessage = this.periodOverlapErrorMessage();

      return null;
    }

    return { mode: 'period', durationWeeks: this.durationWeeks, endDayMs };
  }

  private async persist(selection: TrainingBuildBenchmarkSelection | null): Promise<void> {
    if (this.isSaving) {
      return;
    }

    this.isSaving = true;
    this.errorMessage = null;

    try {
      const request: SetTrainingBuildBenchmarkRequest = {
        discipline: this.data.discipline,
        selection,
      };

      const response = await this.functionsService.call<
        SetTrainingBuildBenchmarkRequest,
        SetTrainingBuildBenchmarkResponse
      >('setTrainingBuildBenchmark', request);

      if (response?.data?.accepted !== true) {
        throw new Error(
          'The benchmark was saved, but the comparison could not be queued. Try again.',
        );
      }

      this.haptics.success();
      this.dialogRef.close({ saved: true, selection });
    } catch (error) {
      const errorMessage = this.resolveErrorMessage(error);
      this.errorMessage = errorMessage;
      this.haptics.error();
      this.snackBar.open(errorMessage, 'Dismiss', {
        duration: 6000,
        politeness: 'assertive',
      });
    } finally {
      this.isSaving = false;
      this.changeDetector.markForCheck();
    }
  }

  private defaultPeriodEndDayMs(): number {
    return this.resolveAsOfDayMs() - ((this.durationWeeks * 7) * DAY_MS);
  }

  private refreshEventOptions(): void {
    this.eventEligibilityCutoffDayMs = this.resolveCurrentBuildStartDayMs();
    this.visibleSuggestedRaces = this.toEventOptions(this.data.suggestedRaces);

    const filteredEventOptions = this.toEventOptions(this.data.suggestedEvents || [])
      .filter(event => this.matchesEventPickerDateFilter(event))
      .filter(event => this.hasUsefulEventIdentity(event));

    this.hiddenOverlappingEventCount = filteredEventOptions.filter(event => !event.isEligible).length;
    this.visibleSuggestedEvents = filteredEventOptions
      .filter(event => event.isEligible)
      .sort((left, right) => this.compareSuggestedEvents(left, right));
    this.refreshDisplayedSuggestedRaces();
    this.refreshSelectedEvent();
  }

  private toEventOptions(events: readonly DerivedTrainingBuildEventSuggestion[]): TrainingBuildEventOption[] {
    const currentStartDayMs = this.resolveCurrentBuildStartDayMs();

    return [...events]
      .sort((left, right) => right.startDayMs - left.startDayMs || left.eventId.localeCompare(right.eventId))
      .map(event => ({
        ...event,
        isEligible: (event.startDayMs - DAY_MS) < currentStartDayMs,
        detailsText: this.formatEventDetails(event),
        displayLabel: resolveTrainingEventDisplayLabel(event.label),
      }));
  }

  private matchesEventPickerDateFilter(event: TrainingBuildEventOption): boolean {
    const recentBoundaryDayMs = this.resolveAsOfDayMs() - (365 * DAY_MS);

    if (this.eventDateFilter === 'recent') {
      return event.startDayMs >= recentBoundaryDayMs;
    }

    if (this.eventDateFilter === 'earlier') {
      return event.startDayMs < recentBoundaryDayMs;
    }

    return true;
  }

  private hasUsefulEventIdentity(event: TrainingBuildEventOption): boolean {
    return !!event.displayLabel || event.detailsText !== EVENT_DETAILS_UNAVAILABLE;
  }

  private compareSuggestedEvents(left: TrainingBuildEventOption, right: TrainingBuildEventOption): number {
    if (this.eventSort === 'longest') {
      return this.compareNullableMetricDescending(left.durationSeconds, right.durationSeconds)
        || this.compareByMostRecent(left, right);
    }

    if (this.eventSort === 'highest-load') {
      return this.compareNullableMetricDescending(left.trainingStressScore, right.trainingStressScore)
        || this.compareByMostRecent(left, right);
    }

    return this.compareByMostRecent(left, right);
  }

  private compareNullableMetricDescending(left: number | null, right: number | null): number {
    if (left === null && right === null) {
      return 0;
    }

    if (left === null) {
      return 1;
    }

    if (right === null) {
      return -1;
    }

    return right - left;
  }

  private compareByMostRecent(
    left: Pick<TrainingBuildEventOption, 'eventId' | 'startDayMs'>,
    right: Pick<TrainingBuildEventOption, 'eventId' | 'startDayMs'>,
  ): number {
    return right.startDayMs - left.startDayMs || left.eventId.localeCompare(right.eventId);
  }

  private formatEventDetails(event: DerivedTrainingBuildEventSuggestion): string {
    const details = [
      this.formatEventDistance(event.distanceMeters),
      Number.isFinite(event.durationSeconds) && event.durationSeconds >= 60
        ? formatSleepDuration(event.durationSeconds)
        : null,
      Number.isFinite(event.trainingStressScore) && event.trainingStressScore >= 0.5 ? `${getNumberFormatter(undefined, {
        maximumFractionDigits: 0,
      }).format(event.trainingStressScore)} TSS` : null,
    ].filter((detail): detail is string => !!detail && detail !== '--');

    return details.join(' · ') || EVENT_DETAILS_UNAVAILABLE;
  }

  private formatEventDistance(value: number | null): string | null {
    if (value === null || !Number.isFinite(value) || value < 0.5) {
      return null;
    }

    const distance = this.data.discipline === 'swimming' ? new DataSwimDistance(value) : new DataDistance(value);
    const formattedDistance = resolveUnitAwareDisplayStat(distance, this.data.unitSettings, { stripRepeatedUnit: true })?.text;

    if (formattedDistance) {
      return formattedDistance;
    }

    const fallbackValue = this.data.discipline === 'swimming' ? value : value / 1000;
    const fallbackUnit = this.data.discipline === 'swimming' ? 'm' : 'km';

    return `${getNumberFormatter(undefined, {
      maximumFractionDigits: this.data.discipline === 'swimming' ? 0 : 1,
    }).format(fallbackValue)} ${fallbackUnit}`;
  }

  private refreshDisplayedSuggestedRaces(): void {
    this.displayedSuggestedRaces = this.isRaceListExpanded
      ? this.visibleSuggestedRaces
      : this.visibleSuggestedRaces.slice(0, TAGGED_RACES_COLLAPSED_LIMIT);
  }

  private refreshSelectedEvent(): void {
    const selected = [...this.visibleSuggestedRaces, ...this.toEventOptions(this.data.suggestedEvents || [])]
      .find(event => event.eventId === this.eventId) || null;

    this.selectedEvent = selected;
    this.selectedBenchmarkEndDayMs = selected ? selected.startDayMs - DAY_MS : null;
    this.selectedBuildStartDayMs = this.selectedBenchmarkEndDayMs === null
      ? null
      : this.selectedBenchmarkEndDayMs - ((this.durationWeeks * 7 - 1) * DAY_MS);
    this.refreshSaveActionLabel();
  }

  private refreshSaveActionLabel(): void {
    if (this.mode === 'period') {
      this.saveActionLabel = 'Save benchmark';
      this.canSave = this.isPeriodEndDayEligible(this.parseDateInput(this.periodEndDate));

      return;
    }

    this.canSave = !!this.selectedEvent?.isEligible;
    this.saveActionLabel = 'Use event';
  }

  private isPeriodEndDayEligible(endDayMs: number | null): boolean {
    return endDayMs !== null && endDayMs < this.resolveCurrentBuildStartDayMs();
  }

  private periodOverlapErrorMessage(): string {
    return `The historical build must end before your current ${this.durationWeeks}-week build begins.`;
  }

  private resolveCurrentBuildStartDayMs(): number {
    return this.resolveAsOfDayMs() - ((this.durationWeeks * 7 - 1) * DAY_MS);
  }

  private resolveAsOfDayMs(): number {
    const asOf = Number(this.data.asOfDayMs);

    if (Number.isFinite(asOf)) {
      const date = new Date(asOf);

      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    }

    const now = new Date();

    return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  }

  private formatDateInput(dayMs: number): string {
    const date = new Date(dayMs);

    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
  }

  private parseDateInput(value: string): number | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }

    const date = new Date(`${value}T00:00:00.000Z`);

    return Number.isFinite(date.getTime()) ? date.getTime() : null;
  }

  private resolveErrorMessage(error: unknown): string {
    const code = `${(error as { code?: unknown } | null)?.code || ''}`.trim();
    const message = `${(error as { message?: unknown } | null)?.message || ''}`.trim();

    if (/app[ -]?check/i.test(code) || /app[ -]?check/i.test(message)) {
      return 'Could not verify your secure session. Refresh the app and try again.';
    }

    return message || 'Could not save this benchmark. Please try again.';
  }
}
