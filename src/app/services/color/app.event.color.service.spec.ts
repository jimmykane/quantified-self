import { TestBed } from '@angular/core/testing';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ActivityInterface, ActivityTypeGroups, ActivityTypes } from '@sports-alliance/sports-lib';
import { AppEventColorService } from './app.event.color.service';
import { LoggerService } from '../logger.service';
import { AppColors } from './app.colors';
import { AppDeviceColors } from './app.device.colors';
import { AppActivityTypeGroupColors } from './app.activity-type-group.colors';
import { AppActivityTypeGroupGradients } from './app.activity-type-group.gradients';
import { AppActivityTypeGroupIcons } from './app.activity-type-group.icons';
import { AppDeviceColorPreferenceService } from './app-device-color-preference.service';

describe('AppEventColorService', () => {
  let service: AppEventColorService;
  let mockLoggerService: { warn: ReturnType<typeof vi.fn>, log: ReturnType<typeof vi.fn>, error: ReturnType<typeof vi.fn> };
  let mockDeviceColorPreferenceService: { getPreferredDeviceColor: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockLoggerService = {
      warn: vi.fn(),
      log: vi.fn(),
      error: vi.fn(),
    };
    mockDeviceColorPreferenceService = {
      getPreferredDeviceColor: vi.fn().mockReturnValue(null),
    };

    TestBed.configureTestingModule({
      providers: [
        AppEventColorService,
        { provide: LoggerService, useValue: mockLoggerService },
        { provide: AppDeviceColorPreferenceService, useValue: mockDeviceColorPreferenceService },
      ],
    });

    service = TestBed.inject(AppEventColorService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('getDifferenceColor', () => {
    it('should return Green for percent <= 2', () => {
      expect(service.getDifferenceColor(0)).toBe(AppColors.Green);
      expect(service.getDifferenceColor(2)).toBe(AppColors.Green);
    });

    it('should return Orange for percent > 2 and <= 5', () => {
      expect(service.getDifferenceColor(2.1)).toBe(AppColors.Orange);
      expect(service.getDifferenceColor(5)).toBe(AppColors.Orange);
    });

    it('should return Red for percent > 5', () => {
      expect(service.getDifferenceColor(5.1)).toBe(AppColors.Red);
    });
  });

  describe('getColorByNumber', () => {
    it.each([0, 22, 123])('returns a valid six-digit color for seed %s', (seed) => {
      expect(service.getColorByNumber(seed)).toMatch(/^#[0-9a-fA-F]{6}$/);
    });

    it('should be deterministic', () => {
      expect(service.getColorByNumber(10)).toBe(service.getColorByNumber(10));
      expect(service.getColorByNumber(10)).not.toBe(service.getColorByNumber(11));
    });
  });

  describe('getActivityColor', () => {
    beforeEach(() => {
      service.clearCache();
    });

    it('uses an automatic color for an activity without device metadata', () => {
      const activity = { getID: () => 'anonymous' } as ActivityInterface;
      const knownDevice = { getID: () => 'known', creator: { name: 'Suunto 0' } } as ActivityInterface;
      const activities = [activity, knownDevice];
      expect(service.getActivityColor(activities, activity)).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(service.getActivityColor(activities, knownDevice)).toBe(AppDeviceColors['Suunto 0']);
    });

    it('should return the same color for the same activity (cache hit)', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Player 1' } },
      ];

      const color1 = service.getActivityColor(activities as any, activities[0] as any);
      const color2 = service.getActivityColor(activities as any, activities[0] as any);

      expect(color1).toBe(color2);
    });

    it('should assign distinct colors to two activities with duplicate IDs', () => {
      const activities: any[] = [
        { getID: () => 'dup', creator: { name: 'Player 1' } },
        { getID: () => 'dup', creator: { name: 'Player 2' } },
      ];

      const color1 = service.getActivityColor(activities as any, activities[0] as any);
      const color2 = service.getActivityColor(activities as any, activities[1] as any);

      expect(color1).not.toBe(color2);
    });

    it('should assign distinct colors to two activities with missing IDs', () => {
      const activities: any[] = [
        { getID: () => undefined, creator: { name: 'Player 1' } },
        { getID: () => undefined, creator: { name: 'Player 2' } },
      ];

      const color1 = service.getActivityColor(activities as any, activities[0] as any);
      const color2 = service.getActivityColor(activities as any, activities[1] as any);

      expect(color1).not.toBe(color2);
    });

    it('should return known color for first known-device activity and generated color for subsequent ones', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Suunto 0' } },
        { getID: () => '2', creator: { name: 'Suunto 0' } },
      ];

      const firstColor = service.getActivityColor(activities as any, activities[0] as any);
      const secondColor = service.getActivityColor(activities as any, activities[1] as any);

      expect(firstColor).toBe(AppDeviceColors['Suunto 0']);
      expect(secondColor).not.toBe(firstColor);
    });

    it('should prefer the saved user color for the first matching device activity', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Garmin Edge', swInfo: '3129' } },
        { getID: () => '2', creator: { name: 'Suunto Race' } },
      ];

      mockDeviceColorPreferenceService.getPreferredDeviceColor.mockImplementation((activity: any) =>
        activity.creator.name === 'Garmin Edge' ? '#112233' : null,
      );

      const firstColor = service.getActivityColor(activities as any, activities[0] as any);
      const secondColor = service.getActivityColor(activities as any, activities[1] as any);

      expect(firstColor).toBe('#112233');
      expect(secondColor).not.toBe('#112233');
    });

    it('should expose automatic colors without applying saved user preferences', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Suunto 0', swInfo: '3129' } },
      ];

      mockDeviceColorPreferenceService.getPreferredDeviceColor.mockReturnValue('#112233');

      expect(service.getActivityColor(activities as any, activities[0] as any)).toBe('#112233');
      expect(service.getAutomaticActivityColor(activities as any, activities[0] as any)).toBe(AppDeviceColors['Suunto 0']);
    });

    it('should keep automatic variant colors for later duplicate device activities', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Garmin Edge', swInfo: '3129' } },
        { getID: () => '2', creator: { name: '  garmin   edge  ', swInfo: '3130' } },
      ];

      mockDeviceColorPreferenceService.getPreferredDeviceColor.mockReturnValue('#445566');

      const firstColor = service.getActivityColor(activities as any, activities[0] as any);
      const secondColor = service.getActivityColor(activities as any, activities[1] as any);

      expect(firstColor).toBe('#445566');
      expect(secondColor).not.toBe('#445566');
      expect(mockDeviceColorPreferenceService.getPreferredDeviceColor).toHaveBeenCalledWith(activities[0]);
      expect(mockDeviceColorPreferenceService.getPreferredDeviceColor).toHaveBeenCalledWith(activities[1]);
    });

    it('should handle activity not found in array gracefully and log warning', () => {
      const activities: any[] = [
        { getID: () => '1', creator: { name: 'Player 1' } },
      ];

      const activityNotInArray: any = { getID: () => '99', creator: { name: 'Ghost' } };

      const color = service.getActivityColor(activities as any, activityNotInArray as any);

      expect(mockLoggerService.warn).toHaveBeenCalledWith(expect.stringContaining('Activity not found'));
      expect(color).toMatch(/^#[0-9a-fA-F]+$/);
    });
  });

  describe('getColorForZone', () => {
    it('should return zone color hex', () => {
      const result = service.getColorForZone('Zone 5');
      expect(result).toBe(AppColors.LightestRed);
    });
  });

  describe('getGradientForActivityTypeGroup', () => {
    it('should return a valid linear-gradient string', () => {
      const gradient = service.getGradientForActivityTypeGroup(ActivityTypes.Running);
      expect(gradient).toContain('linear-gradient');
    });

    it('should return mountain-biking gradient for MTB related activities', () => {
      const mountainGradient = service.getGradientForActivityTypeGroup(ActivityTypes.MountainBiking);
      const enduroGradient = service.getGradientForActivityTypeGroup(ActivityTypes['Enduro MTB']);
      const downhillGradient = service.getGradientForActivityTypeGroup(ActivityTypes.DownhillCycling);

      expect(mountainGradient).toBe(enduroGradient);
      expect(mountainGradient).toBe(downhillGradient);
      expect(mountainGradient).toContain('#FF9800');
      expect(mountainGradient).toContain('#43A047');
    });

    it('should use outdoor-adventures gradient for trekking visual treatment', () => {
      const trekkingGradient = service.getGradientForActivityTypeGroup(ActivityTypes.Trekking);

      expect(trekkingGradient).toContain('#55D781');
      expect(trekkingGradient).toContain('#2E7D32');
    });
  });

  describe('getColorForActivityTypeByActivityTypeGroup', () => {
    it('should use mountain-biking color for MTB related activities', () => {
      const expectedMountainBikingColor = AppActivityTypeGroupColors[ActivityTypeGroups.MountainBikingGroup];

      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes.MountainBiking)).toBe(expectedMountainBikingColor);
      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes['Enduro MTB'])).toBe(expectedMountainBikingColor);
      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes.DownhillCycling)).toBe(expectedMountainBikingColor);
      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes.Cycling)).not.toBe(expectedMountainBikingColor);
    });

    it('should use outdoor-adventures color for trekking visual treatment', () => {
      const expectedOutdoorColor = AppActivityTypeGroupColors[ActivityTypeGroups.OutdoorAdventuresGroup];

      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes.Trekking)).toBe(expectedOutdoorColor);
      expect(service.getColorForActivityTypeByActivityTypeGroup(ActivityTypes.Trek)).toBe(expectedOutdoorColor);
    });

    it('should provide a complete visual treatment for newly classified activity groups', () => {
      const cases = [
        { activityType: ActivityTypes.InlineSkating, group: ActivityTypeGroups.SkatingGroup, icon: 'roller_skating' },
        { activityType: ActivityTypes.Flying, group: ActivityTypeGroups.AerialSportsGroup, icon: 'paragliding' },
        { activityType: ActivityTypes.Motorsports, group: ActivityTypeGroups.MotorizedGroup, icon: 'directions_car' },
        { activityType: ActivityTypes.Wheelchair, group: ActivityTypeGroups.AdaptiveMobilityGroup, icon: 'accessible_forward' },
      ];

      cases.forEach(({ activityType, group, icon }) => {
        const gradient = AppActivityTypeGroupGradients[group];

        expect(service.getColorForActivityTypeByActivityTypeGroup(activityType))
          .toBe(AppActivityTypeGroupColors[group]);
        expect(service.getGradientForActivityTypeGroup(activityType)).toContain(gradient.start);
        expect(service.getGradientForActivityTypeGroup(activityType)).toContain(gradient.end);
        expect(AppActivityTypeGroupIcons[group]).toBe(icon);
      });
    });

    it('should use the graphite motorized treatment', () => {
      expect(AppActivityTypeGroupColors[ActivityTypeGroups.MotorizedGroup]).toBe('#546E7A');
      expect(AppActivityTypeGroupGradients[ActivityTypeGroups.MotorizedGroup]).toEqual({
        start: '#546E7A',
        end: '#263238',
      });
    });
  });
});
