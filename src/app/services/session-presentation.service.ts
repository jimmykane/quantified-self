import { Injectable, NgZone, afterNextRender, computed, effect, inject, signal } from '@angular/core';
import { AppUserService, isActionableProfileReadState } from './app.user.service';

export const APP_STARTUP_TIMEOUT_MS = 15_000;

type SessionPhase = 'checking' | 'signed-out' | 'loading-profile' | 'ready' | 'recovery';

/** Presentation only. Firebase and the route guards still own access decisions. */
@Injectable({ providedIn: 'root' })
export class SessionPresentationService {
  private readonly users = inject(AppUserService);
  private readonly rendered = signal(false);
  private readonly timedOut = signal(false);

  private readonly phase = computed<SessionPhase>(() => {
    // The static document and the first browser render have no account-specific controls.
    if (!this.rendered()) return 'checking';

    const profile = this.users.profileReadState();

    if (profile.status === 'initializing') return 'checking';

    if (profile.status === 'signed-out') return 'signed-out';

    if (isActionableProfileReadState(profile)) return 'recovery';

    return profile.status === 'ready' && this.users.user()?.uid === profile.uid ? 'ready' : 'loading-profile';
  });

  readonly pending = computed(() => this.phase() === 'checking' || this.phase() === 'loading-profile');
  readonly state = computed<SessionPhase>(() => this.pending() && this.timedOut() ? 'recovery' : this.phase());
  readonly guest = computed(() => this.state() === 'signed-out');
  readonly ready = computed(() => this.state() === 'ready');
  readonly recovery = computed(() => this.state() === 'recovery');
  readonly headerAuth = computed(() => this.ready() ? true : this.guest() ? false : null);

  constructor() {
    const zone = inject(NgZone);
    afterNextRender(() => this.rendered.set(true));
    effect(onCleanup => {
      if (!this.rendered() || !this.pending()) return;

      // A recovery deadline must not keep Angular unstable or delay hydration cleanup.
      const timer = zone.runOutsideAngular(() => setTimeout(() => this.timedOut.set(true), APP_STARTUP_TIMEOUT_MS));
      onCleanup(() => {
        clearTimeout(timer);
        this.timedOut.set(false);
      });
    });
  }
}
