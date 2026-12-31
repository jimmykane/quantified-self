import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MaterialModule } from '../../modules/material.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import type { MatSlideToggle } from '@angular/material/slide-toggle';
import type { NotificationCategoryId } from '@shared/notification-categories';
import { DatePipe } from '@angular/common';
import { AppNotificationDevicesService, type NotificationDevice } from '../../services/app.notification-devices.service';
import { type DeviceAction, NotificationDeviceControlsComponent } from '../notification-device-controls/notification-device-controls.component';

@Component({
  selector: 'app-push-notification-settings', standalone: true, imports: [MaterialModule, DatePipe, NotificationDeviceControlsComponent],
  providers: [AppNotificationDevicesService],
  templateUrl: './push-notification-settings.component.html', styleUrls: ['./push-notification-settings.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PushNotificationSettingsComponent {
  readonly preferences = inject(AppNotificationPreferencesService);
  readonly devices = inject(AppNotificationDevicesService);
  private readonly haptics = inject(AppHapticsService);
  readonly devicesOpen = signal(false);
  readonly deviceCount = computed(() => this.devices.status() === 'ready'
    ? `${this.devices.devices().length}${this.devices.hasMore() ? '+' : ''}` : null);

  readonly summary = computed(() => {
    const count = this.deviceCount();

    if (count === null || this.preferences.status() !== 'ready') return null;
    const categories = this.preferences.categories();
    const enabled = categories.filter(category => category.enabled).length;

    return `${enabled} of ${categories.length} categories on · ${count} ${count === '1' ? 'device' : 'devices'}`;
  });

  toggleDevices(): void {
    this.devicesOpen.update(open => !open);
    this.haptics.selection();
  }

  deviceActionFinished(action: DeviceAction): void {
    if (action === 'enable' && this.devices.androidLimitReached()) this.devicesOpen.set(true);
    void this.devices.reload();
  }

  async setCategory(category: NotificationCategoryId, enabled: boolean, toggle?: MatSlideToggle): Promise<void> {
    // Material toggles before emitting change; retain the saved value until the write is acknowledged.
    if (toggle) toggle.checked = this.preferences.isEnabled(category);

    if (!this.preferences.canEdit() || this.preferences.isEnabled(category) === enabled) return;
    this.haptics.selection();

    try { if (await this.preferences.setEnabled(category, enabled)) this.haptics.success(); }
    catch { this.haptics.error(); }
  }
  retryCategories(): void {
    if (this.preferences.status() !== 'error') return;
    this.haptics.selection(); this.preferences.reload();
  }
  async disableDevice(device: NotificationDevice): Promise<void> {
    if (!this.devices.canManage()) return;
    this.haptics.selection();

    try { if (await this.devices.disable(device)) this.haptics.success(); }
    catch { this.haptics.error(); }
  }
  async loadDevices(more = false): Promise<void> {
    if (more ? !this.devices.canManage() || !this.devices.hasMore() : !this.devices.canReload()) return;
    this.haptics.selection();
    await (more ? this.devices.loadMore() : this.devices.reload());

    if (this.devices.status() === 'error') this.haptics.error();
  }
}
