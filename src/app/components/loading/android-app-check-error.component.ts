import { ChangeDetectionStrategy, Component, DestroyRef, inject, InjectionToken, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppWindowService } from '../../services/app.window.service';

export const ANDROID_STARTUP_ERROR_TITLE = new InjectionToken<string>('Android startup error title', {
  providedIn: 'root',
  factory: () => 'Couldn’t verify this device',
});

@Component({
  selector: 'app-android-startup-recovery',
  imports: [MatButtonModule],
  templateUrl: './android-app-check-error.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AndroidAppCheckErrorComponent {
  private readonly window = inject(AppWindowService);
  private readonly haptics = inject(AppHapticsService);
  readonly title = inject(ANDROID_STARTUP_ERROR_TITLE);
  readonly retrying = signal(false);
  private retryTimeout: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.retryTimeout));
  }

  retry(): void {
    if (this.retrying()) return;
    this.retrying.set(true);

    try { this.haptics.selection(); } catch { /* Optional feedback must never block recovery. */ }

    this.retryTimeout = setTimeout(() => this.retrying.set(false), 5_000);

    try {
      // Restart the startup gate even if the previous Firebase request is still pending.
      this.window.windowRef.location.reload();
    } catch {
      clearTimeout(this.retryTimeout);
      this.retrying.set(false);
    }
  }
}
