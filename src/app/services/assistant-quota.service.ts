import { effect, Injectable, inject, NgZone, type Signal } from '@angular/core';
import type {
  AssistantQuotaStatus,
  AssistantQuotaStatusResponse,
} from '@shared/assistant.types';
import { AppFunctionsService } from './app.functions.service';
import { LoggerService } from './logger.service';

export function hasSameAssistantQuotaWindow(candidate: AssistantQuotaStatus, current: AssistantQuotaStatus | null): boolean {
  return current !== null && candidate.role === current.role && candidate.limit === current.limit
    && candidate.periodKind === current.periodKind && candidate.resetMode === current.resetMode
    && candidate.periodStart === current.periodStart && candidate.periodEnd === current.periodEnd;
}

/** Refresh an open quota display once its server-reported reset date arrives. */
export function watchAssistantQuotaRenewal(
  quota: Signal<AssistantQuotaStatus | null>,
  refresh: () => void,
  owner: () => string | null = () => null,
): void {
  const zone = inject(NgZone);
  let requestedWindow: string | undefined;
  effect(onCleanup => {
    const status = quota();

    if (status?.resetMode !== 'date' || !status.periodEnd || typeof window === 'undefined') return;
    const end = Date.parse(status.periodEnd);

    if (!Number.isFinite(end)) return;

    const windowKey = JSON.stringify([owner(), status.role, status.periodKind, status.periodStart, status.periodEnd]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let requested = false;

    const refreshIfDue = (onFocus = false) => {
      if (requested || Date.now() < end || (!onFocus && requestedWindow === windowKey)) return;
      requested = true;
      requestedWindow = windowKey;
      clearTimeout(timer);
      zone.run(refresh);
    };

    const refreshOnFocus = () => refreshIfDue(true);

    const schedule = () => {
      const delay = end - Date.now();

      if (delay <= 0) {
        refreshIfDue();

        return;
      }

      timer = setTimeout(schedule, Math.min(delay, 2_147_483_647));
    };
    // Also cover a response arriving after its reset date. Defer the refresh
    // outside the effect and remember the window to avoid a repeated stale-reply loop.

    zone.runOutsideAngular(() => {
      if (end > Date.now()) schedule();
      else if (requestedWindow !== windowKey) timer = setTimeout(schedule, 0);
      window.addEventListener('focus', refreshOnFocus);
    });
    onCleanup(() => {
      clearTimeout(timer);
      window.removeEventListener('focus', refreshOnFocus);
    });
  });
}

@Injectable({
  providedIn: 'root',
})
export class AssistantQuotaService {
  private readonly functionsService = inject(AppFunctionsService);
  private readonly logger = inject(LoggerService);

  async loadQuotaStatus(): Promise<AssistantQuotaStatus | null> {
    try {
      const response = await this.functionsService.call<void, AssistantQuotaStatusResponse>('getAssistantQuotaStatus');
      return response.data;
    } catch (error) {
      this.logger.warn('[AssistantQuotaService] Failed to load Assistant quota status.', error);
      return null;
    }
  }
}
