import { DestroyRef, effect, Injectable, inject, NgZone, type Signal } from '@angular/core';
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

const ASSISTANT_QUOTA_RETRY_DELAY_MS = 5_000;

/** Refresh an open quota display once its server-reported reset date arrives. */
export function watchAssistantQuotaRenewal(
  quota: Signal<AssistantQuotaStatus | null>,
  refresh: () => Promise<void>,
  owner: () => string | null = () => null,
): void {
  const zone = inject(NgZone);
  const destroyRef = inject(DestroyRef);
  let requestedWindow: string | undefined;
  let pendingWindow: string | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryWindow: string | undefined;

  const quotaWindowKey = (status: AssistantQuotaStatus | null) => status?.resetMode === 'date' && status.periodEnd
    ? JSON.stringify([owner(), status.role, status.limit, status.periodKind, status.periodStart, status.periodEnd]) : undefined;

  const refreshExpiredWindow = async (windowKey: string, retryOnce: boolean): Promise<void> => {
    if (destroyRef.destroyed || quotaWindowKey(quota()) !== windowKey || pendingWindow === windowKey) return;
    pendingWindow = windowKey;

    try {
      await zone.run(refresh);
    } catch {
      return;
    } finally {
      if (pendingWindow === windowKey) pendingWindow = undefined;
    }

    if (!retryOnce || destroyRef.destroyed || quotaWindowKey(quota()) !== windowKey) return;
    // Retry once after a stale reply, even if the quota signal did not change.
    // The delay and per-window request guard bound automatic calls.
    clearTimeout(retryTimer);
    retryWindow = windowKey;
    zone.runOutsideAngular(() => {
      retryTimer = setTimeout(() => {
        retryWindow = undefined;
        void refreshExpiredWindow(windowKey, false);
      }, ASSISTANT_QUOTA_RETRY_DELAY_MS);
    });
  };

  destroyRef.onDestroy(() => clearTimeout(retryTimer));
  effect(onCleanup => {
    const status = quota();
    const windowKey = quotaWindowKey(status);

    if (!windowKey || !status?.periodEnd || typeof window === 'undefined') return;
    const end = Date.parse(status.periodEnd);

    if (!Number.isFinite(end)) return;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const refreshIfDue = (onFocus = false) => {
      if (Date.now() < end || pendingWindow === windowKey || (!onFocus && requestedWindow === windowKey)) return;

      if (retryWindow === windowKey) {
        clearTimeout(retryTimer);
        retryWindow = undefined;
      }

      requestedWindow = windowKey;
      clearTimeout(timer);
      void refreshExpiredWindow(windowKey, true);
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
    // Keep renewal timers outside Angular's stability tracking.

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
