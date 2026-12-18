import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { deleteDoc, doc, Firestore, getDocFromServer, setDoc, updateDoc } from 'app/firebase/firestore';
import { firstValueFrom, from, timeout } from 'rxjs';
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
const lifetime = 7 * 86_400_000;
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

// Keep the recovery record separate from profile settings and any provider credentials.
export interface AnalyzeSetupStore {
  read(uid: string): Promise<Partial<AnalyzeSetup> | undefined>;
  remove(uid: string): Promise<void>;
  write(uid: string, fields: Omit<AnalyzeSetup, 'uid'>, create: boolean): Promise<void>;
}

export const ANALYZE_SETUP_STORE = new InjectionToken<AnalyzeSetupStore>('Analyze setup storage', {
  providedIn: 'root',
  factory: () => {
    const db = inject(Firestore, { optional: true });

    if (!db) return null;
    const ref = (uid: string) => doc(db, 'users', uid, 'config', 'analyzeSetup');

    return {
      read: async (uid: string) => (await getDocFromServer(ref(uid))).data(),
      remove: (uid: string) => deleteDoc(ref(uid)),
      write: (uid, fields, create) => {
        // Updates from another tab cannot recreate a dismissed setup.
        return create ? setDoc(ref(uid), fields) : updateDoc(ref(uid), { ...fields });
      },
    };
  },
});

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
  private readonly store = inject(ANALYZE_SETUP_STORE);
  private readonly state = signal(this.restore());
  private revision = 0;

  constructor() {
    inject(AuthSessionCleanupService).register(async () => this.clear());
  }

  begin(uid: string): boolean {
    if (!uid || !this.enabled) return false;
    const setup: AnalyzeSetup = { uid, expires: Date.now() + lifetime, stage: 'offer' };
    this.save(setup);
    void this.persist(setup, true);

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

  update(uid: string, changes: Partial<Omit<AnalyzeSetup, 'uid' | 'expires'>>): Promise<void> {
    const current = this.forOwner(uid);

    if (!current) return Promise.resolve();
    const next = { ...current, ...changes };
    this.save(next);

    return this.persist(next);
  }

  select(uid: string, provider?: ServiceNames): void {
    void this.update(uid, { provider, range: undefined, history: undefined });
  }

  clear(): void {
    this.save(null);
  }

  // Bound recovery so a slow or unavailable network never blocks Stripe or OAuth.
  async recover(uid: string): Promise<void> {
    if (!this.enabled || !uid || !this.store) return;
    const revision = ++this.revision;

    try {
      const data = await firstValueFrom(from(this.store.read(uid)).pipe(timeout(2500)));

      if (revision !== this.revision) return;

      const setup = data && this.parse({ ...data, uid });

      if (setup || this.state()?.uid === uid) this.save(setup ?? null);
    } catch {
      // Keep the per-tab fallback on offline or pre-rollout clients.
    }
  }

  async dismiss(uid: string): Promise<void> {
    if (!this.forOwner(uid)) return;
    this.clear();

    if (!this.store) return;

    try {
      await firstValueFrom(from(this.store.remove(uid)).pipe(timeout(2500)));
    } catch {
      // The local dismissal still applies when persistence is unavailable.
    }
  }

  private async persist(setup: AnalyzeSetup, create = false): Promise<void> {
    if (!this.store) return;

    const { uid, expires, stage, provider, priceId, range, history } = setup;

    const fields = { expires, stage, provider: provider ?? null, priceId: priceId ?? null,
      history: history ?? null, range: range ?? null };

    try {
      await firstValueFrom(from(this.store.write(uid, fields, create)).pipe(timeout(2500)));
    } catch {
      // Navigation can continue with the local hint alone.
    }
  }

  private parse(value: Partial<AnalyzeSetup> | null): AnalyzeSetup | null {
    if (!value) return null;
    const { uid, expires, stage, history, range, provider, priceId } = value;

    if (!uid?.trim() || !Number.isSafeInteger(expires)
      || expires <= Date.now() || expires > Date.now() + lifetime + 300_000 || !stages.includes(stage)
      || (provider != null && !ANALYZE_PROVIDERS.includes(provider)) || (stage === 'authorizing' && !provider)
      || (history != null && (!provider || (history !== true && history !== false)))
      || (range != null && (!provider || !historyRangeOptions(provider).some(option => option.value === range)))) return null;

    return { uid, expires, stage, provider: provider ?? undefined, history: history ?? undefined,
      range: range ?? undefined, priceId: membershipPriceId(priceId) ?? undefined };
  }

  private restore(): AnalyzeSetup | null {
    if (!this.enabled) return null;

    try {
      return this.parse(JSON.parse(this.window.windowRef.sessionStorage.getItem(storageKey) ?? 'null'));
    } catch {
      return null;
    }
  }

  private save(value: AnalyzeSetup | null): void {
    this.revision++;
    this.state.set(value);

    try {
      const storage = this.window.windowRef.sessionStorage;

      if (value) storage.setItem(storageKey, JSON.stringify(value));
      else storage.removeItem(storageKey);
    } catch { /* Keep in-memory navigation. External returns can still use ordinary Connections. */ }
  }
}
