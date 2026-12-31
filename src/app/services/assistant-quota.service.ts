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
const ASSISTANT_QUOTA_MAX_RETRY_DELAY_MS = 60_000;
const ASSISTANT_QUOTA_HOLD_CHECK_MS = 60_000;

/** Refresh an open allowance at renewal and while it awaits a successful payment. */
export function watchAssistantQuotaRenewal(
  quota: Signal<AssistantQuotaStatus | null>,
  refresh: () => Promise<boolean>,
  owner: () => string | null,
): () => void {
  const zone = inject(NgZone);
  const destroyRef = inject(DestroyRef);

  if (typeof window === 'undefined') return () => {};

  let timer: ReturnType<typeof setTimeout> | undefined;
  let observedWindow: string | null = null;
  let nextAttemptAt: number | null = null;
  let retryDelay = ASSISTANT_QUOTA_RETRY_DELAY_MS;
  let running = false;
  let queuedOwner: string | undefined;

  const renewalAt = (status: AssistantQuotaStatus | null): number | null => {
    if (status?.resetMode !== 'date' || !status.periodEnd) return null;
    const end = Date.parse(status.periodEnd);

    return Number.isFinite(end) ? end : null;
  };

  const awaitingReservation = (status: AssistantQuotaStatus | null) => !!status?.isEligible
    && status.remainingCount === 0 && status.activeRequestCount > 0;

  const nextCheckAt = (status: AssistantQuotaStatus | null): number | null => {
    const end = renewalAt(status);

    if (status?.resetMode === 'next_successful_payment' || awaitingReservation(status)) {
      return Math.min(end ?? Infinity, Date.now() + ASSISTANT_QUOTA_HOLD_CHECK_MS);
    }

    return end;
  };

  const syncWindow = () => {
    const status = quota();

    const key = JSON.stringify([owner(), status?.role, status?.limit, status?.periodKind,
      status?.resetMode, status?.periodStart, status?.periodEnd, awaitingReservation(status)]);

    if (key !== observedWindow) {
      observedWindow = key;
      retryDelay = ASSISTANT_QUOTA_RETRY_DELAY_MS;
      nextAttemptAt = nextCheckAt(status);
    }

    return status;
  };

  const schedule = () => {
    clearTimeout(timer);
    syncWindow();

    if (destroyRef.destroyed || running || !owner() || document.hidden || nextAttemptAt === null) return;
    const delay = Math.min(Math.max(0, nextAttemptAt - Date.now()), 2_147_483_647);
    zone.runOutsideAngular(() => {
      timer = setTimeout(() => {
        syncWindow();

        if (!document.hidden && nextAttemptAt !== null && Date.now() >= nextAttemptAt) void refreshNow(false);
        else schedule();
      }, delay);
    });
  };

  const refreshNow = async (queueIfBusy: boolean): Promise<void> => {
    const startedOwner = owner();

    if (destroyRef.destroyed || !startedOwner) return;

    if (running) {
      if (queueIfBusy) queuedOwner = startedOwner;

      return;
    }

    clearTimeout(timer);
    running = true;
    let success = false;

    try {
      success = await zone.run(refresh);
    } catch {
      // A failed read has no authoritative allowance. Retry with backoff.
    } finally {
      running = false;
    }

    if (destroyRef.destroyed) return;
    const pendingOwner = queuedOwner;
    queuedOwner = undefined;

    if (pendingOwner !== undefined && pendingOwner === owner()) {
      void refreshNow(false);

      return;
    }

    const status = syncWindow();

    if (startedOwner === owner()) {
      const end = renewalAt(status);

      if (!success || (end !== null && end <= Date.now())) {
        nextAttemptAt = Date.now() + retryDelay;
        retryDelay = Math.min(retryDelay * 2, ASSISTANT_QUOTA_MAX_RETRY_DELAY_MS);
      } else {
        retryDelay = ASSISTANT_QUOTA_RETRY_DELAY_MS;
        nextAttemptAt = nextCheckAt(status);
      }
    }

    schedule();
  };

  const refreshOnFocus = () => {
    if ((quota() || nextAttemptAt !== null) && !document.hidden) void refreshNow(false);
  };

  zone.runOutsideAngular(() => {
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', schedule);
  });
  destroyRef.onDestroy(() => {
    clearTimeout(timer);
    window.removeEventListener('focus', refreshOnFocus);
    document.removeEventListener('visibilitychange', schedule);
  });
  effect(() => schedule());

  // A chat can report a different allowance while another read is running.
  // Coalesce those events into a subsequent authoritative read for that owner.
  return () => { void refreshNow(true); };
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
