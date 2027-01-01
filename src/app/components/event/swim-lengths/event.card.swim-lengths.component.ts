import { getRejectedSwimTiming, SWIM_TIMING_UNAVAILABLE_REASON } from '@shared/swim-timing';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, inject } from '@angular/core';
import {
  ActivityInterface,
  DataActiveLengths,
  convertSpeedToSwimPace,
  DataStrokeRate,
  DataDuration,
  DataEnergy,
  DataHeartRate,
  DataInterface,
  DataSwimPace,
  DynamicDataLoader,
  EventInterface,
  LapInterface,
  UserUnitSettingsInterface,
} from '@sports-alliance/sports-lib';
import {
  AppSwimLength, getActivitySwimLengths, getSwimLapLengths, getSwimStrokeLabel, isRestSwimLength,
} from '../../../helpers/event-swim-length.helper';
import { isMergeOrBenchmarkEvent } from '../../../helpers/event-visibility.helper';
import { createSwimDistanceDisplayStat, resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import {
  SWIM_TABLE_HEADER_TOOLTIPS, getActiveSwimLengthCadence, getCompleteSwimLengthSum, getNormalizedSwolf,
  getSwimLengthDistance, getSwimLengthDuration, getSwimLengthHeartRateAverage, getSwimLengthPace, getSwolfColumnLabel, sumSwimValues,
} from '../../../helpers/event-swim-analytics.helper';
import { getSwimCoverage, SwimCoverage } from '../../../helpers/event-swim-coverage.helper';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { getDerivedSwimIntervalLengths } from '../../../helpers/event-swim-interval-metadata.helper';
import {
  getNominalSwimDistanceDisplayContext, getNominalSwimLengthsDisplayMeters, NominalSwimDistanceDisplayContext,
} from '../../../helpers/event-swim-distance-display.helper';

interface SwimLengthTableRow {
  '#': number;
  Lap: string;
  Split: string;
  Duration: string;
  timingExplanation?: string;
  distanceExplanation?: string;
  Distance: string;
  Type: string;
  Stroke: string;
  Strokes: string;
  'Swim Pace': string;
  'Average Stroke Rate': string;
  'Average Heart Rate': string;
  SWOLF: string;
  'Normalized SWOLF': string;
  isRest?: boolean;
  Energy: string;
}

interface SwimLengthTableColumn {
  name: string;
  sticky: boolean;
  numeric: boolean;
}

interface SwimLengthRowView {
  swimLength: AppSwimLength;
  row: SwimLengthTableRow;
}

interface SwimLengthGroupView {
  key: string;
  label: string;
  summaryRow: SwimLengthTableRow;
  activeDuration: string;
  restDuration: string;
  rows: SwimLengthTableRow[];
  columns: SwimLengthTableColumn[];
  columnNames: string[];
  expanded: boolean;
}

interface SwimLengthActivityView {
  key: string;
  activity: ActivityInterface;
  label: string;
  groups: SwimLengthGroupView[];
  coverage: SwimCoverage | null;
  coverageExpanded: boolean;
  affectedLengthsExpanded: boolean;
  coverageId: string;
}

interface PendingSwimLengthActivityView extends Omit<SwimLengthActivityView, 'label'> {
  baseLabel: string;
}

@Component({
  selector: 'app-event-card-swim-lengths',
  templateUrl: './event.card.swim-lengths.component.html',
  styleUrls: ['./event.card.swim-lengths.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class EventCardSwimLengthsComponent implements OnChanges {
  @Input() event!: EventInterface;
  @Input() selectedActivities: ActivityInterface[] = [];
  @Input() unitSettings!: UserUnitSettingsInterface;

  @Input() lap: LapInterface | null = null;
  public lapLengthTable: Pick<SwimLengthGroupView, 'rows' | 'columns' | 'columnNames'> | null = null;
  public swolfColumnLabel = '';
  public readonly columnTooltips: Readonly<Record<string, string>> = {
    ...SWIM_TABLE_HEADER_TOOLTIPS,
    'Average Stroke Rate': 'Recorded stroke rate for this length, in strokes per minute.',
    'Swim Pace': 'Swim pace for this length, using recorded speed when available.',
  };

  public activitiesWithSwimLengths: ActivityInterface[] = [];
  public swimLengthViews: SwimLengthActivityView[] = [];
  private readonly hapticsService = inject(AppHapticsService);

  constructor(private changeDetectorRef: ChangeDetectorRef) {}

  ngOnChanges(): void {
    this.updateData();
  }

  public onGroupHeaderKeydown(event: KeyboardEvent): void {
    if ((event.key !== 'Enter' && event.key !== ' ')
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    // Material toggles headers directly on Enter/Space, without generating a click.
    this.hapticsService.selection();
  }

  public toggleCoverage(view: SwimLengthActivityView): void {
    if (!view.coverage) return;
    view.coverageExpanded = !view.coverageExpanded;
    this.hapticsService.selection();
  }

  public toggleAffectedLengths(view: SwimLengthActivityView): void {
    if (!view.coverage || !view.coverageExpanded) return;
    view.affectedLengthsExpanded = !view.affectedLengthsExpanded;
    this.hapticsService.selection();
  }

  private updateData(): void {
    const previousViews = this.swimLengthViews;

    const expandedGroupKeys = new Set(this.swimLengthViews.flatMap(view => view.groups)
      .filter(group => group.expanded).map(group => group.key));

    this.swolfColumnLabel = getSwolfColumnLabel(this.unitSettings);
    this.lapLengthTable = null;
    this.activitiesWithSwimLengths = [];
    this.swimLengthViews = [];

    if (!Array.isArray(this.selectedActivities) || this.selectedActivities.length === 0) {
      this.changeDetectorRef.markForCheck();

      return;
    }

    if (this.lap) {
      const activity = this.selectedActivities[0];
      const displayContext = getNominalSwimDistanceDisplayContext(activity);
      // Interval membership is local to the table; retain original lap numbers in
      // the recorded detail rows instead of exposing the adapter's synthetic indexes.
      const lengths = getDerivedSwimIntervalLengths(this.lap) ?? getSwimLapLengths(activity).get(this.lap) ?? [];

      const rowViews = lengths.map(swimLength => ({
        swimLength, row: this.buildSwimLengthRow(swimLength, displayContext),
      }));

      const rows = this.buildGroupRows(rowViews, displayContext);
      const columns = this.buildColumns(rows);
      this.lapLengthTable = { rows, columns, columnNames: columns.map(column => column.name) };
      this.changeDetectorRef.markForCheck();

      return;
    }

    const pendingViews: PendingSwimLengthActivityView[] = [];

    this.selectedActivities.forEach((activity, index) => {
      const displayContext = getNominalSwimDistanceDisplayContext(activity);
      const rowViews = this.generateSwimLengthRowViews(activity, displayContext);

      if (!rowViews.length) {
        return;
      }

      const key = this.buildActivityKey(activity, index);
      this.activitiesWithSwimLengths.push(activity);
      const recordedActiveLengths = activity.getStat?.(DataActiveLengths.type);
      pendingViews.push({
        key,
        activity,
        baseLabel: this.resolveActivityLabel(activity),
        coverage: getSwimCoverage(rowViews.map(row => row.swimLength), recordedActiveLengths ? recordedActiveLengths.getValue() : undefined),
        coverageId: `swim-coverage-${encodeURIComponent(key)}`,
        coverageExpanded: previousViews.find(view => view.activity === activity)?.coverageExpanded ?? false,
        affectedLengthsExpanded: previousViews.find(view => view.activity === activity)?.affectedLengthsExpanded ?? false,
        groups: this.buildSwimLengthGroups(key, rowViews, displayContext),
      });
    });

    this.swimLengthViews = pendingViews.map((view, index) => {
      const { baseLabel, ...rest } = view;

      return {
        ...rest,
        groups: view.groups.map(group => ({ ...group, expanded: expandedGroupKeys.has(group.key) })),
        label: pendingViews.length <= 1 ? baseLabel : `${baseLabel} ${index + 1}`,
      };
    });

    this.changeDetectorRef.markForCheck();
  }

  private buildActivityKey(activity: ActivityInterface, index: number): string {
    const activityID = `${activity?.getID?.() || ''}`.trim() || `activity-${index + 1}`;

    return `${activityID}-${index}`;
  }

  private generateSwimLengthRowViews(
    activity: ActivityInterface, displayContext: NominalSwimDistanceDisplayContext | null,
  ): SwimLengthRowView[] {
    return getActivitySwimLengths(activity).map((swimLength) => ({
      swimLength,
      row: this.buildSwimLengthRow(swimLength, displayContext),
    }));
  }

  private buildSwimLengthRow(
    swimLength: AppSwimLength, displayContext: NominalSwimDistanceDisplayContext | null,
  ): SwimLengthTableRow {
    return {
      '#': swimLength.index,
      isRest: isRestSwimLength(swimLength),
      Lap: this.formatOptionalInteger(swimLength.lapIndex),
      Split: '',
      Duration: this.formatDuration(swimLength),
      timingExplanation: getRejectedSwimTiming(swimLength) ? SWIM_TIMING_UNAVAILABLE_REASON : undefined,
      Distance: this.formatSwimDistanceValue(getSwimLengthDistance(swimLength),
        getNominalSwimLengthsDisplayMeters(displayContext, [swimLength])),
      Type: this.formatLabel(swimLength.type),
      Stroke: this.formatLabel(swimLength.stroke),
      Strokes: this.formatOptionalInteger(swimLength.strokes),
      'Swim Pace': this.formatOptionalStat(getSwimLengthPace(swimLength)),
      'Average Stroke Rate': this.formatStrokeRate(swimLength.avgCadence),
      'Average Heart Rate': this.formatHeartRate(swimLength.avgHeartRate),
      SWOLF: this.formatDecimal(swimLength.swolf),
      'Normalized SWOLF': isRestSwimLength(swimLength) ? '' : this.formatOptionalStat(getNormalizedSwolf(
        getSwimLengthDuration(swimLength), getSwimLengthDistance(swimLength), swimLength.strokes, this.unitSettings,
      )),
      Energy: this.formatEnergy(swimLength.calories),
    };
  }

  private buildSwimLengthGroups(
    activityKey: string, rowViews: SwimLengthRowView[], displayContext: NominalSwimDistanceDisplayContext | null,
  ): SwimLengthGroupView[] {
    const groupedRows: SwimLengthRowView[][] = [];
    let currentGroup: SwimLengthRowView[] = [];

    rowViews.forEach((rowView) => {
      currentGroup.push(rowView);

      if (this.isIdleOrRestSwimLength(rowView.swimLength)) {
        groupedRows.push(currentGroup);
        currentGroup = [];
      }
    });

    if (currentGroup.length > 0) {
      groupedRows.push(currentGroup);
    }

    return groupedRows.map((groupRows, index) => this.buildSwimLengthGroupView(activityKey, index, groupRows, displayContext));
  }

  private buildSwimLengthGroupView(
    activityKey: string,
    index: number,
    rowViews: SwimLengthRowView[],
    displayContext: NominalSwimDistanceDisplayContext | null,
  ): SwimLengthGroupView {
    const rows = this.buildGroupRows(rowViews, displayContext);
    const firstIndex = rowViews[0]?.swimLength.index ?? index + 1;
    const lastIndex = rowViews[rowViews.length - 1]?.swimLength.index ?? firstIndex;
    const columns = this.buildColumns(rows);

    return {
      key: `${activityKey}-group-${index + 1}-${firstIndex}-${lastIndex}`,
      label: firstIndex === lastIndex ? `Length ${firstIndex}` : `Lengths ${firstIndex}-${lastIndex}`,
      summaryRow: this.buildGroupSummaryRow(rowViews, displayContext),
      activeDuration: this.formatDurationValue(this.completeDuration(
        rowViews.map(rowView => rowView.swimLength).filter(swimLength => !this.isIdleOrRestSwimLength(swimLength)),
      )),
      restDuration: this.formatGroupRestDuration(rowViews),
      rows,
      columns,
      columnNames: columns.map(column => column.name),
      expanded: false,
    };
  }

  private buildGroupRows(rowViews: SwimLengthRowView[], displayContext: NominalSwimDistanceDisplayContext | null): SwimLengthTableRow[] {
    let activeSplitIndex = 0;
    let cumulativeDistance: number | null = 0;
    const nominalDisplayComplete = getNominalSwimLengthsDisplayMeters(displayContext, rowViews.map(view => view.swimLength)) !== undefined;

    return rowViews.map((rowView) => {
      const row = { ...rowView.row };
      const swimLength = rowView.swimLength;

      if (this.isIdleOrRestSwimLength(swimLength)) {
        row.Split = 'Rest';

        if (swimLength.distanceIsInvalid) {
          row.distanceExplanation = 'Set distance is unavailable because this rest length has an invalid recorded distance.';
        }

        return row;
      }

      activeSplitIndex++;
      const splitDistance = getSwimLengthDistance(swimLength);

      if (cumulativeDistance !== null && splitDistance !== null) {
        cumulativeDistance += splitDistance;
        row.Split = this.formatSwimDistanceValue(cumulativeDistance,
          nominalDisplayComplete ? activeSplitIndex * displayContext.poolMeters : undefined);

        return row;
      }

      cumulativeDistance = null;
      row.Split = 'Unavailable';

      if (splitDistance === null) {
        row.distanceExplanation = 'Cumulative distance is unavailable from this length onward because its distance is missing or invalid. A recorded pool length is used only when distance is missing.';
      }

      return row;
    });
  }

  private buildGroupSummaryRow(
    rowViews: SwimLengthRowView[], displayContext: NominalSwimDistanceDisplayContext | null,
  ): SwimLengthTableRow {
    const swimLengths = rowViews.map(rowView => rowView.swimLength);
    const activeSwimLengths = swimLengths.filter(swimLength => !this.isIdleOrRestSwimLength(swimLength));
    const firstIndex = swimLengths[0]?.index ?? 0;
    const lastSwimLength = swimLengths[swimLengths.length - 1];
    const totalDuration = this.completeDuration(swimLengths);

    // An idle length with no distance adds no movement to an active set. Preserve
    // explicit rest distances, and never fill missing active distance with zero.
    const totalDistance = getCompleteSwimLengthSum(swimLengths, length => {
      if (length.distanceIsInvalid) return null;

      if (!isRestSwimLength(length)) return getSwimLengthDistance(length);

      return length.distance === null && activeSwimLengths.length > 0 ? 0 : this.getFiniteDataValue(length.distance);
    });

    const activeDuration = getCompleteSwimLengthSum(activeSwimLengths, getSwimLengthDuration);
    const activeDistance = getCompleteSwimLengthSum(activeSwimLengths, getSwimLengthDistance);
    const totalEnergy = getCompleteSwimLengthSum(swimLengths, length => this.getFiniteDataValue(length.calories));
    const totalStrokes = getCompleteSwimLengthSum(activeSwimLengths, length => length.strokes);
    const avgCadence = getActiveSwimLengthCadence(activeSwimLengths);
    const avgHeartRate = getSwimLengthHeartRateAverage(activeSwimLengths);
    const avgSwolf = this.averageNumericValues(activeSwimLengths, swimLength => swimLength.swolf);

    return {
      '#': firstIndex,
      Lap: this.formatLapRange(swimLengths),
      Split: '',
      Duration: this.formatDurationValue(totalDuration),
      Distance: totalDistance === null && activeSwimLengths.length > 0 ? 'Distance unavailable'
        : this.formatSwimDistanceValue(totalDistance, getNominalSwimLengthsDisplayMeters(displayContext, swimLengths)),
      Type: activeSwimLengths.length === 0 ? 'Rest' : this.isIdleOrRestSwimLength(lastSwimLength) ? 'Set + Rest' : 'Set',
      Stroke: getSwimStrokeLabel(swimLengths),
      Strokes: this.formatOptionalInteger(totalStrokes),
      'Swim Pace': this.formatGroupSwimPace(activeDuration, activeDistance),
      'Average Stroke Rate': avgCadence === null ? '' : this.formatStrokeRate(new DataStrokeRate(avgCadence)),
      'Average Heart Rate': avgHeartRate === null ? '' : this.formatHeartRate(new DataHeartRate(avgHeartRate)),
      SWOLF: this.formatDecimal(avgSwolf),
      'Normalized SWOLF': this.formatOptionalStat(getNormalizedSwolf(activeDuration, activeDistance, totalStrokes, this.unitSettings)),
      Energy: totalEnergy === null ? '' : this.formatUnitAwareStat(new DataEnergy(totalEnergy)),
    };
  }

  private formatGroupRestDuration(rowViews: SwimLengthRowView[]): string {
    const restSwimLengths = rowViews
      .map(rowView => rowView.swimLength)
      .filter(swimLength => this.isIdleOrRestSwimLength(swimLength));

    const restDuration = this.completeDuration(restSwimLengths);

    return this.formatDurationValue(restDuration);
  }

  private resolveActivityLabel(activity: ActivityInterface): string {
    if (!isMergeOrBenchmarkEvent(this.event)) {
      return `${activity?.type || 'Swimming'}`.trim();
    }

    const name = `${activity?.creator?.name || ''}`.trim();
    const swInfo = `${activity?.creator?.swInfo || ''}`.trim();
    const label = swInfo ? `${name} ${swInfo}` : name;

    return label || `${activity?.type || 'Swimming'}`.trim();
  }

  private completeDuration(lengths: AppSwimLength[]): number | null {
    return getCompleteSwimLengthSum(lengths, getSwimLengthDuration);
  }

  private formatDuration(swimLength: AppSwimLength): string {
    return getRejectedSwimTiming(swimLength)?.timerTime !== undefined ? 'Unavailable'
      : this.formatDurationValue(getSwimLengthDuration(swimLength));
  }

  private formatDurationValue(seconds: number | null): string {
    return seconds === null ? '' : resolveUnitAwareDisplayStat(new DataDuration(seconds), this.unitSettings, {
      durationMilliseconds: true,
    })?.text ?? '';
  }

  private formatSwimDistanceValue(distance: number | null, nominalDisplayMeters?: number): string {
    return distance === null ? '' : resolveUnitAwareDisplayStat(
      createSwimDistanceDisplayStat(distance, this.unitSettings, nominalDisplayMeters), this.unitSettings,
    )?.text ?? '';
  }

  private formatEnergy(calories: AppSwimLength['calories']): string {
    return calories === null ? '' : this.formatUnitAwareStat(calories);
  }

  private formatGroupSwimPace(totalDuration: number | null, totalDistance: number | null): string {
    if (totalDuration === null || totalDistance === null || totalDuration <= 0 || totalDistance <= 0) {
      return '';
    }

    return this.formatUnitAwareStat(new DataSwimPace(convertSpeedToSwimPace(totalDistance / totalDuration)));
  }

  private formatStrokeRate(strokeRate: AppSwimLength['avgCadence']): string {
    return strokeRate === null ? '' : this.formatUnitAwareStat(strokeRate);
  }

  private formatHeartRate(heartRate: AppSwimLength['avgHeartRate']): string {
    if (heartRate === null) {
      return '';
    }

    return this.formatUnitAwareStat(heartRate);
  }

  private formatDecimal(value: number | null): string {
    if (value === null) {
      return '';
    }

    return Number.isInteger(value) ? `${value}` : value.toFixed(1);
  }

  private formatOptionalInteger(value: number | null): string {
    return value === null ? '' : `${Math.round(value)}`;
  }

  private formatLapRange(swimLengths: AppSwimLength[]): string {
    const lapIndexes = swimLengths
      .map(swimLength => swimLength.lapIndex)
      .filter((lapIndex): lapIndex is number => typeof lapIndex === 'number' && Number.isFinite(lapIndex));

    if (lapIndexes.length === 0) {
      return '';
    }

    const firstLap = lapIndexes[0];
    const lastLap = lapIndexes[lapIndexes.length - 1];

    return firstLap === lastLap
      ? this.formatOptionalInteger(firstLap)
      : `${this.formatOptionalInteger(firstLap)}-${this.formatOptionalInteger(lastLap)}`;
  }

  private formatLabel(value: string | null): string {
    if (!value) {
      return '';
    }

    return value
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, match => match.toUpperCase());
  }

  private formatOptionalStat(stat: DataInterface | null): string {
    return stat ? this.formatUnitAwareStat(stat) : '';
  }

  private formatUnitAwareStat(stat: DataInterface): string {
    const preferredStat = this.getUnitAwareStat(stat);
    const value = this.getDisplayValueSafe(preferredStat);

    if (!value || value === '[object Object]') {
      return '';
    }

    const unit = this.getDisplayUnitSafe(preferredStat);

    return `${value}${unit ? ` ${unit}` : ''}`.trim();
  }

  private getUnitAwareStat(stat: DataInterface): DataInterface {
    try {
      const convertedStats = DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, this.unitSettings);

      return convertedStats?.[0] ?? stat;
    } catch {
      return stat;
    }
  }

  private getDisplayValueSafe(stat: DataInterface): string {
    try {
      const displayValue = stat.getDisplayValue();

      return displayValue === null || displayValue === undefined
        ? ''
        : `${displayValue}`.trim();
    } catch {
      return '';
    }
  }

  private getDisplayUnitSafe(stat: DataInterface): string {
    try {
      const displayUnit = stat.getDisplayUnit();

      return displayUnit === null || displayUnit === undefined
        ? ''
        : `${displayUnit}`.trim();
    } catch {
      return '';
    }
  }

  private isIdleOrRestSwimLength(swimLength: AppSwimLength | null | undefined): boolean {
    return isRestSwimLength(swimLength);
  }

  private sumNumericValues(
    swimLengths: AppSwimLength[],
    getValue: (swimLength: AppSwimLength) => number | null,
  ): number | null {
    const values: number[] = [];

    swimLengths.forEach((swimLength) => {
      const value = getValue(swimLength);

      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return;
      }

      values.push(value);
    });

    return values.length > 0 ? sumSwimValues(values) : null;
  }

  private averageNumericValues(
    swimLengths: AppSwimLength[],
    getValue: (swimLength: AppSwimLength) => number | null,
  ): number | null {
    const total = this.sumNumericValues(swimLengths, getValue);

    if (total === null) {
      return null;
    }

    const count = swimLengths.filter((swimLength) => {
      const value = getValue(swimLength);

      return typeof value === 'number' && Number.isFinite(value);
    }).length;

    return count > 0 ? total / count : null;
  }

  private getFiniteDataValue(stat: DataInterface | null): number | null {
    try {
      const value = stat?.getValue();

      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  private buildColumns(rows: SwimLengthTableRow[]): SwimLengthTableColumn[] {
    return this.calculateColumnNames(rows).map(name => ({
      name,
      sticky: name === '#',
      numeric: this.isNumericColumn(name),
    }));
  }

  private isNumericColumn(columnName: string): boolean {
    return columnName !== 'Type' && columnName !== 'Stroke';
  }

  private calculateColumnNames(rows: SwimLengthTableRow[]): string[] {
    return this.getColumnsToDisplay().filter((column) => {
      if (column === '#') {
        return true;
      }

      return rows.some(row => this.hasRenderableCellValue(row[column as keyof SwimLengthTableRow]));
    });
  }

  private hasRenderableCellValue(value: unknown): boolean {
    if (typeof value === 'number') {
      return Number.isFinite(value);
    }

    if (typeof value === 'string') {
      return value.trim().length > 0;
    }

    return !!value;
  }

  private getColumnsToDisplay(): string[] {
    return [
      '#',
      'Lap',
      'Split',
      'Duration',
      'Distance',
      'Type',
      'Stroke',
      'Strokes',
      'Swim Pace',
      'Average Stroke Rate',
      'Average Heart Rate',
      'SWOLF',
      'Normalized SWOLF',
      'Energy',
    ];
  }
}
