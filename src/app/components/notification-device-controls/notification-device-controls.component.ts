import { ChangeDetectionStrategy, Component, DestroyRef, InjectionToken, computed, inject, input, output, signal } from '@angular/core';
import { MAT_SLIDE_TOGGLE_DEFAULT_OPTIONS } from '@angular/material/slide-toggle';
import { Auth } from 'app/firebase/auth';
import { MaterialModule } from '../../modules/material.module';
import { isAndroidBeta } from '../../../environments/android-beta-profile';
import { AndroidNotificationService } from '../../services/android-notification.service';
import { AppPushService } from '../../services/app.push.service';
import { AppHapticsService } from '../../services/app.haptics.service';

export const ANDROID_NOTIFICATION_DEVICE = new InjectionToken<boolean>('Android notification device', {
  providedIn: 'root', factory: () => isAndroidBeta,
});

export type DeviceAction = 'enable' | 'disable' | 'test' | 'refresh';

@Component({
  selector: 'app-notification-device-controls',
  standalone: true,
  imports: [MaterialModule],
  // Keep the switch on the confirmed state until registration or removal succeeds.
  providers: [{ provide: MAT_SLIDE_TOGGLE_DEFAULT_OPTIONS, useValue: { disableToggleValue: true } }],
  templateUrl: './notification-device-controls.component.html',
  styleUrl: './notification-device-controls.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationDeviceControlsComponent {
  readonly deviceListBusy = input(false);
  readonly actionFinished = output<DeviceAction>();
  readonly android = inject(ANDROID_NOTIFICATION_DEVICE);
  readonly push = this.android ? inject(AndroidNotificationService) : inject(AppPushService);
  private readonly auth = inject(Auth);
  private readonly haptics = inject(AppHapticsService);
  private readonly destroy = inject(DestroyRef);
  private readonly pending = signal<{ action: DeviceAction; switchState: boolean | null } | null>(null);
  readonly operation = computed(() => this.pending()?.action || this.push.operation());
  readonly busy = computed(() => !!this.operation() || this.deviceListBusy());
  readonly canRefresh = computed(() => this.push.state() === 'unavailable' && !this.push.canEnable());
  readonly showDisable = computed(() => this.push.registered() || (this.android && this.push.canDisable())
    || this.operation() === 'disable');
  readonly changing = computed(() => this.operation() === 'enable' || this.operation() === 'disable');
  // A retained registration may only have recovery buttons. Keep that mode through removal.
  readonly switchState = computed<boolean | null>(() => {
    const pending = this.pending();

    if (pending && this.changing()) return pending.switchState;

    if (this.push.state() === 'enabled') return true;

    return this.push.state() === 'disabled' && !this.push.registered() ? false : null;
  });
  readonly status = computed(() => {
    switch (this.push.state()) {
      case 'loading': return 'Checking notification support…';
      case 'signed-out': return 'Sign in to manage notifications.';
      case 'impersonating': return 'Notifications cannot be managed while viewing another account.';
      case 'unsupported': return 'This browser does not support device notifications.';
      case 'install-required': return 'On iPhone or iPad, add Quantified Self to your Home Screen, then open it there to enable notifications.';
      case 'unavailable': return this.push.unavailableReason() || 'Notifications are currently unavailable.';
      case 'denied': return this.android
        ? 'Notifications are blocked. Allow them in Android app settings, then return here.'
        : 'Notifications are blocked. Allow them in this site’s permissions in your browser settings, then return here.';
      case 'disabled': return 'Notifications disabled on this device.';
      case 'enabled': return 'Notifications enabled on this device.';
    }
  });

  async act(action: DeviceAction): Promise<void> {
    if (this.busy() || !this.canAct(action)) return;
    const owner = this.auth.currentUser;
    this.pending.set({ action, switchState: this.switchState() });
    this.haptics.selection();

    try {
      // Start the permission request in the original click, before asynchronous work.
      const result = await (action === 'refresh' ? this.push.refreshRegistration()
        : action === 'test' ? this.push.sendTest() : this.push[action]());

      if (this.destroy.destroyed || this.auth.currentUser !== owner || action === 'refresh') return;

      if (result === false) this.haptics.error();
      else this.haptics.success();
    } catch {
      if (!this.destroy.destroyed && this.auth.currentUser === owner) this.haptics.error();
    } finally {
      if (!this.destroy.destroyed) {
        this.pending.set(null);

        if (this.auth.currentUser === owner) this.actionFinished.emit(action);
      }
    }
  }

  private canAct(action: DeviceAction): boolean {
    switch (action) {
      case 'enable': return this.push.canEnable();
      case 'disable': return this.push.canDisable();
      case 'test': return this.push.canTest();
      case 'refresh': return this.canRefresh();
    }
  }
}
