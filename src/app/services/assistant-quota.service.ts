import { effect, Injectable, inject, NgZone, type Signal } from '@angular/core';
import type {
  AssistantQuotaStatus,
  AssistantQuotaStatusResponse,
} from '@shared/assistant.types';
import { AppFunctionsService } from './app.functions.service';
import { LoggerService } from './logger.service';

export function isAssistantQuotaFromPriorWindow(candidate: AssistantQuotaStatus | null, current: AssistantQuotaStatus | null): boolean {
  return candidate?.resetMode === 'date' && current?.resetMode === 'date'
    && !!candidate.periodEnd && !!current.periodStart
    && Date.parse(candidate.periodEnd) <= Date.parse(current.periodStart);
}

/** Refresh an open quota display once its server-reported reset date arrives. */
export function watchAssistantQuotaRenewal(quota: Signal<AssistantQuotaStatus | null>, refresh: () => void): void {
  const zone = inject(NgZone);
  effect(onCleanup => {
    const status = quota();

    if (status?.resetMode !== 'date' || !status.periodEnd || typeof window === 'undefined') return;
    const end = Date.parse(status.periodEnd);

    if (!Number.isFinite(end)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let requested = false;

    const refreshIfDue = () => {
      if (requested || Date.now() < end) return;
      requested = true;
      clearTimeout(timer);
      zone.run(refresh);
    };

    const schedule = () => {
      const delay = end - Date.now();

      if (delay <= 0) {
        refreshIfDue();

        return;
      }

      timer = setTimeout(schedule, Math.min(delay, 2_147_483_647));
    };
    // Keep a potentially month-long timer outside Angular's stability tracking.
    // Focus also covers a suspended tab or a quota reply from an expired window.

    zone.runOutsideAngular(() => {
      if (end > Date.now()) schedule();
      window.addEventListener('focus', refreshIfDue);
    });
    onCleanup(() => {
      clearTimeout(timer);
      window.removeEventListener('focus', refreshIfDue);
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
