import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { SharedModule } from '../../modules/shared.module';
import { AppPushService } from '../../services/app.push.service';
import { AppNotificationInvitationService } from '../../services/app.notification-invitation.service';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import { AppRemoteConfigService } from '../../services/app.remote-config.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import type { DashboardActionPromptViewModel } from '../../helpers/dashboard-action-prompt.helper';
import { ANDROID_NOTIFICATION_DEVICE, NotificationDeviceControlsComponent } from '../notification-device-controls/notification-device-controls.component';
import { AndroidNotificationService } from '../../services/android-notification.service';

@Component({
  selector: 'app-notification-offer', standalone: true, imports: [SharedModule, NotificationDeviceControlsComponent],
  templateUrl: './notification-offer.component.html', styleUrl: './notification-offer.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationOfferComponent {
  readonly placement = input<'dashboard' | 'tray'>('tray');
  readonly ownerUid = input<string | null>(null);
  readonly navigated = output<void>();
  private readonly android = inject(ANDROID_NOTIFICATION_DEVICE);
  private readonly push = this.android ? inject(AndroidNotificationService) : inject(AppPushService);
  readonly invitation = inject(AppNotificationInvitationService);
  readonly preferences = inject(AppNotificationPreferencesService);
  private readonly config = inject(AppRemoteConfigService);
  private readonly haptics = inject(AppHapticsService);
  private readonly destroy = inject(DestroyRef);
  private readonly workingFor = signal<string | null>(null);
  readonly error = signal('');
  readonly busy = computed(() => !!this.push.operation() || this.invitation.saving() || !!this.workingFor());
  readonly visible = computed(() => {
    const uid = this.invitation.uid();
    if (!uid) return false;
    const state = this.push.state();
    if (state === 'impersonating' || state === 'signed-out') return false;
    if (this.placement() === 'tray') return true;
    if (this.ownerUid() !== uid) return false;
    // Permission and registration state can change before this gesture finishes. Keep
    // its progress/error visible even when the device is no longer eligible for an invitation.
    if (this.workingFor() === uid || this.error()) return true;
    const available = this.android ? this.config.androidActivitySyncEnabled() : this.config.webPushActivitySyncEnabled();
    return available && this.preferences.isEnabled('activity_sync') && this.push.canInvite()
      && (this.android ? this.invitation.dueForAndroid() : this.invitation.due());
  });
  readonly prompt = computed<DashboardActionPromptViewModel>(() => ({
    id: 'enableNotifications', icon: 'notifications', title: 'Know when your activities arrive',
    description: 'Get a notification when new activities sync from your connected services.',
    busy: this.busy(), error: this.error(),
    primaryAction: { id: 'enableNotifications', label: 'Enable on this device', loadingLabel: this.push.operation() === 'enable' ? 'Enabling…' : 'Saving…',
      disabled: !this.push.canEnable() },
    secondaryAction: { id: 'snoozeNotifications', label: 'Not now' },
    menuActions: [{ id: 'dismissNotifications', label: 'Don’t ask again' }],
  }));

  constructor() {
    effect(() => {
      this.invitation.uid();
      untracked(() => {
        this.error.set(''); this.workingFor.set(null);
      });
    });
  }

  private current(uid: string): boolean { return !this.destroy.destroyed && this.invitation.uid() === uid; }
  async enable(): Promise<void> {
    const uid = this.invitation.uid();
    if (!uid || !this.push.canEnable() || this.busy()) return;
    this.error.set(''); this.workingFor.set(uid); this.haptics.selection();
    try {
      // Keep the permission request in this click's synchronous call stack.
      if (await this.push.enable(uid) === false) throw new Error('Notifications were not enabled.');
      if (this.current(uid)) this.haptics.success();
    } catch {
      if (this.current(uid)) { this.error.set('Could not enable notifications. Check permission and try again.'); this.haptics.error(); }
    } finally { if (!this.destroy.destroyed && this.workingFor() === uid) this.workingFor.set(null); }
  }
  async dismiss(permanent: boolean): Promise<void> {
    const uid = this.invitation.uid();
    if (!uid || this.busy()) return;
    this.error.set(''); this.workingFor.set(uid); this.haptics.selection();
    const choice = permanent ? 'dismissed' : 'snoozed';
    const saved = this.android ? await this.invitation.choose(choice, uid, 'android') : await this.invitation.choose(choice, uid);
    if (this.current(uid)) {
      if (saved) this.haptics.success();
      else { this.error.set('Could not save this choice. Please try again.'); this.haptics.error(); }
    }
    if (!this.destroy.destroyed && this.workingFor() === uid) this.workingFor.set(null);
  }
  manage(): void { this.haptics.selection(); this.navigated.emit(); }
}
