import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { demoActions, demoDurations, demoHistoryDays, demoProfiles, defaultDemoConfig,
  type DemoAccount, type DemoConfig, type DemoSelection, type DemoPreview } from '@shared/admin-demo';
import { AdminService } from '../../../services/admin.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { CompactSelectComponent } from '../../shared/compact-select/compact-select.component';

interface Target {
  uid: string;
  email: string;
  action: DemoSelection['action'];
  demo?: DemoAccount;
}

export function openDemoDialog(dialog: MatDialog, data: Target) {
  return dialog.open<DemoDialogComponent, Target, boolean>(DemoDialogComponent, {
    data, width: '720px', maxWidth: '96vw', maxHeight: '92vh',
  }).afterClosed();
}

@Component({
  selector: 'app-demo-dialog',
  standalone: true,
  imports: [DatePipe, MatButtonModule, MatCheckboxModule, MatDialogModule, MatIconModule, MatProgressBarModule, CompactSelectComponent],
  templateUrl: './demo-dialog.component.html',
  styleUrl: './demo-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DemoDialogComponent {
  private readonly admin = inject(AdminService);
  private readonly dialog = inject(MatDialogRef<DemoDialogComponent, boolean>);
  readonly haptics = inject(AppHapticsService);
  readonly target = inject<Target>(MAT_DIALOG_DATA);
  readonly label = demoActions[this.target.action];
  readonly setup = ['populate', 'reset'].includes(this.target.action);
  readonly retryAction = this.target.action === 'retry' ? this.target.demo?.action : undefined;
  readonly destructive = ['remove', 'reset', 'expire'].includes(this.retryAction ?? this.target.action);
  readonly profiles = Object.entries(demoProfiles).map(([value, label]) => ({ value, label }));
  readonly histories = demoHistoryDays.map(days => ({ value: String(days), label: days + ' days' }));
  readonly durations = demoDurations.map(days => ({ value: String(days), label: days + ' days' }));
  readonly sources = [
    { key: 'activities', name: 'Activities', detail: 'GPS tracks, laps and sensor data', icon: 'directions_run' },
    { key: 'recovery', name: 'Sleep and Health', detail: 'Sleep stages, HRV and daily readings', icon: 'bedtime' },
    { key: 'plans', name: 'Training plan', detail: 'Two weeks of structured workouts', icon: 'calendar_month' },
    { key: 'routes', name: 'Saved routes', detail: 'Four public park loops', icon: 'route' },
  ] as const;

  readonly config = signal(this.target.demo?.config ?? defaultDemoConfig);
  readonly duration = signal<DemoSelection['duration']>(30);
  readonly preview = signal<DemoPreview | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly acknowledged = signal(false);
  readonly valid = computed(() => this.sources.some(source => this.config()[source.key]));
  readonly requiresConsent = this.target.action === 'populate' || this.destructive;
  readonly profilesByKey = demoProfiles;

  toggleSource(key: 'activities' | 'recovery' | 'plans' | 'routes', value: boolean): void {
    this.setConfig({ [key]: value });
  }

  setConfig(change: Partial<DemoConfig>): void {
    const next = { ...this.config(), ...change };

    if (this.busy() || Object.entries(change).every(([key, value]) => Object.entries(this.config())
      .some(([field, current]) => field === key && current === value))) return;
    this.haptics.selection();
    this.config.set(next);
    this.edit();
  }

  choose(field: 'profile' | 'history' | 'duration', value: string): void {
    if (this.busy()) return;

    if (field === 'profile') {
      const profile = Object.keys(demoProfiles).find((key): key is DemoConfig['profile'] => key === value);

      if (profile) this.setConfig({ profile });
    } else if (field === 'history') {
      const history = demoHistoryDays.find(days => String(days) === value);

      if (history) this.setConfig({ history });
    } else {
      const duration = demoDurations.find(days => String(days) === value);

      if (!duration || this.duration() === duration) return;
      this.haptics.selection();
      this.duration.set(duration);
      this.edit();
    }
  }

  edit(): void {
    this.preview.set(null);
    this.acknowledged.set(false);
    this.error.set('');
  }

  async submit(): Promise<void> {
    const preview = this.preview();

    if (this.busy() || !this.valid() || preview && this.requiresConsent && !this.acknowledged()) return;

    const selection: DemoSelection = {
      uid: this.target.uid, action: this.target.action, config: this.config(), duration: this.duration(),
    };

    if (this.retryAction) selection.retryAction = this.retryAction;
    this.busy.set(true);
    this.dialog.disableClose = true;
    this.error.set('');

    try {
      const result = await this.admin.demoAccounts(preview
        ? { mode: 'confirm', selection, token: preview.token } : { mode: 'preview', selection });

      if (!('demo' in result) || result.email !== this.target.email) throw new Error('Account changed. Reopen this user.');

      if (preview) {
        this.haptics.success();
        this.dialog.close(true);
      } else {
        this.preview.set(result);
        this.haptics.selection();
      }
    } catch (error) {
      this.edit();
      this.error.set(error instanceof Error ? error.message : 'Check the account status and try again.');
      this.haptics.error();
    } finally {
      this.busy.set(false);
      this.dialog.disableClose = false;
    }
  }
}
