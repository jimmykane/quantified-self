import { BehaviorSubject, of, Subject } from 'rxjs';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import type { ConnectionHistoryStatusProjection } from '@shared/connection-history';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppFileService } from '../../../services/app.file.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { HapticTapDirective } from '../../../directives/haptic-tap.directive';
import { AppUserService } from '../../../services/app.user.service';
import { AppWindowService } from '../../../services/app.window.service';
import { LoggerService } from '../../../services/logger.service';
import { RecordedHistoryStartService } from '../../../services/recorded-history-start.service';
import { ConnectionHistoryStatusComponent } from '../connection-history/connection-history.component';
import { ServicesGoogleHealthComponent } from './services.google-health.component';

describe('ServicesGoogleHealthComponent', () => {
  let fixture: ComponentFixture<ServicesGoogleHealthComponent>;
  let component: ServicesGoogleHealthComponent;
  const exchange = vi.fn();
  const navigate = vi.fn();
  const metadata = vi.fn();
  const name = ServiceNames.GoogleHealthAPI;
  const pilotUid = 'xcsAolLDDTWTgtRN9eYF3lW2YKL2';

  const reconnectHistory: ConnectionHistoryStatusProjection = {
    runId: 'demo', rangePreset: '30_days', startMs: 1, endMs: 2, updatedAtMs: 3, active: false, canRetry: true,
    steps: [{ id: 'activities', resources: ['activities'], status: 'failed', count: 1, message: 'Reconnect Google Health.' }],
  };

  beforeEach(async () => {
    exchange.mockReset().mockResolvedValue({ connected: true, outcome: 'connected' });
    navigate.mockReset().mockResolvedValue(true);
    metadata.mockReset().mockReturnValue(of(undefined));
    await TestBed.configureTestingModule({
      declarations: [ServicesGoogleHealthComponent, HapticTapDirective],
      imports: [ConnectionHistoryStatusComponent, NoopAnimationsModule],
      providers: [
        { provide: HttpClient, useValue: {} },
        { provide: AppFileService, useValue: {} },
        { provide: AppEventService, useValue: {} },
        { provide: AppAuthService, useValue: {} },
        { provide: AppUserService, useValue: { user: () => null, requestAndSetCurrentUserGoogleHealthAPIAccessToken: exchange, getUserMetaForService: metadata } },
        { provide: RecordedHistoryStartService, useValue: {} },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) }, queryParamMap: of(convertToParamMap({})) },
        },
        { provide: AppWindowService, useValue: { windowRef: { location: { href: '' } } } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn() } },
        { provide: Router, useValue: { navigate } },
        { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
        { provide: LoggerService, useValue: { error: vi.fn() } },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ServicesGoogleHealthComponent);
    component = fixture.componentInstance;
  });

  it('completes the owner callback once and replaces the code in browser history', async () => {
    TestBed.inject(ActivatedRoute).snapshot.queryParamMap = convertToParamMap({
      serviceName: name, connect: '1', state: 'state-1', code: 'code-1',
    });
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['services'], {
      queryParams: { serviceName: name }, queryParamsHandling: '', replaceUrl: true,
    }));
    expect(exchange).toHaveBeenCalledExactlyOnceWith('state-1', 'code-1');
    expect(component.isConnectedToService()).toBe(true);
    expect(component.importRecentHistory).toBe(false);
  });

  it('stops showing imports when another session disconnects after the OAuth callback', async () => {
    const updates = new BehaviorSubject<object>({});
    metadata.mockReturnValue(updates);
    const route = TestBed.inject(ActivatedRoute);
    route.snapshot.queryParamMap = convertToParamMap({ serviceName: name, connect: '1', state: 's', code: 'c' });
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    const badge = vi.fn();
    component.connectionStateChanged.subscribe(badge);
    fixture.detectChanges();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    route.snapshot.queryParamMap = convertToParamMap({ serviceName: name });
    updates.next({ connectionState: 'connected', connectionStateGeneration: 'linked' });
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(card.automaticImports).toBe(true);

    updates.next({ connectionStateGeneration: 'cleared' });
    fixture.detectChanges();
    expect(badge).toHaveBeenLastCalledWith(false);
    expect(card.connected).toBe(false);
    expect(card.automaticImports).toBe(false);
    expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeNull();
    expect(exchange).toHaveBeenCalledOnce();
  });

  it.each([
    ['connected', true], ['connected', false], ['reconnect_required', true], ['reconnect_required', false],
  ] as const)('offers %s history reconnect only to the pilot (account summary: %s)', (connectionState, showConnectionSummary) => {
    metadata.mockReturnValue(of({ connectionState, connectionStateGeneration: 'current',
      connectionHistoryImport: reconnectHistory }));
    const routes = new BehaviorSubject(convertToParamMap({}));
    Object.assign(TestBed.inject(ActivatedRoute), { queryParamMap: routes });
    const review = vi.fn();
    component.reviewReconnect.subscribe(review);
    fixture.componentRef.setInput('inPanel', true);
    fixture.componentRef.setInput('showConnectionSummary', showConnectionSummary);
    fixture.componentRef.setInput('user', { uid: 'other-owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const historyReconnect = () => root.querySelector<HTMLButtonElement>('.history-actions button[mat-button]');
    expect(root.querySelector('app-connection-history-status')?.textContent).toContain(showConnectionSummary ? 'History import' : 'Finished with issues');
    expect(root.querySelector('.history-actions button[mat-stroked-button]')?.textContent).toContain('Retry failed imports');
    expect(historyReconnect()).toBeNull();
    expect(root.querySelector('.tool-actions button')).toBeNull();

    if (showConnectionSummary) expect(root.textContent).toContain('Disconnect');

    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.detectChanges();
    expect(historyReconnect()?.textContent?.trim()).toBe('Review reconnect options');
    historyReconnect()!.click();
    fixture.detectChanges();

    if (!showConnectionSummary) {
      expect(review).toHaveBeenCalledExactlyOnceWith(name);
      fixture.componentRef.setInput('showConnectionSummary', true);
      routes.next(convertToParamMap({ serviceName: name, reconnect: '1' }));
      fixture.detectChanges();
    } else {
      expect(review).not.toHaveBeenCalled();
    }

    expect(root.textContent).toContain('Disconnect');
    expect(root.textContent).toContain('restore access for your history import');
    expect(root.querySelector('.tool-actions button')?.textContent?.trim()).toBe('Reconnect');
    expect(navigate).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
  });

  it('preserves the history choice for the current reconnect only', () => {
    const reconnect = { connectionState: 'reconnect_required', connectionStateGeneration: 'original' };
    const updates = new BehaviorSubject<object>(reconnect);
    metadata.mockReturnValue(updates);
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    component.reviewHistoryReconnect();
    component.setHistoryChoice(true, '30_days');
    updates.next({ ...reconnect, connectionHistoryImport: { ...reconnectHistory, runId: 'updated' } });
    fixture.detectChanges();
    const option = () => fixture.nativeElement.querySelector('app-connection-history-option');
    expect(option().checked).toBe(true);

    updates.next({ connectionStateGeneration: 'cleared' });
    fixture.detectChanges();
    expect(option().checked).toBe(false);
    expect(component.connectButtonLabel).toBe('Connect');
  });

  it.each(['connected', 'reconnect_required'])('honors a reconnect link for the initial %s connection only', connectionState => {
    const updates = new Subject<{ connectionState: string; connectionStateGeneration: string }>();
    metadata.mockReturnValue(updates);
    const params = convertToParamMap({ serviceName: name, reconnect: '1' });
    Object.assign(TestBed.inject(ActivatedRoute), { queryParamMap: of(params) });
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    updates.next({ connectionState, connectionStateGeneration: 'old' });
    fixture.detectChanges();
    const card = fixture.nativeElement;
    expect(card.textContent).toContain('Reconnect');
    expect(card.querySelector('app-history-import-form')).toBeNull();

    updates.next({ connectionState: 'connected', connectionStateGeneration: 'new' });
    fixture.detectChanges();
    expect(card.querySelector('app-history-import-form')).toBeTruthy();
    expect(card.querySelector('app-connection-history-option')).toBeNull();
    expect(card.textContent).not.toContain('Reconnect');
    expect(exchange).not.toHaveBeenCalled();
  });

  it('distinguishes a stopped disconnect from scheduled retries without offering imports', () => {
    const pending = { connectionState: 'disconnect_pending', disconnectManualReviewRequired: false };
    const updates = new BehaviorSubject(pending);
    metadata.mockReturnValue(updates);
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(card.description).toContain('retrying');

    updates.next({ ...pending, disconnectManualReviewRequired: true });
    fixture.detectChanges();
    expect(card.description).toContain('retries have stopped');
    expect(card.description).toContain('Contact support');
    expect(card.description).not.toContain('retrying');
    expect(card.automaticImports).toBe(false);
    expect(fixture.nativeElement.querySelector('button, app-history-import-form, app-connection-history-option')).toBeNull();
  });

  it.each(['connected', 'disconnected'])('offers bounded imports in the %s state', connectionState => {
    metadata.mockReturnValue(of({ connectionState }));
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    const connected = connectionState === 'connected';
    const rendered = (selector: string) => !!fixture.nativeElement.querySelector(selector);
    expect(component.importHistoryRange).toBe('30_days');
    expect(component.importRecentHistory).toBe(false);
    expect(rendered('app-connection-history-option')).toBe(!connected);
    expect(rendered('app-connection-history-status')).toBe(connected);
    expect(rendered('app-history-import-form')).toBe(connected);
  });

  it('keeps the connected account summary free of history tools and opens a compact import form in the dedicated panel', () => {
    metadata.mockReturnValue(of({ connectionState: 'connected' }));
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.componentRef.setInput('inPanel', true);
    fixture.componentRef.setInput('showAdvancedTools', false);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('app-service-connection-status')?.textContent).toContain('can remove the matching QS copy');
    expect(root.querySelector('app-connection-history-status, app-history-import-form')).toBeNull();
    expect(root.textContent).toContain('Disconnect');

    fixture.componentRef.setInput('showConnectionSummary', false);
    fixture.componentRef.setInput('showAdvancedTools', true);
    fixture.detectChanges();
    expect(root.querySelector('app-service-connection-status')).toBeNull();
    expect(root.querySelector('app-history-import-form')).toBeTruthy();
    expect(fixture.debugElement.query(By.css('app-history-import-form')).nativeElement.inPanel).toBe(true);
    expect(root.textContent).not.toContain('Disconnect');
    expect(root.textContent).not.toContain('No Google Health import history is available');
    expect(exchange).not.toHaveBeenCalled();
  });

  it('shows only the current history details in the dialog and leaves OAuth to the main card', () => {
    const history: ConnectionHistoryStatusProjection = { ...reconnectHistory, canRetry: false,
      steps: [{ id: 'activities', resources: ['activities'], status: 'processed', count: 1 }] };

    metadata.mockReturnValue(of({ connectionState: 'connected', connectionHistoryImport: history }));
    TestBed.inject(ActivatedRoute).snapshot.queryParamMap = convertToParamMap({
      serviceName: name, connect: '1', state: 'test', code: 'test',
    });
    fixture.componentRef.setInput('showConnectionSummary', false);
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();

    const dialog = fixture.nativeElement;
    const status: ConnectionHistoryStatusComponent = fixture.debugElement.query(By.directive(ConnectionHistoryStatusComponent)).componentInstance;
    expect(status.inline()).toBe(true);
    expect(status.status()).toEqual(history);
    expect(dialog.querySelector('app-service-connection-status, app-history-import-form, button')).toBeNull();
    expect(exchange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(['connected', 'disconnect_pending'])('explains unavailable history for a stale %s link', connectionState => {
    metadata.mockReturnValue(of({ connectionState }));
    fixture.componentRef.setInput('showConnectionSummary', false);
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No Google Health import history is available');
    expect(fixture.nativeElement.querySelector('app-history-import-form, button')).toBeNull();
  });

  it('locks manual imports and history selection while disconnecting', () => {
    metadata.mockReturnValue(of({ connectionState: 'connected' }));
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    component.isDisconnecting = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-history-import-form').isLoadingParent).toBe(true);
    component.reconnectRequested = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-connection-history-option').disabled).toBe(true);
  });

  it('offers Pro without suggesting a first connection is paused or starting OAuth', () => {
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', false);
    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(status.description).not.toContain('paused');
    expect(status.textContent).toContain('View Pro plans');
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    status.querySelector('button').click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/subscriptions']);
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
    expect(exchange).not.toHaveBeenCalled();
  });

  it('lets the shared connect action handle Pro feedback once and leaves history off by default', async () => {
    const start = vi.fn().mockResolvedValue({ redirect_uri: 'https://example.test/authorize' });
    Object.assign(TestBed.inject(AppUserService), { getCurrentUserServiceTokenAndRedirectURI: start });
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();
    expect(start).toHaveBeenCalledExactlyOnceWith(name, false, '30_days', expect.any(Function));
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
  });

  it.each(['pageshow', 'visibilitychange'] as const)('allows another connection after an OAuth redirect returns on %s', async eventType => {
    const start = vi.fn().mockResolvedValue({ redirect_uri: 'https://example.test/authorize' });
    Object.assign(TestBed.inject(AppUserService), { getCurrentUserServiceTokenAndRedirectURI: start });
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();

    await component.connectWithService(new Event('click'));
    fixture.detectChanges();
    expect(component.isConnecting).toBe(true);
    expect(fixture.nativeElement.querySelector('.tool-actions button').disabled).toBe(true);
    expect(TestBed.inject(AppWindowService).windowRef.location.href).toBe('https://example.test/authorize');

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(component.isConnecting).toBe(true);

    if (eventType === 'pageshow') {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    } else {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

      try {
        document.dispatchEvent(new Event('visibilitychange'));
        expect(component.isConnecting).toBe(true);
        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        visibility.mockRestore();
      }
    }

    fixture.detectChanges();
    expect(component.isConnecting).toBe(false);
    expect(fixture.nativeElement.querySelector('.tool-actions button').disabled).toBe(false);
    expect(exchange).not.toHaveBeenCalled();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).error).not.toHaveBeenCalled();
    await component.connectWithService(new Event('click'));
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('keeps Connect locked when a backgrounded authorization request redirects before the tab is visible again', async () => {
    let resolveStart!: (value: { redirect_uri: string }) => void;
    const start = vi.fn().mockReturnValue(new Promise(resolve => { resolveStart = resolve; }));
    Object.assign(TestBed.inject(AppUserService), { getCurrentUserServiceTokenAndRedirectURI: start });
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();

    const pending = component.connectWithService(new Event('click'));
    // Leave before the initial request completes, then return before navigation commits.
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    try {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      expect(component.isConnecting).toBe(true);
      resolveStart({ redirect_uri: 'https://example.test/authorize' });
      await pending;
      expect(TestBed.inject(AppWindowService).windowRef.location.href).toBe('https://example.test/authorize');

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();
      expect(component.isConnecting).toBe(true);
      expect(fixture.nativeElement.querySelector('.tool-actions button').disabled).toBe(true);
      await component.connectWithService(new Event('click'));
      expect(start).toHaveBeenCalledOnce();

      // A genuine hidden/visible transition after the redirect unlocks the existing view.
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(component.isConnecting).toBe(false);
    } finally {
      visibility.mockRestore();
    }
  });

  it.each(['disconnected', 'reconnect_required'])('offers %s connection instructions and action only to the pilot user', connectionState => {
    const requiresReconnect = connectionState === 'reconnect_required';
    const history = requiresReconnect ? reconnectHistory : undefined;
    metadata.mockReturnValue(of({ connectionState, connectionHistoryImport: history }));
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const instruction = `New workouts import automatically after you ${requiresReconnect ? 'reconnect' : 'connect'}.`;
    expect(root.querySelector('.tool-actions button')?.textContent?.trim()).toBe(requiresReconnect ? 'Reconnect' : 'Connect');
    expect(root.textContent).toContain(instruction);
    expect(root.textContent).not.toContain('limited to the pilot');

    fixture.componentRef.setInput('user', { uid: 'other-owner', settings: {} });
    fixture.detectChanges();
    expect(root.querySelector('.tool-actions button')).toBeNull();
    expect(root.querySelector('app-connection-history-option')).toBeNull();
    expect(root.textContent).not.toContain(instruction);
    expect(root.textContent).toContain('Google Health linking and reconnection are currently limited to the pilot.');

    if (requiresReconnect) {
      expect(root.textContent).toContain('Disconnect');
      expect(root.querySelector('app-connection-history-status')?.textContent).toContain('History import');
      expect(root.querySelector('.history-actions button[mat-stroked-button]')?.textContent).toContain('Retry failed imports');
      expect(root.querySelector('.history-actions button[mat-button]')).toBeNull();
    }

    expect(exchange).not.toHaveBeenCalled();
  });

  it.each(['connected', 'reconnect_required'])('keeps Google Health %s history accessible on Android with authorization on web', async connectionState => {
    Object.assign(component, { webAuthorizationAvailable: false });
    metadata.mockReturnValue(of({ connectionState, connectionHistoryImport: reconnectHistory }));
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('app-connection-history-status')?.textContent).toContain('History import');
    expect(root.querySelector('.history-actions button[mat-stroked-button]')?.textContent).toContain('Retry failed imports');
    expect(root.querySelector('.history-actions button[mat-button]')).toBeNull();
    expect(root.querySelector('.tool-actions button')).toBeNull();
    expect(root.textContent).toContain('Disconnect');
    expect(!!root.querySelector('app-history-import-form')).toBe(connectionState === 'connected');

    if (connectionState === 'reconnect_required') expect(root.textContent).toContain('Manage Google Health authorization in the QS web app.');

    await expect(component.requestAndSetToken(convertToParamMap({ code: 'code', state: 'state' }))).rejects.toThrow('require a web browser');
    expect(exchange).not.toHaveBeenCalled();
  });

  describe.each([
    { label: 'non-pilot web', uid: 'other-owner', web: true, message: 'limited to the pilot', canReconnect: false },
    { label: 'Android pilot', uid: pilotUid, web: false, message: 'Manage Google Health authorization in the QS web app.', canReconnect: false },
    { label: 'web pilot', uid: pilotUid, web: true, message: 'Open Connections to review and reconnect', canReconnect: true },
  ])('active history requiring authorization ($label)', ({ uid, web, message, canReconnect }) => {
    it.each([true, false])('renders the available reconnect guidance (account summary: %s)', showConnectionSummary => {
      const history: ConnectionHistoryStatusProjection = { ...reconnectHistory, active: true, canRetry: false,
        steps: [{ id: 'activities', resources: ['activities'], status: 'retrying', count: 1 }] };

      Object.assign(component, { webAuthorizationAvailable: web });
      metadata.mockReturnValue(of({ connectionState: 'reconnect_required', connectionHistoryImport: history }));
      fixture.componentRef.setInput('user', { uid, settings: {} });
      fixture.componentRef.setInput('hasProAccess', true);
      fixture.componentRef.setInput('showConnectionSummary', showConnectionSummary);
      fixture.detectChanges();
      const root: HTMLElement = fixture.nativeElement;
      expect(root.querySelector('.status-explanation')?.textContent).toContain(message);
      expect(!!root.querySelector('.history-actions button[mat-button]')).toBe(canReconnect);
      expect(!!root.querySelector('.tool-actions button')).toBe(canReconnect && showConnectionSummary);

      if (!canReconnect) expect(root.querySelector('.status-explanation')?.textContent).not.toContain('Open Connections');

      if (showConnectionSummary) expect(root.textContent).toContain('Disconnect');
    });
  });

  it('keeps history and disconnect actions available for an existing non-pilot connection', () => {
    metadata.mockReturnValue(of({ connectionState: 'connected' }));
    fixture.componentRef.setInput('user', { uid: 'other-owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.tool-actions button')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('button').textContent.trim()).toBe('link_off Disconnect');
    component.reconnectRequested = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.tool-actions button')).toBeNull();
  });

  it('rejects a declined consent without sending a code', async () => {
    await expect(component.requestAndSetToken(convertToParamMap({ error: 'access_denied', state: 's' }))).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
  });

  it('keeps the deletion notice for an existing non-pilot connection', () => {
    metadata.mockReturnValue(of({ connectionState: 'connected' }));
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(status.automaticImports).toBe(true);
    expect(status.textContent).toContain('can remove the matching QS copy and your edits');
    expect(status.querySelector('button').textContent.trim()).toBe('link_off Disconnect');
    expect(status.querySelector('app-connection-history-option')).toBeNull();
  });

  it.each(['disconnected', 'connected', 'reconnect_required'])('explains automatic imports and edits at risk when %s', connectionState => {
    metadata.mockReturnValue(of({ connectionState }));
    fixture.componentRef.setInput('user', { uid: pilotUid, settings: {} });
    fixture.componentRef.setInput('hasProAccess', true);
    fixture.detectChanges();

    const status = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(status.getAttribute('providerIcon')).toBe('google-health');
    expect(status.description).toContain('valid timed workout summaries');
    expect(status.automaticImports).toBe(connectionState === 'connected');

    if (connectionState !== 'connected') expect(status.textContent).toContain('automatically');

    expect(status.textContent).toContain('can remove the matching QS copy and your edits if Google Health is its only source');
    expect(status.textContent).toContain('Recordings from other providers stay in QS');
    expect(status.textContent).toContain('Check QS afterward and delete any remaining Google Health copy there if needed');
    expect(status.textContent).not.toContain('Automatic imports are off');
  });

  it.each(['disconnect_pending', 'connected'])('does not advertise active imports when access is paused for %s', connectionState => {
    metadata.mockReturnValue(of({ connectionState }));
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.componentRef.setInput('hasProAccess', connectionState === 'disconnect_pending');
    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('app-service-connection-status');
    expect(status.automaticImports).toBe(false);
    expect(status.description).toContain('paused');
    expect(status.textContent).not.toContain('your edits');
  });

  it.each([
    ['disconnected', false],
    ['connected', true],
  ] as const)('shows a cancellation message and preserves the %s connection', async (connectionState, connected) => {
    metadata.mockReturnValue(of({ connectionState }));
    TestBed.inject(ActivatedRoute).snapshot.queryParamMap = convertToParamMap({
      serviceName: name, connect: '1', state: 'synthetic-state', error: 'access_denied',
    });
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(['services'], {
      queryParams: { serviceName: name }, queryParamsHandling: '', replaceUrl: true,
    }));
    expect(TestBed.inject(MatSnackBar).open).toHaveBeenCalledExactlyOnceWith(
      'Authorization for Google Health was cancelled. You can try again.', undefined, { duration: 10000 },
    );
    expect(exchange).not.toHaveBeenCalled();
    expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
    expect(TestBed.inject(AppAnalyticsService).logEvent).not.toHaveBeenCalled();
    expect(TestBed.inject(AppHapticsService).error).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
    expect(component.isConnectedToService()).toBe(connected);
    expect(component.isConnecting).toBe(false);
  });

  it('preserves error handling for another OAuth callback failure', async () => {
    TestBed.inject(ActivatedRoute).snapshot.queryParamMap = convertToParamMap({
      serviceName: name, state: 'synthetic-state', error: 'server_error',
    });
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(['services'], {
      queryParams: { serviceName: name }, queryParamsHandling: '', replaceUrl: true,
    }));
    expect(TestBed.inject(MatSnackBar).open).toHaveBeenCalledExactlyOnceWith(
      'Could not connect due to Google Health authorization was not completed.', undefined, { duration: 10000 },
    );
    expect(exchange).not.toHaveBeenCalled();
    expect(TestBed.inject(LoggerService).error).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).error).toHaveBeenCalledOnce();
    expect(component.isConnectedToService()).toBe(false);
    expect(component.isConnecting).toBe(false);
  });

  it.each([
    ['connected', true, 'link_off Disconnect'],
    ['reconnect_required', false, 'link_off Disconnect'],
    ['disconnect_pending', false, ''],
    ['disconnected', false, ''],
  ] as const)('exposes only safe actions during rollback for %s', (connectionState, connected, actions) => {
    metadata.mockReturnValue(of({ connectionState }));
    fixture.componentRef.setInput('user', { uid: 'owner', settings: {} });
    fixture.detectChanges();
    expect(component.isConnectedToService()).toBe(connected);
    expect(fixture.nativeElement.textContent.trim()).toBe(actions);
    expect(fixture.nativeElement.querySelector('app-service-history')).toBeNull();
  });
});
