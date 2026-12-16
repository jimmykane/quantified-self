import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import type { ParamMap } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { historyRangeOptions, type ConnectionHistoryRangePreset } from '@shared/connection-history';
import { membershipPriceId } from '../helpers/membership-selection.helper';
import { AppWindowService } from './app.window.service';
import { AuthSessionCleanupService } from './auth-session-cleanup.service';

export const ANALYZE_SETUP_ENABLED = new InjectionToken<boolean>('Analyze setup v1', {
  providedIn: 'root', factory: () => true,
});

export const ANALYZE_PROVIDERS = [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI];
const storageKey = 'qs.analyze-setup.v1';
const lifetime = 86_400_000;
const stages = ['offer', 'checkout', 'connections', 'authorizing'] as const;

interface AnalyzeSetup {
  uid: string;
  expires: number;
  stage: typeof stages[number];
  provider?: ServiceNames;
  priceId?: string;
  history?: boolean;
  range?: ConnectionHistoryRangePreset;
}

// Stable across devices. Mix the high bits too so neighboring account IDs don't cluster.
export function analyzeVariant(uid: string): 'provider_first' | 'plan_first' {
  let hash = 2166136261;

  for (const char of storageKey + uid) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);

  return hash < 0 ? 'provider_first' : 'plan_first';
}

export function analyzeHistoryRange(provider: ServiceNames): ConnectionHistoryRangePreset {
  return historyRangeOptions(provider).some(option => option.value === '1_year') ? '1_year' : 'maximum';
}

/** Navigation hints only. Access, OAuth completion and history status always come from the usual services. */
@Injectable({ providedIn: 'root' })
export class AnalyzeSetupService {
  private readonly window = inject(AppWindowService);
  private readonly enabled = inject(ANALYZE_SETUP_ENABLED);
  private readonly state = signal(this.restore());

  constructor() {
    inject(AuthSessionCleanupService).register(async () => this.clear());
  }

  begin(uid: string): boolean {
    if (!uid || !this.enabled) return false;
    this.save({ uid, expires: Date.now() + lifetime, stage: 'offer' });

    return true;
  }

  forOwner(uid: string | undefined) {
    const current = this.state();

    return current && current.uid === uid && Date.now() < current.expires ? current : null;
  }

  // An existing Stripe session may return to a bare URL. Never take over an explicit destination.
  checkoutReturn(uid: string, params: ParamMap) {
    const current = this.forOwner(uid);

    return current?.stage === 'checkout' && (!params.keys.length ||
      (params.keys.length === 1 && params.get('setup') === 'analyze')) ? current : null;
  }

  update(uid: string, changes: Partial<Omit<AnalyzeSetup, 'uid' | 'expires'>>): void {
    const current = this.forOwner(uid);

    if (current) this.save({ ...current, ...changes });
  }

  select(uid: string, provider?: ServiceNames): void {
    this.update(uid, { provider, range: undefined, history: undefined });
  }

  clear(): void {
    this.save(null);
  }

  private restore(): AnalyzeSetup | null {
    if (!this.enabled) return null;

    try {
      const current: AnalyzeSetup | null = JSON.parse(this.window.windowRef.sessionStorage.getItem(storageKey) ?? 'null');

      if (current && current.uid?.trim() && Number.isFinite(current.expires) && current.expires > Date.now()
        && current.expires <= Date.now() + lifetime && stages.includes(current.stage)
        && (current.provider === undefined || ANALYZE_PROVIDERS.includes(current.provider))
        && (current.history === undefined || current.history === true || current.history === false)
        && (current.range === undefined || (current.provider && historyRangeOptions(current.provider)
          .some(option => option.value === current.range)))) {
        const { uid, stage, provider, expires, history, range } = current;

        return { uid, stage, provider, expires, history, range, priceId: membershipPriceId(current.priceId) ?? undefined };
      }
    } catch { /* Storage can be blocked or unavailable during server rendering. */ }

    return null;
  }

  private save(value: AnalyzeSetup | null): void {
    this.state.set(value);

    try {
      const storage = this.window.windowRef.sessionStorage;

      if (value) storage.setItem(storageKey, JSON.stringify(value));
      else storage.removeItem(storageKey);
    } catch { /* Keep in-memory navigation. External returns can still use ordinary Connections. */ }
  }
}
