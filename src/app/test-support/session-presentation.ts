import { signal } from '@angular/core';
import { SessionPresentationService } from '../services/session-presentation.service';

export function publicSessionFixture() {
  const guest = signal(true);
  const ready = signal(false);

  return { provide: SessionPresentationService, useValue: { guest, ready } };
}
