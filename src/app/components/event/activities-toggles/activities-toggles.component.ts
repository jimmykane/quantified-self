import {
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { EventInterface, ActivityInterface, User } from '@sports-alliance/sports-lib';
import { AppActivitySelectionService } from '../../../services/activity-selection-service/app-activity-selection.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppEventService } from '../../../services/app.event.service';
import { LoggerService } from '../../../services/logger.service';
import { DeviceNameEditDialogComponent } from './device-name-edit-dialog/device-name-edit-dialog.component';
import { firstValueFrom } from 'rxjs';
import { isMergeOrBenchmarkEvent } from '../../../helpers/event-visibility.helper';
import { resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import { AppHapticsService } from '../../../services/app.haptics.service';

@Component({
  selector: 'app-activities-toggles',
  templateUrl: './activities-toggles.component.html',
  styleUrls: ['./activities-toggles.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})
export class ActivitiesTogglesComponent {
  // Signal inputs
  event = input.required<EventInterface>();
  selectedActivities = input.required<ActivityInterface[]>();
  isOwner = input<boolean>();
  user = input<User>();

  // Injected services
  private changeDetectorRef = inject(ChangeDetectorRef);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);
  private eventService = inject(AppEventService);
  private logger = inject(LoggerService);
  private hapticsService = inject(AppHapticsService);
  public activitySelectionService = inject(AppActivitySelectionService);
  public eventColorService = inject(AppEventColorService);

  // Computed: cache activities array - won't recompute unless event changes
  activities = computed(() => this.event()?.getActivities() ?? []);

  // Computed: pre-calculate colors for all activities
  activityColors = computed(() => {
    const acts = this.activities();
    const colorMap = new Map<string, string>();
    acts.forEach(activity => {
      colorMap.set(activity.getID(), this.eventColorService.getActivityColor(acts, activity));
    });

    return colorMap;
  });

  activityDisplayRows = computed(() => {
    const unitSettings = this.user()?.settings?.unitSettings ?? null;

    return this.activities().map((activity, index) => {
      const duration = activity.getDuration?.();
      const distance = activity.getDistance?.();

      const fallbackDistance = distance
        ? `${distance.getDisplayValue?.() ?? ''}${distance.getDisplayUnit?.() ?? ''}`.trim()
        : '';

      return {
        activity,
        trackKey: activity.getID?.() || `idx-${index}`,
        color: this.activityColors().get(activity.getID()) || '#000',
        primaryLabel: this.getPrimaryLabel(activity),
        duration: `${duration?.getDisplayValue?.() ?? ''}`.trim(),
        distance: distance
          ? resolveUnitAwareDisplayStat(distance, unitSettings, { stripRepeatedUnit: true })?.text ?? fallbackDistance
          : '',
      };
    });
  });

  // Computed: check if device names should show
  shouldShowDeviceNames = computed(() => {
    return isMergeOrBenchmarkEvent(this.event());
  });

  // Computed: normalize current selection into fast lookup sets.
  selectedState = computed(() => {
    const selectedActivities = this.selectedActivities() ?? [];
    const selectedIDs = new Set<string>();
    const selectedRefs = new Set<ActivityInterface>();

    selectedActivities.forEach((selectedActivity) => {
      selectedRefs.add(selectedActivity);
      const selectedID = selectedActivity?.getID?.();

      if (selectedID) {
        selectedIDs.add(selectedID);
      }
    });

    return {
      selectedIDs,
      selectedRefs,
      selectedCount: selectedActivities.length,
    };
  });

  /**
   * Check if an activity is selected.
   */
  isSelected(activity: ActivityInterface): boolean {
    return this.activitySelectionService.isActivitySelected(activity, this.selectedActivities());
  }

  /**
   * Toggle activity selection.
   */
  toggleActivity(activity: ActivityInterface): void {
    if (this.activitySelectionService.toggleActivitySelection(activity, this.selectedActivities(), true)) {
      this.hapticsService.selection();
    }
  }

  canDeselectActivity(activity: ActivityInterface): boolean {
    return !this.isSelected(activity) || this.selectedState().selectedCount > 1;
  }

  isOnlySelectedActivity(activity: ActivityInterface): boolean {
    return this.selectedState().selectedCount === 1 && this.isSelected(activity);
  }

  async renameDevice(activity: ActivityInterface): Promise<void> {
    const user = this.user();
    const event = this.event();

    if (!user || !event) {
      return;
    }

    const currentName = `${activity.creator?.name ?? ''}`.trim();

    const dialogRef = this.dialog.open(DeviceNameEditDialogComponent, {
      width: '420px',
      data: {
        activityID: activity.getID(),
        currentName,
        swInfo: activity.creator?.swInfo || '',
      },
    });

    const newName = await firstValueFrom(dialogRef.afterClosed());

    if (!newName) {
      return;
    }

    const creator = activity.creator;

    if (!creator) {
      this.snackBar.open('Could not update device name', undefined, { duration: 3500 });

      return;
    }

    const activityID = activity.getID();

    if (!activityID) {
      this.snackBar.open('Could not update device name', undefined, { duration: 3500 });

      return;
    }

    const previousName = creator.name;
    creator.name = newName;

    try {
      const activityPatch = {
        'creator.name': newName,
      };

      await this.eventService.updateActivityProperties(
        user,
        activityID,
        activityPatch,
      );
      this.snackBar.open('Device name updated', undefined, { duration: 2500 });
    } catch (error: unknown) {
      creator.name = previousName;
      this.logger.error('[ActivitiesTogglesComponent] Failed to persist renamed device', {
        activityID,
        eventID: event.getID?.() ?? null,
        error,
      });
      this.snackBar.open('Could not update device name', undefined, { duration: 3500 });
    } finally {
      this.changeDetectorRef.markForCheck();
    }
  }

  /**
   * Get the device display name for an activity.
   */
  getDeviceName(activity: ActivityInterface): string {
    const name = activity.creator?.name || '';
    const swInfo = activity.creator?.swInfo || '';
    const label = swInfo ? `${name} ${swInfo}` : name;

    return `${label}`.trim() || activity.type || '';
  }

  getPrimaryLabel(activity: ActivityInterface): string {
    if (this.shouldShowDeviceNames()) {
      return this.getDeviceName(activity);
    }

    return activity.type || '';
  }

  /**
   * Get the color for an activity from the pre-calculated map.
   */
  getActivityColor(activity: ActivityInterface): string {
    return this.activityColors().get(activity.getID()) || '#000';
  }

  /**
   * Track activities by ID for better rendering performance.
   */
  trackByActivityId(index: number, activity: ActivityInterface): string {
    return activity.getID() || `idx-${index}`;
  }
}
