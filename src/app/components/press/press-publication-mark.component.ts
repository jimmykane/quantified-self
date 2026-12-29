import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { PressPublication } from './press-publications.content';

@Component({
  selector: 'app-press-publication-mark',
  standalone: true,
  templateUrl: './press-publication-mark.component.html',
  styleUrls: ['./press-publication-mark.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PressPublicationMarkComponent {
  readonly reference = input.required<PressPublication>();
}
