import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';

@Component({
  selector: 'app-detail-load-status',
  imports: [MatButtonModule, MatIconModule],
  templateUrl: './detail-load-status.component.html',
  styleUrl: './detail-load-status.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DetailLoadStatusComponent {
  readonly heading = input.required<string>();
  readonly message = input.required<string>();
  readonly icon = input('map');
  readonly failed = input(false);
  readonly compact = input(false);
  readonly retryDisabled = input(false);
  readonly retry = output<void>();
}
