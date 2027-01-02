import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-my-tracks-progress-info',
  templateUrl: './tracks.progress.html',
  styleUrls: ['./tracks.progress.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})
export class MyTracksProgressComponent {
  readonly totalProgress = input.required<number>();
  readonly bufferProgress = input.required<number>();
}
