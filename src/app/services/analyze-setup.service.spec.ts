import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSessionCleanupService } from './auth-session-cleanup.service';
import { AppWindowService } from './app.window.service';
import { ANALYZE_SETUP_ENABLED, AnalyzeSetupService, analyzeHistoryRange, analyzeVariant } from './analyze-setup.service';

describe('Analyze setup navigation', () => {
  afterEach(() => {
    TestBed.inject(AnalyzeSetupService).clear();
    vi.useRealTimers();
  });

  it('uses a stable, balanced account assignment and provider-specific history limits', () => {
    const ids = Array.from({ length: 10000 }, (_, i) => 'synthetic-' + i);
    const first = ids.filter(uid => analyzeVariant(uid) === 'provider_first');
    expect(first.length).toBeGreaterThan(4800);
    expect(first.length).toBeLessThan(5200);
    expect(first.every(uid => analyzeVariant(uid) === 'provider_first')).toBe(true);

    for (const service of [ServiceNames.SuuntoApp, ServiceNames.GarminAPI, ServiceNames.WahooAPI]) {
      expect(analyzeHistoryRange(service)).toBe('1_year');
    }

    expect(analyzeHistoryRange(ServiceNames.COROSAPI)).toBe('maximum');
  });

  it('resumes only a pending checkout for its owner and yields to explicit return targets', () => {
    const setup = TestBed.inject(AnalyzeSetupService);
    const bare = convertToParamMap({});
    setup.begin('account');
    expect(setup.checkoutReturn('account', bare)).toBeNull();
    setup.select('account', ServiceNames.SuuntoApp);
    setup.update('account', { stage: 'checkout', priceId: 'price_Year' });
    expect(setup.checkoutReturn('account', bare)?.priceId).toBe('price_Year');
    expect(setup.checkoutReturn('other', bare)).toBeNull();
    expect(setup.checkoutReturn('account', bare)?.provider).toBe(ServiceNames.SuuntoApp);

    for (const params of [{ setup: 'sync' }, { onboarding: '/onboarding' }, { priceId: 'price_test' },
      { setup: 'analyze', returnUrl: '/tools/compare' }]) {
      expect(setup.checkoutReturn('account', convertToParamMap(params))).toBeNull();
    }

    setup.update('account', { stage: 'connections' });
    expect(setup.checkoutReturn('account', bare)).toBeNull();
  });

  it('keeps preferences over a refresh and clears them on account switch', async () => {
    const setup = TestBed.inject(AnalyzeSetupService);
    setup.begin('account');
    setup.update('account', { stage: 'authorizing', priceId: 'price_Year', history: false, range: '90_days', provider: ServiceNames.GarminAPI });
    TestBed.resetTestingModule();
    const restored = TestBed.inject(AnalyzeSetupService);
    expect(restored.forOwner('account')).toMatchObject({ stage: 'authorizing', priceId: 'price_Year', history: false, range: '90_days' });
    await TestBed.inject(AuthSessionCleanupService).run('account_switch');
    expect(restored.forOwner('account')).toBeNull();
    expect(sessionStorage.getItem('qs.analyze-setup.v1')).toBeNull();
  });

  it('expires and ignores corrupt, invalid or disabled setup data', () => {
    vi.useFakeTimers();
    sessionStorage.setItem('qs.analyze-setup.v1', '{');
    const setup = TestBed.inject(AnalyzeSetupService);
    expect(setup.forOwner('account')).toBeNull();
    setup.begin('account');
    vi.advanceTimersByTime(86400000);
    expect(setup.forOwner('account')).toBeNull();
    setup.begin('account');
    TestBed.resetTestingModule();
    TestBed.overrideProvider(ANALYZE_SETUP_ENABLED, { useValue: false });
    expect(TestBed.inject(AnalyzeSetupService).forOwner('account')).toBeNull();
    expect(TestBed.inject(AnalyzeSetupService).begin('account')).toBe(false);
  });

  it('supports in-app navigation even with browser storage blocked', () => {
    TestBed.overrideProvider(AppWindowService, { useValue: { get windowRef() { throw new Error('blocked'); } } });
    const setup = TestBed.inject(AnalyzeSetupService);
    setup.begin('account');
    expect(setup.forOwner('account')?.stage).toBe('offer');
  });
});
