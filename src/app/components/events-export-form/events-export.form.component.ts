import type { EventRead } from '@shared/event-read';
import { Component, Inject, inject } from '@angular/core';
import { isRunningFamilyActivityType } from '@shared/activity-type-family';

import { UntypedFormControl, UntypedFormGroup, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { FormsAbstract } from '../forms/forms.abstract';
import { User } from '@sports-alliance/sports-lib';
import { AppUserService } from '../../services/app.user.service';
import { AppFileService } from '../../services/app.file.service';
import { DataRPE } from '@sports-alliance/sports-lib';
import { DataAscent } from '@sports-alliance/sports-lib';
import { DataDescent } from '@sports-alliance/sports-lib';
import { DataEnergy } from '@sports-alliance/sports-lib';
import { DataFeeling } from '@sports-alliance/sports-lib';
import { DataSpeedAvg } from '@sports-alliance/sports-lib';
import { DataPaceAvg } from '@sports-alliance/sports-lib';
import { DataSwimPaceAvg } from '@sports-alliance/sports-lib';
import { DataGradeAdjustedPaceAvg } from '@sports-alliance/sports-lib';
import { DataHeartRateAvg } from '@sports-alliance/sports-lib';
import { DataPowerAvg } from '@sports-alliance/sports-lib';
import { DataPowerMax } from '@sports-alliance/sports-lib';
import { DataVO2Max } from '@sports-alliance/sports-lib';
import { DataActivityTypes } from '@sports-alliance/sports-lib';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { DynamicDataLoader } from '@sports-alliance/sports-lib';
import { convertSpeedToPace } from '@sports-alliance/sports-lib';
import { convertSpeedToSwimPace } from '@sports-alliance/sports-lib';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { LoggerService } from '../../services/logger.service';
import { resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';

function formatLocalDateKey(value: Date): string {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, '0');
  const day = `${value.getDate()}`.padStart(2, '0');

  return `${year}-${month}-${day}`;
}


@Component({
  selector: 'app-export-events-form',
  templateUrl: './events-export.form.component.html',
  styleUrls: ['./events-export.form.component.css'],
  providers: [],
  standalone: false
})


export class EventsExportFormComponent extends FormsAbstract {

  public exportFromGroup: UntypedFormGroup;
  public user: User;
  public events: EventRead[];
  public startDate: Date;
  public endDate: Date;
  public isLoading: boolean;
  readonly haptics = inject(AppHapticsService);
  private analyticsService = inject(AppAnalyticsService);
  private logger = inject(LoggerService);


  constructor(
    public dialogRef: MatDialogRef<any>,
    @Inject(MAT_DIALOG_DATA) public data: any,
    protected snackBar: MatSnackBar,
    private userService: AppUserService,
    private fileService: AppFileService,
  ) {
    super(dialogRef, data, snackBar);
    this.user = data.user;
    this.events = data.events;

    if (!this.user || !this.events) {
      throw new Error('Component needs events, user, start date and end date')
    }

    this.events.sort((eventA: EventRead, eventB: EventRead) => {
      return +eventA.startDate - +eventB.startDate;
    });

    this.startDate = this.events[0].startDate;
    this.endDate = this.events[this.events.length - 1].endDate;

    this.exportFromGroup = new UntypedFormGroup({
      startDate: new UntypedFormControl(this.user.settings.exportToCSVSettings.startDate, [
        Validators.required
      ]),
      name: new UntypedFormControl(this.user.settings.exportToCSVSettings.name, []),
      description: new UntypedFormControl(this.user.settings.exportToCSVSettings.description, []),
      activityTypes: new UntypedFormControl(this.user.settings.exportToCSVSettings.activityTypes, []),
      distance: new UntypedFormControl(this.user.settings.exportToCSVSettings.distance, []),
      duration: new UntypedFormControl(this.user.settings.exportToCSVSettings.duration, []),
      ascent: new UntypedFormControl(this.user.settings.exportToCSVSettings.ascent, []),
      descent: new UntypedFormControl(this.user.settings.exportToCSVSettings.descent, []),
      calories: new UntypedFormControl(this.user.settings.exportToCSVSettings.calories, []),
      feeling: new UntypedFormControl(this.user.settings.exportToCSVSettings.feeling, []),
      rpe: new UntypedFormControl(this.user.settings.exportToCSVSettings.rpe, []),
      averageSpeed: new UntypedFormControl(this.user.settings.exportToCSVSettings.averageSpeed, []),
      averagePace: new UntypedFormControl(this.user.settings.exportToCSVSettings.averagePace, []),
      averageSwimPace: new UntypedFormControl(this.user.settings.exportToCSVSettings.averageSwimPace, []),
      averageGradeAdjustedPace: new UntypedFormControl(this.user.settings.exportToCSVSettings.avgGradeAdjustedPace, []),
      averageHeartRate: new UntypedFormControl(this.user.settings.exportToCSVSettings.averageHeartRate, []),
      maximumHeartRate: new UntypedFormControl(this.user.settings.exportToCSVSettings.maximumHeartRate, []),
      averagePower: new UntypedFormControl(this.user.settings.exportToCSVSettings.averagePower, []),
      maximumPower: new UntypedFormControl(this.user.settings.exportToCSVSettings.maximumPower, []),
      vO2Max: new UntypedFormControl(this.user.settings.exportToCSVSettings.vO2Max, []),
    }
    );
  }


  async onSubmit(someEvent) {
    super.onSubmit(someEvent);

    if (this.isLoading || this.exportFromGroup.invalid) return;
    this.haptics.selection();
    // create csv header
    this.user.settings.exportToCSVSettings.startDate = this.exportFromGroup.get('startDate').value;
    this.user.settings.exportToCSVSettings.name = this.exportFromGroup.get('name').value;
    this.user.settings.exportToCSVSettings.description = this.exportFromGroup.get('description').value;
    this.user.settings.exportToCSVSettings.activityTypes = this.exportFromGroup.get('activityTypes').value;
    this.user.settings.exportToCSVSettings.distance = this.exportFromGroup.get('distance').value;
    this.user.settings.exportToCSVSettings.duration = this.exportFromGroup.get('duration').value;
    this.user.settings.exportToCSVSettings.ascent = this.exportFromGroup.get('ascent').value;
    this.user.settings.exportToCSVSettings.descent = this.exportFromGroup.get('descent').value;
    this.user.settings.exportToCSVSettings.calories = this.exportFromGroup.get('calories').value;

    this.user.settings.exportToCSVSettings.feeling = this.exportFromGroup.get('feeling').value;
    this.user.settings.exportToCSVSettings.rpe = this.exportFromGroup.get('rpe').value;
    this.user.settings.exportToCSVSettings.averageSpeed = this.exportFromGroup.get('averageSpeed').value;
    this.user.settings.exportToCSVSettings.averagePace = this.exportFromGroup.get('averagePace').value;
    this.user.settings.exportToCSVSettings.averageSwimPace = this.exportFromGroup.get('averageSwimPace').value;
    this.user.settings.exportToCSVSettings.averageGradeAdjustedPace = this.exportFromGroup.get('averageGradeAdjustedPace').value;
    this.user.settings.exportToCSVSettings.averageHeartRate = this.exportFromGroup.get('averageHeartRate').value;
    this.user.settings.exportToCSVSettings.averagePower = this.exportFromGroup.get('averagePower').value;
    this.user.settings.exportToCSVSettings.maximumPower = this.exportFromGroup.get('maximumPower').value;
    this.user.settings.exportToCSVSettings.vO2Max = this.exportFromGroup.get('vO2Max').value;

    let csvString = ``;
    // Create a csv header
    const headers = [];
    const rows = [];

    if (this.user.settings.exportToCSVSettings.startDate) {
      headers.push(`Date`);
    }

    if (this.user.settings.exportToCSVSettings.name) {
      headers.push(`Name`);
    }

    if (this.user.settings.exportToCSVSettings.description) {
      headers.push(`Description`);
    }

    if (this.user.settings.exportToCSVSettings.description) {
      headers.push(`Activity Types`);
    }

    if (this.user.settings.exportToCSVSettings.distance) {
      headers.push(`Distance`);
    }

    if (this.user.settings.exportToCSVSettings.duration) {
      headers.push(`Duration`);
    }

    if (this.user.settings.exportToCSVSettings.ascent) {
      headers.push(`Ascent`);
    }

    if (this.user.settings.exportToCSVSettings.descent) {
      headers.push(`Descent`);
    }

    if (this.user.settings.exportToCSVSettings.calories) {
      headers.push(`Calories`);
    }

    if (this.user.settings.exportToCSVSettings.feeling) {
      headers.push(`Feeling`);
    }

    if (this.user.settings.exportToCSVSettings.rpe) {
      headers.push('RPE');
    }

    if (this.user.settings.exportToCSVSettings.averageSpeed) {
      headers.push(`Average Speed`);
    }

    if (this.user.settings.exportToCSVSettings.averagePace) {
      headers.push(`Average Pace`);
    }

    if (this.user.settings.exportToCSVSettings.averageSwimPace) {
      headers.push(`Average Swim Pace`);
    }

    if (this.user.settings.exportToCSVSettings.averageGradeAdjustedPace) {
      headers.push(`Average Grade Adjusted Pace`);
    }

    if (this.user.settings.exportToCSVSettings.averageHeartRate) {
      headers.push(`Average Heart Rate`);
    }

    if (this.user.settings.exportToCSVSettings.averagePower) {
      headers.push(`Average Power`);
    }

    if (this.user.settings.exportToCSVSettings.maximumPower) {
      headers.push(`Maximum Power`);
    }

    if (this.user.settings.exportToCSVSettings.vO2Max) {
      headers.push(`VO2Max`);
    }

    csvString += headers.join(',');
    csvString += `\r\n`;

    // Go over the events
    this.events.forEach((event) => {
      const activityTypes = <DataActivityTypes>event.getStat(DataActivityTypes.type);
      const isRunning = activityTypes && isRunningFamilyActivityType(activityTypes.getValue()[0]);
      const isSwimming = activityTypes && [<string>ActivityTypes.swimming, <string>ActivityTypes['open water swimming']].indexOf(activityTypes.getValue()[0]) !== -1;

      const row = [];

      if (this.user.settings.exportToCSVSettings.startDate) {
        row.push(`"${formatLocalDateKey(event.startDate)}"`);
      }

      if (this.user.settings.exportToCSVSettings.name) {
        row.push(`"${event.name}"`);
      }

      if (this.user.settings.exportToCSVSettings.description) {
        row.push(`"${event.description || ''}"`);
      }

      if (this.user.settings.exportToCSVSettings.activityTypes) {
        const stat = event.getStat(DataActivityTypes.type);

        if (!stat) {
          row.push(`""`);
        }

        row.push(`"${event.getActivityTypesAsString()}"`);
      }

      if (this.user.settings.exportToCSVSettings.distance) {
        const distance = event.getDistance();

        const display = resolveUnitAwareDisplayStat(distance, this.user.settings.unitSettings, {
          stripRepeatedUnit: true,
        })?.text ?? `${distance.getDisplayValue()} ${distance.getDisplayUnit()}`.trim();

        row.push(`"${display}"`);
      }

      if (this.user.settings.exportToCSVSettings.duration) {
        const duration = resolveUnitAwareDisplayStat(event.getDuration(), this.user.settings.unitSettings);
        row.push(`"${duration?.text ?? ''}"`);
      }

      if (this.user.settings.exportToCSVSettings.ascent) {
        const stat = event.getStat(DataAscent.type);
        row.push(`"${stat ? resolveUnitAwareDisplayStat(stat, this.user.settings.unitSettings)?.text ?? '' : ''}"`);
      }

      if (this.user.settings.exportToCSVSettings.descent) {
        const stat = event.getStat(DataDescent.type);
        row.push(`"${stat ? resolveUnitAwareDisplayStat(stat, this.user.settings.unitSettings)?.text ?? '' : ''}"`);
      }

      if (this.user.settings.exportToCSVSettings.calories) {
        const stat = event.getStat(DataEnergy.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.feeling) {
        const stat = event.getStat(DataFeeling.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.rpe) {
        const stat = event.getStat(DataRPE.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.averageSpeed) {
        const stat = event.getStat(DataSpeedAvg.type);

        if (!stat) {
          row.push('""');
        } else {
          row.push(`"${DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, this.user.settings.unitSettings)
            .reduce((array, data) => {
              array.push(`${data.getDisplayValue()} ${data.getDisplayUnit()}`);

              return array
            }, []).join('\n')}"`);
        }
      }

      if (this.user.settings.exportToCSVSettings.averagePace) {
        const speedAvg = event.getStat(DataSpeedAvg.type);
        const speedValue = speedAvg ? speedAvg.getValue() : null;

        const stat = event.getStat(DataPaceAvg.type) || (typeof speedValue === 'number' && Number.isFinite(speedValue) && speedValue > 0
          ? new DataPaceAvg(convertSpeedToPace(speedValue))
          : null);

        if (!stat || !isRunning) {
          row.push('""');
        } else {
          row.push(`"${DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, this.user.settings.unitSettings)
            .reduce((array, data) => {
              array.push(`${data.getDisplayValue()} ${data.getDisplayUnit()}`);

              return array
            }, []).join('\n')}"`);
        }
      }

      if (this.user.settings.exportToCSVSettings.averageSwimPace) {
        const speedAvg = event.getStat(DataSpeedAvg.type);
        const speedValue = speedAvg ? speedAvg.getValue() : null;

        const stat = event.getStat(DataSwimPaceAvg.type) || (typeof speedValue === 'number' && Number.isFinite(speedValue) && speedValue > 0
          ? new DataSwimPaceAvg(convertSpeedToSwimPace(speedValue))
          : null);

        if (!stat || !isSwimming) {
          row.push('""');
        } else {
          row.push(`"${DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, this.user.settings.unitSettings)
            .reduce((array, data) => {
              array.push(`${data.getDisplayValue()} ${data.getDisplayUnit()}`);

              return array
            }, []).join('\n')}"`);
        }
      }

      if (this.user.settings.exportToCSVSettings.averageGradeAdjustedPace) {
        const speedAvg = event.getStat(DataSpeedAvg.type);
        const speedValue = speedAvg ? speedAvg.getValue() : null;

        const stat = event.getStat(DataGradeAdjustedPaceAvg.type) || (typeof speedValue === 'number' && Number.isFinite(speedValue) && speedValue > 0
          ? new DataGradeAdjustedPaceAvg(convertSpeedToPace(speedValue))
          : null);

        if (!stat) {
          row.push('""');
        } else {
          row.push(`"${DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, this.user.settings.unitSettings)
            .reduce((array, data) => {
              array.push(`${data.getDisplayValue()} ${data.getDisplayUnit()}`);

              return array
            }, []).join('\n')}"`);
        }
      } /** need to see if this works **/




      if (this.user.settings.exportToCSVSettings.averageHeartRate) {
        const stat = event.getStat(DataHeartRateAvg.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.averagePower) {
        const stat = event.getStat(DataPowerAvg.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.maximumPower) {
        const stat = event.getStat(DataPowerMax.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      if (this.user.settings.exportToCSVSettings.vO2Max) {
        const stat = event.getStat(DataVO2Max.type);
        row.push(stat ? `"${stat.getDisplayValue()} ${stat.getDisplayUnit()}"` : '""');
      }

      rows.push(row);
    });

    rows.forEach((row) => {
      csvString += row.join(',');
      csvString += `\r\n`;
    });

    this.fileService.downloadFile((new Blob(
      [csvString],
      { type: 'data:text/csv;charset=utf-8' },
    )), `${formatLocalDateKey(this.startDate)}-${formatLocalDateKey(this.endDate)}`, 'csv');

    await this.close(new Event('Done'));

    void this.userService.updateUserProperties(this.user, {
      settings: {
        exportToCSVSettings: this.user.settings.exportToCSVSettings,
      },
    }).catch((error) => {
      this.logger.error('[EventsExportFormComponent] Failed to persist export settings', error);
    });

    this.analyticsService.logEvent('download_csv', {});
  }
}
