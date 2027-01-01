import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatChipsModule } from '@angular/material/chips';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { of } from 'rxjs';
import { vi, describe, it, expect, beforeEach } from 'vitest';

import { ActivitiesTogglesComponent } from './activities-toggles.component';
import { AppActivitySelectionService } from '../../../services/activity-selection-service/app-activity-selection.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { MatDialog } from '@angular/material/dialog';
import { AppEventService } from '../../../services/app.event.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { LoggerService } from '../../../services/logger.service';
import { ActivityTypes, DataDistance, DataDuration, DistanceUnits, EventImporterJSON, FileType, Privacy } from '@sports-alliance/sports-lib';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { requireTestElement } from '../../../test-support/dom-elements';

const createActivity = (id: string, creatorName: string, serialNumber: string, swInfo = ''): any => ({
  getID: () => id,
  type: 'Run',
  creator: {
    name: creatorName,
    serialNumber,
    swInfo,
  },
  getDuration: () => ({ getDisplayValue: () => '1:00:00' }),
  getDistance: () => new DataDistance(10000),
});

describe('ActivitiesTogglesComponent', () => {
  let component: ActivitiesTogglesComponent;
  let fixture: ComponentFixture<ActivitiesTogglesComponent>;

  let mockDialog: { open: ReturnType<typeof vi.fn> };
  let mockEventService: { updateActivityProperties: ReturnType<typeof vi.fn> };
  let mockSnackBar: { open: ReturnType<typeof vi.fn> };
  let mockLogger: { error: ReturnType<typeof vi.fn> };
  let mockHaptics: { selection: ReturnType<typeof vi.fn> };

  const mockSelectionService = {
    selectedActivities: {
      select: vi.fn(),
      deselect: vi.fn(),
    },
    isActivitySelected: vi.fn((activity: any, selectedActivities: any[] = []) => {
      const activityID = activity?.getID?.();

      if (activityID) {
        return selectedActivities.some((selectedActivity) => selectedActivity?.getID?.() === activityID);
      }

      return selectedActivities.some((selectedActivity) => selectedActivity === activity);
    }),
    selectActivity: vi.fn((activity: any, selectedActivities: any[] = []) => {
      if (mockSelectionService.isActivitySelected(activity, selectedActivities)) {
        return false;
      }

      mockSelectionService.selectedActivities.select(activity);

      return true;
    }),
    deselectActivity: vi.fn((activity: any, selectedActivities: any[] = [], keepAtLeastOneSelected = false) => {
      const activityID = activity?.getID?.();

      const selectedActivityRef = activityID
        ? selectedActivities.find((selectedActivity) => selectedActivity?.getID?.() === activityID)
        : selectedActivities.find((selectedActivity) => selectedActivity === activity);

      if (!selectedActivityRef) {
        return false;
      }

      if (keepAtLeastOneSelected && selectedActivities.length <= 1) {
        return false;
      }

      mockSelectionService.selectedActivities.deselect(selectedActivityRef);

      return true;
    }),
    toggleActivitySelection: vi.fn((activity: any, selectedActivities: any[] = [], keepAtLeastOneSelected = false) => {
      if (mockSelectionService.isActivitySelected(activity, selectedActivities)) {
        return mockSelectionService.deselectActivity(activity, selectedActivities, keepAtLeastOneSelected);
      }

      return mockSelectionService.selectActivity(activity, selectedActivities);
    }),
  };

  const mockColorService = {
    getActivityColor: vi.fn(() => '#ff0000'),
  };

  const user = {
    uid: 'user-1',
    settings: {
      unitSettings: {
        distanceUnits: DistanceUnits.Miles,
      },
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockDialog = { open: vi.fn(() => ({ afterClosed: () => of(undefined) })) };
    mockEventService = {
      updateActivityProperties: vi.fn().mockResolvedValue(undefined),
    };
    mockSnackBar = { open: vi.fn() };
    mockLogger = { error: vi.fn() };
    mockHaptics = { selection: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [NoopAnimationsModule, MatChipsModule, MatButtonModule, MatIconModule, MatTooltipModule],
      declarations: [ActivitiesTogglesComponent],
      providers: [
        { provide: AppActivitySelectionService, useValue: mockSelectionService },
        { provide: AppEventColorService, useValue: mockColorService },
        { provide: MatDialog, useValue: mockDialog },
        { provide: AppEventService, useValue: mockEventService },
        { provide: MatSnackBar, useValue: mockSnackBar },
        { provide: LoggerService, useValue: mockLogger },
        { provide: AppHapticsService, useValue: mockHaptics },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ActivitiesTogglesComponent);
    component = fixture.componentInstance;
  });

  const setupInputs = (owner: boolean) => {
    const a1 = createActivity('a1', 'Garmin', '111', '21.19');
    const a2 = createActivity('a2', 'Wahoo', '222', '3.1');

    const event = {
      getID: () => 'event-1',
      isMerge: true,
      getActivities: () => [a1, a2],
      addStat: vi.fn(),
    };

    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', [a1, a2]);
    fixture.componentRef.setInput('isOwner', owner);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();

    return { event, a1, a2 };
  };

  it('renders real activities with missing, zero and measured duration without inventing time from dates', () => {
    const event = EventImporterJSON.getEventFromJSON({
      name: 'Timing controls', startDate: 0, endDate: 3600000, srcFileType: FileType.FIT,
      description: null, isMerge: false, privacy: Privacy.Private, stats: {}, activities: [],
    });

    const activities = [undefined, 0, 600].map((seconds, index) => {
      const activity = EventImporterJSON.getActivityFromJSON({
        name: null, startDate: 0, endDate: 3600000, type: ActivityTypes.Running,
        creator: { name: 'Synthetic', devices: [] }, powerMeter: false, trainer: false,
        stats: {}, streams: [], laps: [], intensityZones: [], events: [],
      });

      activity.setID(`timing-${index}`);

      if (seconds !== undefined) activity.setDuration(new DataDuration(seconds));

      return activity;
    });

    event.addActivities(activities);
    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', activities);
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('user', user);

    expect(() => fixture.detectChanges()).not.toThrow();
    const rows = component.activityDisplayRows();

    for (const [index, seconds] of [undefined, 0, 600].entries()) {
      const row = rows.find(value => value.trackKey === `timing-${index}`);
      expect(row?.duration).toBe(seconds === undefined ? '' : new DataDuration(seconds).getDisplayValue());
    }

    expect(activities[0].getDuration()).toBeUndefined();
  });

  it('renders edit button only for owner when device chips are shown', () => {
    setupInputs(true);
    const ownerButtons = fixture.nativeElement.querySelectorAll('.chip-device-edit-button');
    expect(ownerButtons.length).toBe(2);

    const fixture2 = TestBed.createComponent(ActivitiesTogglesComponent);
    const c2 = fixture2.componentInstance;
    const a1 = createActivity('a1', 'Garmin', '111');
    const a2 = createActivity('a2', 'Wahoo', '222');
    const event = { getID: () => 'event-2', isMerge: true, getActivities: () => [a1, a2], addStat: vi.fn() };
    fixture2.componentRef.setInput('event', event);
    fixture2.componentRef.setInput('selectedActivities', [a1, a2]);
    fixture2.componentRef.setInput('isOwner', false);
    fixture2.componentRef.setInput('user', user);
    fixture2.detectChanges();

    const nonOwnerButtons = fixture2.nativeElement.querySelectorAll('.chip-device-edit-button');
    expect(c2.shouldShowDeviceNames()).toBe(true);
    expect(nonOwnerButtons.length).toBe(0);
  });

  it('shows device names as primary labels for benchmark events', () => {
    const a1 = createActivity('a1', 'Garmin', '111', '21.19');

    const event = {
      getID: () => 'event-1',
      isMerge: false,
      hasBenchmark: true,
      getActivities: () => [a1],
      addStat: vi.fn(),
    };

    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();

    expect(component.shouldShowDeviceNames()).toBe(true);
    expect(component.getPrimaryLabel(a1)).toBe('Garmin 21.19');
  });

  it('shows activity type as primary label for non-merge non-benchmark events', () => {
    const a1 = createActivity('a1', 'Garmin', '111', '21.19');

    const event = {
      getID: () => 'event-1',
      isMerge: false,
      hasBenchmark: false,
      getActivities: () => [a1],
      addStat: vi.fn(),
    };

    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();

    expect(component.shouldShowDeviceNames()).toBe(false);
    expect(component.getPrimaryLabel(a1)).toBe('Run');
  });

  it('formats chip distance values with the user distance preference', () => {
    setupInputs(false);

    expect(fixture.nativeElement.textContent).toContain('6.22 mi');
  });

  it('updates the selection outline state when the selected recording changes', () => {
    const { a1, a2 } = setupInputs(false);
    const chips = fixture.nativeElement.querySelectorAll('mat-chip-option');

    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.detectChanges();
    expect(chips[0].classList.contains('activity-chip--selected')).toBe(true);
    expect(chips[1].classList.contains('activity-chip--selected')).toBe(false);

    fixture.componentRef.setInput('selectedActivities', [a2]);
    fixture.detectChanges();
    expect(chips[0].classList.contains('activity-chip--selected')).toBe(false);
    expect(chips[1].classList.contains('activity-chip--selected')).toBe(true);
  });

  it('edit button click does not toggle activity selection', () => {
    setupInputs(true);
    const toggleSpy = vi.spyOn(component, 'toggleActivity');

    const firstEditButton = requireTestElement(fixture.nativeElement.querySelector('.chip-device-edit-button'), HTMLButtonElement);
    firstEditButton.click();

    expect(toggleSpy).not.toHaveBeenCalled();
  });

  it('does not deselect when only one activity is selected', () => {
    const { a1 } = setupInputs(true);
    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.detectChanges();

    component.toggleActivity(a1);

    expect(mockSelectionService.selectedActivities.deselect).not.toHaveBeenCalled();
    expect(mockSelectionService.selectedActivities.select).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('deselects when more than one activity is selected', () => {
    const { a1 } = setupInputs(true);

    component.toggleActivity(a1);

    expect(mockSelectionService.selectedActivities.deselect).toHaveBeenCalledWith(a1);
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
  });

  it('selects activity when it is not selected', () => {
    const { a1, a2 } = setupInputs(true);
    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.detectChanges();

    component.toggleActivity(a2);

    expect(mockSelectionService.selectedActivities.select).toHaveBeenCalledWith(a2);
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
  });

  it.each([
    {key: ' ', code: 'Space', keyCode: 32},
    {key: 'Enter', code: 'Enter', keyCode: 13},
  ])('updates comparison selection once for keyboard $code', keyboard => {
    const {a2} = setupInputs(false);
    expect(mockHaptics.selection).not.toHaveBeenCalled();
    const options = fixture.nativeElement.querySelectorAll('[role="option"]');
    options[1].dispatchEvent(new KeyboardEvent('keydown', {...keyboard, bubbles: true}));
    fixture.detectChanges();
    expect(mockSelectionService.selectedActivities.deselect).toHaveBeenCalledTimes(1);
    expect(mockSelectionService.selectedActivities.deselect).toHaveBeenCalledWith(a2);
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
  });

  it('updates comparison selection once for a pointer click', () => {
    const {a2} = setupInputs(false);
    fixture.nativeElement.querySelectorAll('[role="option"]')[1].click();
    fixture.detectChanges();
    expect(mockSelectionService.selectedActivities.deselect).toHaveBeenCalledTimes(1);
    expect(mockSelectionService.selectedActivities.deselect).toHaveBeenCalledWith(a2);
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
  });

  it('keeps hydration and the last selected recording silent', () => {
    const {a1} = setupInputs(false);
    fixture.componentRef.setInput('selectedActivities', [a1]);
    fixture.detectChanges();
    const option = fixture.nativeElement.querySelector('[role="option"]');
    expect(option.getAttribute('aria-disabled')).toBe('true');
    option.dispatchEvent(new KeyboardEvent('keydown', {key: ' ', code: 'Space', keyCode: 32, bubbles: true}));
    option.click();
    expect(mockSelectionService.selectedActivities.deselect).not.toHaveBeenCalled();
    expect(mockSelectionService.selectedActivities.select).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('uses reference equality when activity IDs are missing', () => {
    const noIdA = createActivity('', 'Garmin', '111');
    const noIdB = createActivity('', 'Wahoo', '222');
    noIdA.getID = () => undefined;
    noIdB.getID = () => undefined;

    const event = {
      getID: () => 'event-1',
      isMerge: true,
      getActivities: () => [noIdA, noIdB],
      addStat: vi.fn(),
    };

    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', [noIdA]);
    fixture.componentRef.setInput('isOwner', true);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();

    expect(component.isSelected(noIdA)).toBe(true);
    expect(component.isSelected(noIdB)).toBe(false);
    expect(component.isOnlySelectedActivity(noIdA)).toBe(true);
    expect(component.isOnlySelectedActivity(noIdB)).toBe(false);
  });

  it('renameDevice updates only clicked activity creator patch', async () => {
    const { event, a1 } = setupInputs(true);
    mockDialog.open.mockReturnValue({ afterClosed: () => of('Renamed Device') });

    await component.renameDevice(a1);

    expect(a1.creator.name).toBe('Renamed Device');
    expect(mockEventService.updateActivityProperties).toHaveBeenCalledWith(
      user,
      'a1',
      {
        'creator.name': 'Renamed Device',
      },
    );
    expect(event.addStat).not.toHaveBeenCalled();
  });

  it('rolls back renamed device name when transactional write fails', async () => {
    const { a1 } = setupInputs(true);
    mockDialog.open.mockReturnValue({ afterClosed: () => of('Renamed Device') });
    mockEventService.updateActivityProperties.mockRejectedValueOnce(new Error('transaction write failed'));

    await component.renameDevice(a1);

    expect(a1.creator.name).toBe('Garmin');
    expect(mockEventService.updateActivityProperties).toHaveBeenCalledTimes(1);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockSnackBar.open).toHaveBeenCalledWith('Could not update device name', undefined, { duration: 3500 });
  });

  it('renameDevice exits safely when activity has no creator metadata', async () => {
    const { event, a1 } = setupInputs(true);
    a1.creator = undefined;
    mockDialog.open.mockReturnValue({ afterClosed: () => of('Renamed Device') });

    await component.renameDevice(a1);

    expect(mockEventService.updateActivityProperties).not.toHaveBeenCalled();
    expect(event.addStat).not.toHaveBeenCalled();
    expect(mockSnackBar.open).toHaveBeenCalledWith('Could not update device name', undefined, { duration: 3500 });
  });

  it('renameDevice does nothing when dialog returns cancel/invalid value', async () => {
    const { event, a1 } = setupInputs(true);

    mockDialog.open.mockReturnValueOnce({ afterClosed: () => of(undefined) });
    await component.renameDevice(a1);

    mockDialog.open.mockReturnValueOnce({ afterClosed: () => of('') });
    await component.renameDevice(a1);

    expect(mockEventService.updateActivityProperties).not.toHaveBeenCalled();
    expect(event.addStat).not.toHaveBeenCalled();
  });
});
