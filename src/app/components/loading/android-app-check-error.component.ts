import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppWindowService } from '../../services/app.window.service';

@Component({
  selector: 'app-root',
  imports: [MatButtonModule],
  templateUrl: './android-app-check-error.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AndroidAppCheckErrorComponent {
  private readonly window = inject(AppWindowService);
  private readonly haptics = inject(AppHapticsService);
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
