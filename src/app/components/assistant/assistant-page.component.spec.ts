import { PlanGenerationService } from '../../services/plan-generation.service';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { CdkTextareaAutosize } from '@angular/cdk/text-field';
import { By } from '@angular/platform-browser';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { RouterTestingModule } from '@angular/router/testing';
import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { AppThemes } from '@sports-alliance/sports-lib';
import type { AssistantChatResponse, AssistantContentProposalPreview, AssistantQuotaStatus, AssistantTrainingProposalPreview } from '@shared/assistant.types';
import { ASSISTANT_CREATE_PLAN_PROMPT, ASSISTANT_PROMPT_EXAMPLES } from '@shared/assistant.prompts';
import { formatAssistantCalendarDate, formatAssistantCalendarRange } from '../../helpers/assistant-message-format.helper';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import {
  AssistantError,
  AssistantService,
} from '../../services/assistant.service';
import { AssistantExploreBottomSheetComponent } from './assistant-explore-bottom-sheet.component';
import { AssistantPageComponent } from './assistant-page.component';
import { AssistantVisualDetailComponent } from './assistant-visual-detail.component';

const quotaFixtureMonth = new Date();

const chatResponse: AssistantChatResponse = {
  conversation: {
    version: 1,
    conversationId: 'conversation-1',
    messages: [
      {
        id: 'user-1',
        role: 'user',
        text: 'How am I today?',
        createdAt: '2026-08-03T12:00:00.000Z',
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        text: 'Your readiness is 72 today.',
        createdAt: '2026-08-03T12:00:00.000Z',
        evidence: [{
          toolName: 'get_daily_report',
          title: 'Get daily report',
          summary: 'Grounded in Get daily report.',
          facts: [{ label: 'Readiness score', value: '72' }],
          links: [],
        }],
      },
    ],
    expiresAt: '2026-08-10T12:00:00.000Z',
  },
  quota: {
    role: 'free',
    limit: 20,
    successfulRequestCount: 1,
    activeRequestCount: 0,
    remainingCount: 19,
    periodStart: new Date(Date.UTC(quotaFixtureMonth.getUTCFullYear(), quotaFixtureMonth.getUTCMonth(), 1)).toISOString(),
    periodEnd: new Date(Date.UTC(quotaFixtureMonth.getUTCFullYear(), quotaFixtureMonth.getUTCMonth() + 1, 1)).toISOString(),
    periodKind: 'calendar_month',
    resetMode: 'date',
    isEligible: true,
    blockedReason: null,
  },
  pendingRequestId: null,
};

const trainingProposal: AssistantTrainingProposalPreview = {
  proposalRef: 'opaque-proposal-reference',
  permissionMode: 'combined',
  expiresAtMs: Date.parse('2026-08-03T12:15:00.000Z'),
  scheduleRevision: 1,
  summary: 'Create one standalone workout and send it to Garmin.',
  requiresConfirmation: true,
  changes: [{ index: 0, kind: 'create-workout', summary: 'Create “Easy run” on 2026-08-04 as a standalone workout.' }],
  providerPreviews: [{ index: 1, provider: 'garmin', targetType: 'workout', action: 'send',
    availability: 'ready', timeZone: 'Europe/Helsinki', eligibleCount: 1, warningCount: 0,
    summary: 'Garmin: enable ongoing workout delivery; 1 currently eligible, 0 with mapping warnings.' }],
};

const contentProposal: AssistantContentProposalPreview = {
  proposalRef: 'content-proposal-1',
  kind: 'update_event_tags',
  expiresAtMs: Date.now() + 60_000,
  summary: 'Replace 1 current activity tag with 2.',
  requiresConfirmation: true,
  arguments: { activityRef: 'activity-ref', expectedTags: ['Easy'], tags: ['Quality', 'Reviewed'] },
};

describe('AssistantPageComponent', () => {
  let fixture: ComponentFixture<AssistantPageComponent>;
  let component: AssistantPageComponent;
  const assistantService = {
    getConversationState: vi.fn(),
    sendMessage: vi.fn(),
    cancelMessage: vi.fn(),
    resetConversation: vi.fn(),
    applyTrainingProposal: vi.fn(),
    applyContentProposal: vi.fn(),
    getErrorMessage: vi.fn(() => 'Friendly error'),
    getConversationUpdateErrorMessage: vi.fn(() => 'Friendly conversation error'),
  };
  const quotaService = {
    loadQuotaStatus: vi.fn(),
  };
  const hapticsService = {
    selection: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  };
  const auth = {
    currentUser: { uid: 'assistant-user' },
  };
  const chart = {
    isDisposed: vi.fn(() => false),
    dispatchAction: vi.fn(),
  };
  const eChartsLoader = {
    init: vi.fn().mockResolvedValue(chart),
    setOption: vi.fn(),
    dispose: vi.fn(),
    resize: vi.fn(),
    subscribeToViewportResize: vi.fn(() => vi.fn()),
    attachMobileSeriesTapFeedback: vi.fn(() => vi.fn()),
  };

  beforeEach(async () => {
    sessionStorage.clear();
    auth.currentUser = { uid: 'assistant-user' };
    assistantService.getConversationState.mockReset().mockResolvedValue({
      conversation: null,
      pendingRequestId: null,
    });
    assistantService.sendMessage.mockReset().mockResolvedValue(chatResponse);
    assistantService.cancelMessage.mockReset().mockResolvedValue({ status: 'stopped' });
    assistantService.resetConversation.mockReset().mockResolvedValue({
      ...chatResponse.conversation,
      messages: [],
    });
    assistantService.applyTrainingProposal.mockReset().mockResolvedValue({
      status: 'applied', scheduleRevision: 2, changes: [], providers: [],
    });
    assistantService.applyContentProposal.mockReset().mockResolvedValue({
      status: 'applied', kind: 'update_event_tags', message: 'Event tags updated.',
    });
    assistantService.getErrorMessage.mockClear();
    assistantService.getConversationUpdateErrorMessage.mockClear();
    quotaService.loadQuotaStatus.mockReset().mockResolvedValue(chatResponse.quota);
    hapticsService.selection.mockReset();
    hapticsService.success.mockReset();
    hapticsService.warning.mockReset();
    hapticsService.error.mockReset();

    await TestBed.configureTestingModule({
      imports: [
        AssistantPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
      providers: [
        { provide: PlanGenerationService, useValue: { take: vi.fn().mockReturnValue(null) } },
        { provide: AssistantService, useValue: assistantService },
        { provide: AssistantQuotaService, useValue: quotaService },
        { provide: AppHapticsService, useValue: hapticsService },
        { provide: Auth, useValue: auth },
        { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
        {
          provide: AppUserSettingsQueryService,
          useValue: { unitSettings: signal(normalizeUserUnitSettings({})) },
        },
        { provide: EChartsLoaderService, useValue: eChartsLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AssistantPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('offers the plan request without replacing or sending until explicitly started', async () => {
    const request = { prompt: 'Create a new training plan for my saved goal.', timelineNotesEnabled: true };
    vi.mocked(TestBed.inject(PlanGenerationService).take).mockReturnValueOnce(request);
    await component.retryConversationLoad(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Your plan request is ready');
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('');
    await component.startPlanChat(); fixture.detectChanges();
    expect(assistantService.resetConversation).toHaveBeenCalledWith('coordinate_free', true, null, true, true, false, false, false, false, false, false);
    expect(component.promptControl.value).toBe(request.prompt);
    expect(component.planRequest()).toBeNull();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
  });

  it('retains a plan request and existing composer after a failed conversation replacement', async () => {
    const request = { prompt: 'Create a new training plan', timelineNotesEnabled: false };
    vi.mocked(TestBed.inject(PlanGenerationService).take).mockReturnValueOnce(request);
    await component.retryConversationLoad();
    component.promptControl.setValue('Keep my existing draft');
    assistantService.resetConversation.mockRejectedValueOnce(new Error('Offline'));
    await component.startPlanChat();
    expect(component.planRequest()).toEqual(request);
    expect(component.promptControl.value).toBe('Keep my existing draft');
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(hapticsService.error).toHaveBeenCalledOnce();
  });

  it('does not replace an in-flight chat or populate a plan request after reauthentication', async () => {
    const request = { prompt: 'Create a new training plan', timelineNotesEnabled: false };
    vi.mocked(TestBed.inject(PlanGenerationService).take).mockReturnValueOnce(request);
    await component.retryConversationLoad();
    component.sending.set(true); await component.startPlanChat(); expect(assistantService.resetConversation).not.toHaveBeenCalled();
    component.sending.set(false);
    let finish!: (value: typeof chatResponse.conversation) => void;
    assistantService.resetConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = component.startPlanChat();
    auth.currentUser = { uid: 'assistant-user' }; finish(chatResponse.conversation); await pending;
    expect(component.promptControl.value).toBe('');
    expect(component.conversation()).toBeNull();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    component.dismissPlanRequest(); expect(component.planRequest()).toBeNull();
  });

  it('formats assistant replies safely while retaining user messages and stored text', () => {
    const assistantText = '**From your records**\n\n- Note ended on 2026-09-10.\n\n<img src="https://example.com/track" onerror="alert(1)">';
    component.conversation.set({ ...chatResponse.conversation, messages: [
      { ...chatResponse.conversation.messages[0], text: '**My text** 2026-09-10 <script>alert(1)</script>' },
      { ...chatResponse.conversation.messages[1], text: assistantText },
    ] });
    fixture.detectChanges();
    const reply = fixture.nativeElement.querySelector('.message-assistant') as HTMLElement;
    const user = fixture.nativeElement.querySelector('.message-user') as HTMLElement;
    expect(reply.querySelector('strong')?.textContent).toBe('From your records');
    expect(reply.querySelector('li')?.textContent).toBe(`Note ended on ${formatAssistantCalendarDate('2026-09-10')}.`);
    expect(reply.querySelector('img, script')).toBeNull();
    expect(user.textContent).toContain('**My text** 2026-09-10 <script>alert(1)</script>');
    expect(user.querySelector('strong, script')).toBeNull();
    expect(component.conversation()?.messages[1].text).toBe(assistantText);
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('gives one haptic for an accepted Markdown link activation and none for body text', () => {
    component.conversation.set({ ...chatResponse.conversation, messages: [
      { ...chatResponse.conversation.messages[1], text: 'Your summary. [**Learn more**](https://example.com)' },
    ] });
    fixture.detectChanges();
    const reply = fixture.nativeElement.querySelector('.assistant-message-body') as HTMLElement;
    reply.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(hapticsService.selection).not.toHaveBeenCalled();
    // Stop native JSDOM navigation after the component's delegated click handler.
    fixture.nativeElement.addEventListener('click', (event: MouseEvent) => event.preventDefault());
    reply.querySelector('strong')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    const prevented = new MouseEvent('click', { bubbles: true, cancelable: true });
    prevented.preventDefault();
    reply.querySelector('a')!.dispatchEvent(prevented);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('introduces training-plan creation alongside connected-data questions', () => {
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Assistant');
    expect(text).toContain('Examples & data access');
    expect(text).toContain('Understand your training. Create your next plan.');
    expect(text).toContain('build a training plan around your goals');
    expect(text).toContain('You review every change before it is saved.');
    expect(text).toContain('To save a plan, enable Training plans and Plan and workout changes in Examples & data access.');
    expect(component.composerPlaceholder).toContain('create a plan');
    expect(fixture.nativeElement.querySelector('.assistant-empty-state')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('mat-chip')).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-heading-icon')).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-header p')).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-welcome')).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-trust-row')).toBeNull();
    expect(fixture.nativeElement.querySelector('.external-mcp-card')).toBeNull();
    const header = fixture.nativeElement.querySelector('.assistant-header') as HTMLElement;
    const chat = fixture.nativeElement.querySelector('.assistant-chat') as HTMLElement;
    const composer = fixture.nativeElement.querySelector('.composer-shell') as HTMLElement;
    const explore = fixture.nativeElement.querySelector('.assistant-explore-trigger') as HTMLElement;
    expect(header.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(header.contains(explore)).toBe(true);
    expect(chat.contains(explore)).toBe(false);
    expect(chat.contains(composer)).toBe(true);
    expect(header.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(explore.textContent).not.toContain('Training read');
    const sendButton = fixture.nativeElement.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(sendButton.textContent).not.toContain('Send');
    expect(sendButton.getAttribute('aria-label')).toBe('Send message');
    expect(sendButton.classList).toContain('mat-mdc-icon-button');
    expect(sendButton.classList).not.toContain('mat-mdc-mini-fab');
    expect(composer.classList).not.toContain('qs-glass-card-panel');
    expect(fixture.nativeElement.querySelector('mat-form-field')).toBeNull();
    const composerFooter = fixture.nativeElement.querySelector('.composer-footer') as HTMLElement;
    expect(composerFooter.textContent)
      .toContain(`0/${component.maxMessageChars}`);
    expect(composerFooter.children).toHaveLength(2);
    expect(composerFooter.textContent).not.toContain('AI can make mistakes');
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Ask about your training or create a plan…');
    expect(textarea.getAttribute('aria-label')).toBe('Ask about your data or create a training plan');
    const autosize = fixture.debugElement.query(By.directive(CdkTextareaAutosize))
      .injector.get(CdkTextareaAutosize);
    expect(autosize.minRows).toBe(1);
    expect(autosize.maxRows).toBe(5);
    const headerActions = Array.from(
      fixture.nativeElement.querySelectorAll('.assistant-header-actions :is(a, button)'),
    ) as HTMLElement[];
    expect(headerActions).toHaveLength(2);
    expect(headerActions.map(action => action.textContent?.trim())).toEqual([
      'help_outline',
      'add_comment',
    ]);
  });

  it('fills the plan starter without sending, changing access or duplicating selection feedback', () => {
    const button = fixture.nativeElement.querySelector('.assistant-empty-state button') as HTMLButtonElement;
    expect(button.textContent).toContain('Create a plan');
    expect(hapticsService.selection).not.toHaveBeenCalled();
    if (process.env.QS_ASSISTANT_WELCOME_QA_HTML) {
      writeFileSync(process.env.QS_ASSISTANT_WELCOME_QA_HTML, '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">'
        + document.head.innerHTML + '</head><body>' + fixture.nativeElement.outerHTML + '</body></html>');
    }
    button.click(); fixture.detectChanges();
    expect(component.promptControl.value).toBe(ASSISTANT_CREATE_PLAN_PROMPT);
    expect(component.promptControl.dirty).toBe(true);
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
    expect(component.trainingPlansEnabled()).toBe(false);
    expect(component.trainingPlanChangesEnabled()).toBe(false);
    expect(component.trainingDeliveryEnabled()).toBe(false);
    expect(hapticsService.selection).toHaveBeenCalledExactlyOnceWith();
    button.click();
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    component.resetting.set(true); fixture.detectChanges();
    expect(button.disabled).toBe(true);
    component.resetting.set(false);
    component.trainingPlansEnabled.set(true); component.trainingPlanChangesEnabled.set(true); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.assistant-plan-hint')).toBeNull();
  });

  it('uses the full chat region for conversation content above the docked composer', () => {
    component.conversation.set(chatResponse.conversation);
    fixture.detectChanges();
    const chat = fixture.nativeElement.querySelector('.assistant-chat') as HTMLElement;
    const conversation = fixture.nativeElement.querySelector('.conversation') as HTMLElement;
    const dock = fixture.nativeElement.querySelector('.assistant-composer-dock') as HTMLElement;
    const composer = fixture.nativeElement.querySelector('.composer-shell') as HTMLElement;

    expect(chat.contains(conversation)).toBe(true);
    expect(chat.contains(dock)).toBe(true);
    expect(dock.contains(composer)).toBe(true);
    expect(fixture.nativeElement.querySelector('.assistant-empty-state')).toBeNull();
    expect(conversation.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });

  it('shows one compact Training proposal and applies or dismisses it only through explicit app actions', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set(trainingProposal);
    fixture.detectChanges();

    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.textContent).toContain('Review Training changes');
    expect(review.textContent).toContain('Create “Easy run”');
    expect(review.textContent).toContain('Garmin: enable ongoing workout delivery');

    await component.applyPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenLastCalledWith({
      proposalRef: trainingProposal.proposalRef,
      permissionMode: 'combined',
      conversationId: chatResponse.conversation.conversationId,
      confirm: true,
    });
    expect(component.pendingTrainingProposal()).toBeNull();
    expect(component.trainingProposalResult()).toBe(
      'Training changes applied. Provider updates or checks are queued where applicable.',
    );

    component.pendingTrainingProposal.set(trainingProposal);
    await component.dismissPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: false }));
    expect(component.pendingTrainingProposal()).toBeNull();
    expect(component.trainingProposalResult()).toContain('Nothing was changed');
  });


  it('shows a complete goal review without saving or sending during hydration', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'schedule', providerPreviews: [],
      changes: [{ index: 0, kind: 'set-training-goal', summary: 'Create goal' }], goalReview: { before: null, after: {
        name: '<script>Marathon</script>', kind: 'event', lifecycle: 'active', priority: 'high', startLocalDate: '2026-11-01', targetLocalDate: '2026-11-08',
        sportScope: 'all', sport: null, objective: 'Finish comfortably', planName: null, weeklyTarget: null } } });
    assistantService.applyTrainingProposal.mockClear(); fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('[aria-label="Review calendar goal"]') as HTMLElement;
    expect(review.textContent).toContain('Marathon'); expect(review.textContent).toContain('Finish comfortably');
    expect(review.querySelector('script')).toBeNull(); expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
    await component.applyPendingTrainingProposal(); expect(component.trainingProposalResult()).toBe('Goal saved.');
  });

  it('shows calendar rest before/after without a plan and does not apply on hydration', () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'schedule', providerPreviews: [],
      changes: [{ index: 0, kind: 'set-calendar-rest-day', summary: 'Mark rest date' }],
      calendarRestDayReview: { localDate: '2026-10-31', before: false, after: true } });
    assistantService.applyTrainingProposal.mockClear(); fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('[aria-label="Review calendar rest day"]') as HTMLElement;
    expect(review.textContent).toContain('Oct 31, 2026');
    expect(review.textContent).toContain('Current: No calendar rest marker');
    expect(review.textContent).toContain('Proposed: Rest day');
    expect(review.textContent).toContain('Plan rest days and existing workouts stay unchanged');
    expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
  });

  it('shows complete human-readable rest-day before/after dates without applying during hydration', () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'schedule', providerPreviews: [],
      changes: [{ index: 0, kind: 'set-plan-rest-days', summary: 'Replace rest dates' }], restDayReview: {
        planName: '<script>Autumn</script>', startDate: '2026-10-01', endDate: '2026-10-31', before: ['2026-10-02'], after: ['2026-10-03', '2026-10-04'] } });
    assistantService.applyTrainingProposal.mockClear(); fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('[aria-label="Review plan rest days"]') as HTMLElement;
    expect(review.textContent).toContain('Current rest days'); expect(review.textContent).toContain('Proposed rest days');
    expect(review.textContent).toContain('Oct 2, 2026'); expect(review.textContent).toContain('Oct 3, 2026'); expect(review.textContent).toContain('Oct 4, 2026');
    expect(review.querySelector('script')).toBeNull(); expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
  });

  it('shows full phase before/after metadata and range changes without applying during hydration', async () => {
    const phases = { version: 1 as const, items: [{ id: 'base', name: 'Base', startLocalDate: '2026-10-01', endLocalDate: '2026-10-10',
      description: 'Existing description', color: 'blue' as const }] };
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'schedule', providerPreviews: [],
      changes: [{ index: 0, kind: 'set-plan-phases', summary: 'Replace phases' }], phaseReview: { planName: 'Autumn',
        previousStartDate: '2026-10-01', previousEndDate: '2026-10-31', startDate: '2026-09-30', endDate: '2026-10-31',
        before: phases, after: { version: 1, items: [{ ...phases.items[0], name: 'Build', description: '<script>Draft text</script>', color: 'green' }] } } });
    assistantService.applyTrainingProposal.mockClear(); fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.textContent).toContain('Existing description'); expect(review.textContent).toContain('<script>Draft text</script>');
    expect(review.textContent).toContain('2026-09-30'); expect(review.textContent).toContain('blue'); expect(review.textContent).toContain('green');
    expect(review.querySelector('script')).toBeNull(); expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
    await component.dismissPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenCalledWith(expect.objectContaining({ confirm: false, permissionMode: 'schedule' }));
  });
  it('shows the actual Suunto mapping loss before the single in-app Apply action', () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, providerPreviews: [{
      ...trainingProposal.providerPreviews[0], provider: 'suunto', warningCount: 1,
      summary: 'Suunto: step text will be shortened to 40 characters. Confirming this proposal approves the adjustment.',
    }] });
    fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.textContent).toContain('step text will be shortened to 40 characters');
    expect(review.textContent).toContain('Confirming this proposal approves the adjustment');
    expect(review.querySelectorAll('.training-proposal-actions button')).toHaveLength(2);
  });

  it.each(['applied', 'blocked'] as const)('reviews a Garmin replacement and shows its %s provider outcome without claiming receipt', async status => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'delivery',
      changes: [{ index: 0, kind: 'garmin-workout-replacement', summary: 'Review Easy run on 2026-10-06.' }],
      providerPreviews: [{ ...trainingProposal.providerPreviews[0], index: 0, action: 'replace' }] });
    const message = status === 'applied' ? 'Recovery queued; receipt is not confirmed.' : 'Check evidence changed. Review again.';
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: status === 'applied' ? 'applied' : 'partially_applied',
      scheduleRevision: 1, changes: [], providers: [{ index: 0, provider: 'garmin', status, message }] });
    fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.querySelector('h2')!.textContent).toBe('Review Garmin replacement copy');
    expect(review.textContent).toContain('duplicate');
    expect(review.textContent).toContain('Create replacement Garmin copy');
    expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
    await component.applyPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenCalledWith({ proposalRef: trainingProposal.proposalRef,
      permissionMode: 'delivery', conversationId: chatResponse.conversation.conversationId, confirm: true });
    expect(component.trainingProposalResult()).toBe(message);
    expect(component.pendingTrainingProposal()).toBeNull();
  });

  it('dismisses replacement without Apply and never claims success for a missing provider outcome', async () => {
    component.conversation.set(chatResponse.conversation);
    const proposal = { ...trainingProposal, permissionMode: 'delivery' as const,
      changes: [{ index: 0, kind: 'garmin-workout-replacement', summary: 'Review a replacement.' }],
      providerPreviews: [{ ...trainingProposal.providerPreviews[0], index: 0, action: 'replace' as const }] };
    component.pendingTrainingProposal.set(proposal);
    await component.dismissPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: false }));
    component.pendingTrainingProposal.set(proposal);
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: 'applied', scheduleRevision: 1, changes: [], providers: [] });
    await component.applyPendingTrainingProposal();
    expect(component.trainingProposalResult()).toContain('No Garmin replacement result');
  });

  it.each(['delete-workout', 'delete-plan'] as const)('reviews %s and its explicit cleanup choice, then displays the server outcome', async kind => {
    const noun = kind === 'delete-plan' ? 'plan' : 'workout';
    const summary = 'Also request removal of older, uncompleted service copies.';
    const message = `The ${noun} was deleted. Service-copy cleanup was requested; removal is not yet confirmed.`;
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal,
      changes: [{ index: 0, kind, summary }], providerPreviews: [] });
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: 'applied', scheduleRevision: 2,
      changes: [{ index: 0, kind, status: 'applied', message }], providers: [] });
    fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.querySelector('h2')!.textContent).toBe(`Review ${noun} deletion`);
    expect(review.textContent).toContain(summary);
    expect(review.textContent).toContain('not confirmed here');
    expect(review.textContent).toContain('Completed activities stay untouched');
    expect(review.textContent).not.toContain('Provider results are independent');
    const buttons = review.querySelectorAll<HTMLButtonElement>('.training-proposal-actions button');
    expect(Array.from(buttons).map(button => button.textContent?.trim())).toEqual([`Delete ${noun}`, 'Dismiss']);
    expect(assistantService.applyTrainingProposal).not.toHaveBeenCalled();
    await component.applyPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenCalledWith({
      proposalRef: trainingProposal.proposalRef, permissionMode: 'combined',
      conversationId: chatResponse.conversation.conversationId, confirm: true,
    });
    expect(component.trainingProposalResult()).toBe(message);
    expect(component.trainingProposalResult()).not.toContain('updates or checks');
    expect(hapticsService.success).toHaveBeenCalledOnce();
    expect(component.applyingTrainingProposal()).toBe(false);
  });

  it('preserves a declined older-copy cleanup choice in a recoverable deletion review', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, changes: [{ index: 0,
      kind: 'delete-workout', summary: 'Delete “Run”. Eligible upcoming copies withdraw; older copies remain.' }],
    providerPreviews: [] });
    const message = 'The workout was moved to recoverable history. Older copies remain; removal of eligible upcoming copies is not yet confirmed.';
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: 'applied', scheduleRevision: 2,
      changes: [{ index: 0, kind: 'delete-workout', status: 'applied', message }], providers: [] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.training-proposal').textContent).toContain('older copies remain');
    await component.applyPendingTrainingProposal();
    expect(component.trainingProposalResult()).toBe(message);
  });

  it('does not report a failed deletion as partially applied or give success feedback', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal,
      changes: [{ index: 0, kind: 'delete-workout', summary: 'Delete the run.' }], providerPreviews: [] });
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: 'partially_applied', scheduleRevision: 1,
      changes: [{ index: 0, kind: 'delete-workout', status: 'failed', message: 'The schedule changed. Read it again before deleting.' }], providers: [] });
    await component.applyPendingTrainingProposal();
    expect(component.trainingProposalResult()).toBe('The schedule changed. Read it again before deleting.');
    expect(hapticsService.success).not.toHaveBeenCalled();
    expect(hapticsService.error).toHaveBeenCalledOnce();
  });

  it('dismisses a deletion without applying it and does not confirm an empty deletion result', async () => {
    component.conversation.set(chatResponse.conversation);
    const proposal = { ...trainingProposal,
      changes: [{ index: 0, kind: 'delete-workout', summary: 'Delete the run.' }], providerPreviews: [] };
    component.pendingTrainingProposal.set(proposal);
    await component.dismissPendingTrainingProposal();
    expect(assistantService.applyTrainingProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: false }));
    expect(component.trainingProposalResult()).toContain('Nothing was changed');
    hapticsService.success.mockClear();
    component.pendingTrainingProposal.set({ ...proposal, proposalRef: 'fresh-deletion-preview' });
    await component.applyPendingTrainingProposal();
    expect(component.trainingProposalResult()).toContain('No deletion result was returned');
    expect(hapticsService.success).not.toHaveBeenCalled();
    expect(hapticsService.error).toHaveBeenCalledOnce();
  });

  it('reviews every saved-workout placement date without irrelevant provider-failure copy', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set({ ...trainingProposal, permissionMode: 'schedule',
      summary: 'Place one saved workout on two dates in Standalone.', providerPreviews: [],
      changes: [{ index: 0, kind: 'place', summary: 'Dates 1–2: 2026-10-02, 2026-10-09' }] });
    assistantService.applyTrainingProposal.mockResolvedValueOnce({ status: 'applied', scheduleRevision: 2,
      changes: [{ index: 0, kind: 'place', status: 'applied', message: '2 workouts added to the schedule.' }],
      providers: [] });
    fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.training-proposal') as HTMLElement;
    expect(review.textContent).toContain('Review saved workout change');
    expect(review.textContent).toContain('2026-10-02, 2026-10-09');
    expect(review.textContent).toContain('Standalone copies need their own Send action');
    expect(review.textContent).not.toContain('Provider results are independent');
    await component.applyPendingTrainingProposal();
    expect(component.trainingProposalResult()).toBe('2 workouts added to the schedule.');
  });

  it('reviews and explicitly applies or dismisses one content change', async () => {
    component.conversation.set(chatResponse.conversation);
    component.pendingContentProposal.set(contentProposal);
    fixture.detectChanges();

    const review = fixture.nativeElement.querySelector('.content-proposal') as HTMLElement;
    expect(review.textContent).toContain('Review event tag change');
    expect(review.textContent).toContain('Current: Easy');
    expect(review.textContent).toContain('New: Quality, Reviewed');
    expect(review.textContent).toContain('All workouts in the same event share these tags.');
    expect(review.textContent).toContain('Nothing changes until you apply');

    component.applyingTrainingProposal.set(true);
    fixture.detectChanges();
    expect((review.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    await component.applyPendingContentProposal();
    expect(assistantService.applyContentProposal).not.toHaveBeenCalled();
    component.applyingTrainingProposal.set(false);

    await component.applyPendingContentProposal();
    expect(assistantService.applyContentProposal).toHaveBeenLastCalledWith({
      proposalRef: contentProposal.proposalRef,
      conversationId: chatResponse.conversation.conversationId,
      confirm: true,
    });
    expect(component.pendingContentProposal()).toBeNull();
    expect(component.contentProposalResult()).toBe('Event tags updated.');

    component.pendingContentProposal.set(contentProposal);
    await component.dismissPendingContentProposal();
    expect(assistantService.applyContentProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: false }));
    expect(component.contentProposalResult()).toContain('Nothing was changed');
  });

  it('reviews threshold values with their units before app Apply', async () => {
    const empty = { functionalThresholdPower: null, lactateThresholdHR: null, swimThresholdSpeed: null };
    const proposal: AssistantContentProposalPreview = { proposalRef: 'threshold-review', kind: 'apply_training_threshold_change',
      expiresAtMs: Date.now() + 60000, requiresConfirmation: true, summary: 'Review Swimming thresholds',
      arguments: { proposalRef: 'PRIVATE-SEALED-REFERENCE' }, thresholdReview: { family: 'swimming', familyLabel: 'Swimming',
        before: empty, after: { ...empty, swimThresholdSpeed: { value: 91.44 / 113, unit: 'm/s', displayValue: '01:53', displayUnit: '/100yd' } } } };
    component.conversation.set(chatResponse.conversation); component.pendingContentProposal.set(proposal);
    fixture.detectChanges();
    const text = fixture.nativeElement.querySelector('.content-proposal').textContent;
    expect(text).toContain('Review Training thresholds'); expect(text).toContain('CSS: Not set → 01:53 /100yd');
    expect(text).toContain('future workouts only'); expect(text).not.toContain('PRIVATE');
    expect(assistantService.applyContentProposal).not.toHaveBeenCalled();
    await component.applyPendingContentProposal();
    expect(assistantService.applyContentProposal).toHaveBeenCalledWith({ proposalRef: 'threshold-review',
      conversationId: chatResponse.conversation.conversationId, confirm: true });
  });
  it('reviews the explicit HR formula and calibration before app Apply without exposing private inputs', () => {
    const empty = { functionalThresholdPower: null, lactateThresholdHR: null, swimThresholdSpeed: null,
      restingHeartRate: null, maxHeartRate: null, hrAlgorithm: null };
    component.pendingContentProposal.set({ proposalRef: 'hr-review', kind: 'apply_training_threshold_change',
      expiresAtMs: Date.now() + 60000, requiresConfirmation: true, summary: 'Review Cycling HR calibration',
      arguments: { proposalRef: 'PRIVATE-REF' }, thresholdReview: { family: 'cycling', familyLabel: 'Cycling', before: empty,
        after: { ...empty, hrAlgorithm: 'BANISTER', restingHeartRate: { value: 55, unit: 'bpm', displayValue: '55', displayUnit: 'bpm' },
          maxHeartRate: { value: 190, unit: 'bpm', displayValue: '190', displayUnit: 'bpm' },
          lactateThresholdHR: { value: 165, unit: 'bpm', displayValue: '165', displayUnit: 'bpm' } } } });
    fixture.detectChanges(); const text = fixture.nativeElement.querySelector('.content-proposal').textContent;
    expect(text).toContain('Resting HR: Not set → 55 bpm'); expect(text).toContain('Maximum HR: Not set → 190 bpm');
    expect(text).toContain('HR formula: Automatic (existing behavior) → Banister');
    expect(text).toContain('future workouts only'); expect(text).not.toContain('PRIVATE');
    expect(assistantService.applyContentProposal).not.toHaveBeenCalled();
  });
  it('discloses canonical Running threshold changes using the owner pace units', () => {
    const empty = { functionalThresholdPower: null, lactateThresholdHR: null, swimThresholdSpeed: null, runningThresholdSpeed: null };
    component.pendingContentProposal.set({ proposalRef: 'running-review', kind: 'apply_training_threshold_change',
      expiresAtMs: Date.now() + 60000, requiresConfirmation: true, summary: 'Review Running thresholds',
      arguments: { proposalRef: 'PRIVATE-REF' }, thresholdReview: { family: 'running', familyLabel: 'Running',
        before: empty, after: { ...empty, runningThresholdSpeed: { value: 1609.34 / 420, unit: 'm/s', displayValue: '07:00', displayUnit: 'min/mi' } } } });
    fixture.detectChanges();
    const text = fixture.nativeElement.querySelector('.content-proposal').textContent;
    expect(text).toContain('Running threshold pace: Not set → 07:00 min/mi');
    expect(text).toContain('future workouts only'); expect(text).not.toContain('PRIVATE');
    expect(assistantService.applyContentProposal).not.toHaveBeenCalled();
  });
  it('reviews private reflection text, then applies only explicit confirmation', async () => {
    const proposal: AssistantContentProposalPreview = {
      proposalRef: 'reflection-proposal', kind: 'save_workout_reflection',
      expiresAtMs: Date.now() + 60_000, summary: 'Save Run reflection · Oct 6 · this activity.',
      requiresConfirmation: true,
      arguments: { activityRef: 'opaque-reflection-activity', target: 'activity', expectedRevision: 2,
        mutationId: '6d59c596-ddf1-4f29-9ed4-b822e6067dd9', note: 'Felt easy' },
      reflectionReview: { before: { note: 'Windy' } },
    };
    component.conversation.set(chatResponse.conversation);
    component.pendingContentProposal.set(proposal);
    fixture.detectChanges();
    const text = fixture.nativeElement.querySelector('.content-proposal').textContent;
    expect(text).toContain('Review workout reflection');
    expect(text).toContain('This activity only');
    expect(text).not.toContain('Reported effort');
    expect(text).not.toContain('Borg CR10');
    expect(text).toContain('Windy'); expect(text).toContain('Felt easy');
    expect(text).not.toContain('opaque-reflection-activity');
    expect(assistantService.applyContentProposal).not.toHaveBeenCalled();
    await component.dismissPendingContentProposal();
    expect(assistantService.applyContentProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: false }));
    component.pendingContentProposal.set({ ...proposal, kind: 'delete_workout_reflection',
      arguments: { activityRef: 'opaque-reflection-activity', target: 'activity', expectedRevision: 2,
        mutationId: '6d59c596-ddf1-4f29-9ed4-b822e6067dd9' } });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.content-proposal').textContent).toContain('permanently deleted');
    expect(fixture.nativeElement.querySelector('.content-proposal button').textContent).toContain('Delete reflection');
    await component.applyPendingContentProposal();
    expect(assistantService.applyContentProposal).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: true }));
  });

  it('shows every proposed Timeline note field before applying it', () => {
    const noteProposal: AssistantContentProposalPreview = {
      proposalRef: 'note-proposal-1',
      kind: 'create_timeline_note',
      expiresAtMs: Date.now() + 60_000,
      summary: 'Create Timeline note “Recovery block”.',
      requiresConfirmation: true,
      arguments: {
        mutationId: '6d59c596-ddf1-4f29-9ed4-b822e6067dd9',
        category: 'injury_health',
        title: 'Recovery block',
        details: null,
        startDate: '2026-09-22',
        endDate: '2026-09-28',
        timeZone: 'Europe/Helsinki',
        showOnCharts: false,
        color: 'orange',
      },
    };
    component.conversation.set(chatResponse.conversation);
    component.pendingContentProposal.set(noteProposal);
    fixture.detectChanges();

    const review = fixture.nativeElement.querySelector('.content-proposal') as HTMLElement;
    expect(review.textContent).toContain('Title: Recovery block');
    expect(review.textContent).toContain(`Dates: ${formatAssistantCalendarRange('2026-09-22', '2026-09-28')}`);
    expect(review.textContent).toContain('Category: Injury health');
    expect(review.textContent).toContain('Details: None');
    expect(review.textContent).toContain('Charts and calendar: Hidden');
    expect(review.textContent).toContain('Color: Orange');
    expect(review.textContent).toContain('Time zone: Europe/Helsinki');
  });

  it('restores a pending Training proposal while recovering a still-running response', async () => {
    const requestId = 'assistant-training-proposal-recovery';
    assistantService.getConversationState.mockResolvedValue({
      conversation: chatResponse.conversation,
      pendingRequestId: requestId,
      locationAccess: 'coordinate_free',
      trainingPlansEnabled: true,
      trainingPlanChangesEnabled: true,
      trainingDeliveryEnabled: true,
      pendingTrainingProposal: trainingProposal,
    });
    component.pendingRequestId.set(requestId);
    (component as unknown as { pendingOwnerUid: string }).pendingOwnerUid = 'assistant-user';
    (component as unknown as { pendingRecoveryDeadlineMs: number }).pendingRecoveryDeadlineMs = Date.now() + 5_000;
    (component as unknown as { pendingRegistrationDeadlineMs: number }).pendingRegistrationDeadlineMs = 0;

    await (component as unknown as { pollPendingResponse(id: string): Promise<void> }).pollPendingResponse(requestId);

    expect(component.pendingTrainingProposal()).toEqual(trainingProposal);
    (component as unknown as { cancelPendingResponsePoll(): void }).cancelPendingResponsePoll();
  });

  it('renders deterministic charts but waits for explicit user action before loading maps', async () => {
    const conversation = {
      ...chatResponse.conversation,
      messages: chatResponse.conversation.messages.map(message => (
        message.role === 'assistant' ? {
          ...message,
          visuals: [{
            kind: 'chart' as const,
            title: 'Overnight HRV trend',
            chartType: 'line' as const,
            xAxis: {
              type: 'time' as const,
              label: 'Date',
              unit: null,
              timeZone: 'Europe/Helsinki',
            },
            series: [{
              label: 'Overnight HRV',
              unit: 'ms',
              points: [{ x: '2026-08-03T00:00:00.000Z', y: 52 }],
            }],
          }, {
            kind: 'map' as const,
            title: 'Activity location',
            style: 'user_preference' as const,
            markers: [{
              kind: 'start' as const,
              label: 'Start',
              latitudeDegrees: 39.665,
              longitudeDegrees: 20.853,
            }],
            path: [],
          }],
        } : message
      )),
    };
    component.conversation.set(conversation);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const visualCards = fixture.nativeElement.querySelectorAll('.assistant-visual-card');
    expect(visualCards).toHaveLength(2);
    expect(fixture.nativeElement.textContent).toContain('Overnight HRV trend');
    expect(fixture.nativeElement.querySelector('app-assistant-visual-chart')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-assistant-visual-map')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Show map');
    expect(fixture.nativeElement.textContent).toContain('Saved only for Assistant maps.');
    expect(fixture.nativeElement.textContent).toContain(
      'Viewing sends the displayed map area to Mapbox for map tiles.',
    );
    expect(component.activeMapKey()).toBeNull();

    component.showInlineMap('assistant-1:1');
    expect(component.activeMapKey()).toBe('assistant-1:1');
  });

  it('keeps visual expansion to one overlay at a time', () => {
    const closed = new Subject<void>();
    const componentDialog = (component as unknown as {
      dialog: MatDialog;
    }).dialog;
    const openSpy = vi.spyOn(componentDialog, 'open').mockReturnValue({
      afterClosed: () => closed.asObservable(),
    } as never);
    const visual = {
      kind: 'map' as const,
      title: 'Activity location',
      style: 'user_preference' as const,
      markers: [{
        kind: 'start' as const,
        label: 'Start',
        latitudeDegrees: 39.665,
        longitudeDegrees: 20.853,
      }],
      path: [],
    };

    component.openVisual(visual);
    component.openVisual(visual);

    expect(openSpy).toHaveBeenCalledOnce();
    expect(openSpy).toHaveBeenCalledWith(
      AssistantVisualDetailComponent,
      expect.objectContaining({
        ariaLabel: 'Activity location',
        data: { visual },
      }),
    );
    expect(component.visualDetailOpen()).toBe(true);
    expect(component.expandedMap()).toBe(true);

    closed.next();
    expect(component.visualDetailOpen()).toBe(false);
    expect(component.expandedMap()).toBe(false);
    openSpy.mockRestore();
  });

  it('keeps the composer icon and pending spinner aligned in their shared control', () => {
    let sendButton = fixture.nativeElement.querySelector(
      '.composer-submit',
    ) as HTMLButtonElement;
    const content = sendButton.querySelector(
      '.composer-submit-content',
    ) as HTMLElement;
    const styles = readFileSync(resolve(
      process.cwd(),
      'src/app/components/assistant/assistant-page.component.scss',
    ), 'utf8');

    expect(sendButton.querySelector('mat-icon')?.textContent).toContain('arrow_upward');
    expect(content).toBeTruthy();

    component.sending.set(true);
    fixture.detectChanges();
    sendButton = fixture.nativeElement.querySelector('.composer-submit') as HTMLButtonElement;
    const composer = fixture.nativeElement.querySelector('.composer') as HTMLElement;

    expect(sendButton).toBeTruthy();
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute('aria-label')).toBe('Sending message');
    const spinner = sendButton.parentElement!.querySelector('mat-spinner') as HTMLElement;
    expect(spinner).toBeTruthy();
    expect(spinner.getAttribute('diameter')).toBe('20');
    expect(spinner.closest('button')).toBeNull();
    expect(spinner.getAttribute('aria-hidden')).toBe('true');
    expect(sendButton.querySelector('mat-icon')).toBeNull();
    expect(composer.classList.contains('composer-sending')).toBe(false);
    expect(styles).toMatch(/\.composer-submit\s*{[^}]*display:\s*grid;/s);
    expect(styles).toMatch(/\.composer-submit\s*{[^}]*place-items:\s*center;/s);
    expect(styles).toMatch(/\.composer-submit\s*{[^}]*width:\s*40px;/s);
    expect(styles).toMatch(/\.composer-submit\s*{[^}]*height:\s*40px;/s);
    expect(styles).toMatch(/\.composer-submit-content\s*{[^}]*position:\s*absolute;/s);
    expect(styles).toMatch(/\.composer-submit-content\s*{[^}]*inset:\s*0;/s);
    expect(styles).toMatch(/\.composer-submit-content\s*{[^}]*place-items:\s*center;/s);
    expect(styles).not.toMatch(/\.composer-sending\s*{/s);
    expect(styles).toMatch(/\.assistant-icon-action\s*>\s*mat-spinner\s*{[^}]*pointer-events:\s*none;/s);
  });

  it('stops the current reply, restores its draft, and ignores a late result during the next send', async () => {
    let finishFirstSend: (response: AssistantChatResponse) => void;
    let finishNextSend: (response: AssistantChatResponse) => void;
    assistantService.sendMessage
      .mockImplementationOnce(() => new Promise(resolve => { finishFirstSend = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNextSend = resolve; }));
    component.conversation.set(chatResponse.conversation);
    component.pendingTrainingProposal.set(trainingProposal);
    component.promptControl.setValue('Compare my recent rides');
    const firstSend = component.sendMessage();
    fixture.detectChanges();

    const stop = fixture.nativeElement.querySelector('button[aria-label="Stop response"]') as HTMLButtonElement;
    expect(stop.type).toBe('button');
    expect(stop.disabled).toBe(false);
    expect(stop.querySelector('mat-icon')?.textContent).toBe('stop');
    const requestId = assistantService.sendMessage.mock.calls[0][0].requestId;
    await component.stopResponse();
    expect(assistantService.cancelMessage).toHaveBeenCalledExactlyOnceWith({
      requestId,
      conversationId: chatResponse.conversation.conversationId,
    });
    expect(component.conversation()).toEqual(chatResponse.conversation);
    expect(component.pendingTrainingProposal()).toEqual(trainingProposal);
    expect(component.promptControl.value).toBe('Compare my recent rides');
    expect(component.responseStatus()).toBe('Response stopped.');
    expect(hapticsService.selection).toHaveBeenCalledTimes(2);
    expect(hapticsService.success).toHaveBeenCalledOnce();
    expect(hapticsService.error).not.toHaveBeenCalled();

    const nextSend = component.sendMessage();
    const nextRequestId = assistantService.sendMessage.mock.calls[1][0].requestId;
    expect(nextRequestId).not.toBe(requestId);
    finishFirstSend!({ ...chatResponse, conversation: { ...chatResponse.conversation, messages: [] } });
    await firstSend;
    expect(component.conversation()).toEqual(chatResponse.conversation);
    expect(component.pendingUserMessage()?.id).toBe(nextRequestId);
    expect(component.sending()).toBe(true);
    finishNextSend!(chatResponse);
    await nextSend;
  });

  it('keeps the stop intent after an uncertain result and recovers it after reload without resending', async () => {
    assistantService.sendMessage.mockImplementationOnce(() => new Promise(() => {}));
    assistantService.cancelMessage.mockRejectedValueOnce(new Error('Offline'));
    component.promptControl.setValue('What did I train this week?');
    void component.sendMessage();
    const requestId = assistantService.sendMessage.mock.calls[0][0].requestId;
    await component.stopResponse();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[aria-label="Retry Stop"]')).toBeTruthy();
    expect(component.errorMessage()).toContain('could not be confirmed');
    expect(hapticsService.error).toHaveBeenCalledOnce();
    expect(JSON.parse(sessionStorage.getItem('quantified-self.assistant.pending-request-id')!)).toMatchObject({
      requestId, cancelRequestedAtMs: expect.any(Number),
    });

    fixture.destroy();
    fixture = TestBed.createComponent(AssistantPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(assistantService.cancelMessage).toHaveBeenCalledTimes(2);
    expect(assistantService.sendMessage).toHaveBeenCalledOnce();
    expect(component.promptControl.value).toBe('What did I train this week?');
    expect(component.sending()).toBe(false);
    expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
  });

  it('offers Stop for a recovered server turn and displays a reply that already completed', async () => {
    const requestId = 'assistant-recovered-stop-0001';
    const conversation = chatResponse.conversation;
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation, pendingRequestId: requestId, locationAccess: 'coordinate_free',
    });
    await component.ngOnInit();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[aria-label="Stop response"]')).toBeTruthy();
    assistantService.cancelMessage.mockResolvedValueOnce({ status: 'completed' });
    const saved = { ...conversation, messages: [
      { ...conversation.messages[0], id: requestId },
      conversation.messages[1],
    ] };
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: saved, pendingRequestId: null, locationAccess: 'coordinate_free',
    });
    await component.stopResponse();
    expect(component.conversation()).toEqual(saved);
    expect(component.promptControl.value).toBe('');
    expect(component.responseStatus()).toBe('The response already finished.');
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
  });

  it('recovers a saved reply after losing the Stop response', async () => {
    vi.useFakeTimers();
    try {
      assistantService.sendMessage.mockImplementationOnce(() => new Promise(() => {}));
      assistantService.cancelMessage.mockRejectedValueOnce(new Error('Offline'));
      component.promptControl.setValue('Compare my recent rides');
      void component.sendMessage();
      const requestId = assistantService.sendMessage.mock.calls[0][0].requestId;
      const conversation = { ...chatResponse.conversation, messages: [
        { ...chatResponse.conversation.messages[0], id: requestId },
        chatResponse.conversation.messages[1],
      ] };
      assistantService.getConversationState.mockResolvedValueOnce({ conversation, pendingRequestId: null });
      await component.stopResponse();
      await vi.advanceTimersByTimeAsync(2_000);

      expect(component.conversation()).toEqual(conversation);
      expect(component.sending()).toBe(false);
      expect(component.responseStatus()).toBe('The response already finished.');
      expect(component.promptControl.value).toBe('');
      expect(assistantService.sendMessage).toHaveBeenCalledOnce();
      expect(assistantService.cancelMessage).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the draft after an unconfirmed early Stop if the turn never registers', async () => {
    vi.useFakeTimers();
    try {
      assistantService.sendMessage.mockImplementationOnce(() => new Promise(() => {}));
      assistantService.cancelMessage.mockRejectedValueOnce(new Error('Offline'));
      component.promptControl.setValue('Compare my recent rides');
      void component.sendMessage();
      await component.stopResponse();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(component.sending()).toBe(true);
      expect(component.composerActionLabel()).toBe('Retry Stop');

      await vi.advanceTimersByTimeAsync(20_000);
      expect(component.sending()).toBe(false);
      expect(component.promptControl.value).toBe('Compare my recent rides');
      expect(component.responseStatus()).toBe('The stop could not be confirmed.');
      expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
      expect(assistantService.sendMessage).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks the last reserved allowance across a new chat after stopping a recovered turn', async () => {
    vi.useFakeTimers();
    try {
      assistantService.getConversationState.mockResolvedValueOnce({
        conversation: chatResponse.conversation,
        pendingRequestId: 'assistant-stop-last-reservation',
      });
      await component.ngOnInit();
      quotaService.loadQuotaStatus
        .mockResolvedValueOnce({ ...chatResponse.quota, activeRequestCount: 1, successfulRequestCount: 19, remainingCount: 0 })
        .mockResolvedValueOnce({ ...chatResponse.quota, activeRequestCount: 0, successfulRequestCount: 19, remainingCount: 1 });
      await component.stopResponse();
      expect(component.quotaPreventsSend()).toBe(true);

      await component.resetConversation();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(component.quota()?.remainingCount).toBe(1);
      expect(component.quotaPreventsSend()).toBe(false);
      expect(assistantService.sendMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes the allowance again when the stopped callable releases its quota reservation', async () => {
    let finishSend: (error: Error) => void;
    assistantService.sendMessage.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      finishSend = reject;
    }));
    component.promptControl.setValue('Compare my recent rides');
    const send = component.sendMessage();
    quotaService.loadQuotaStatus.mockResolvedValueOnce({ ...chatResponse.quota, remainingCount: 0 });
    await component.stopResponse();
    expect(component.quota()?.remainingCount).toBe(0);

    finishSend!(new AssistantError('TURN_CANCELLED', 'Stopped.'));
    await send;
    expect(component.quota()).toEqual(chatResponse.quota);
    expect(component.promptControl.value).toBe('Compare my recent rides');
  });

  it('ignores a Stop confirmation received after the signed-in account changes', async () => {
    let confirmStop: (result: { status: 'stopped' }) => void;
    assistantService.sendMessage.mockImplementationOnce(() => new Promise(() => {}));
    assistantService.cancelMessage.mockImplementationOnce(() => new Promise(resolve => { confirmStop = resolve; }));
    component.promptControl.setValue('Question from the previous account');
    void component.sendMessage();
    const stop = component.stopResponse();
    auth.currentUser = { uid: 'another-account' };
    await component.ngOnInit();
    confirmStop!({ status: 'stopped' });
    await stop;
    expect(component.promptControl.value).toBe('');
    expect(component.responseStatus()).toBeNull();
    expect(component.errorMessage()).toBeNull();
    expect(component.sending()).toBe(false);
    expect(hapticsService.success).not.toHaveBeenCalled();
  });

  it('keeps the new chat spinner outside the disabled icon button while resetting', () => {
    const selector = 'button[aria-label="Start a new chat with all optional data access off"]';
    let button = fixture.nativeElement.querySelector(selector) as HTMLButtonElement;
    expect(button.querySelector('mat-icon')?.textContent).toContain('add_comment');
    expect(button.parentElement!.querySelector('mat-spinner')).toBeNull();

    component.resetting.set(true);
    fixture.detectChanges();
    button = fixture.nativeElement.querySelector(selector) as HTMLButtonElement;
    const spinner = button.parentElement!.querySelector('mat-spinner') as HTMLElement;
    expect(button.disabled).toBe(true);
    expect(button.querySelector('mat-icon')).toBeNull();
    expect(spinner).toBeTruthy();
    expect(spinner.getAttribute('diameter')).toBe('20');
    expect(spinner.getAttribute('aria-hidden')).toBe('true');
    expect(spinner.closest('button')).toBeNull();

    component.resetting.set(false);
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
    expect(button.querySelector('mat-icon')?.textContent).toContain('add_comment');
    expect(button.parentElement!.querySelector('mat-spinner')).toBeNull();
  });

  it('uses the full chat region for loading without exposing the composer', () => {
    component.loadingConversation.set(true);
    fixture.detectChanges();
    const header = fixture.nativeElement.querySelector('.assistant-header') as HTMLElement;
    const chat = fixture.nativeElement.querySelector('.assistant-chat') as HTMLElement;
    const loading = fixture.nativeElement.querySelector('.assistant-loading') as HTMLElement;

    expect(header.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(chat.contains(loading)).toBe(true);
    expect(fixture.nativeElement.querySelector('.composer-shell')).toBeNull();
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
  });

  it('follows an in-flight server turn after refresh until its answer is saved', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-refresh-0001';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      const completedConversation = {
        ...pendingConversation,
        messages: [
          {
            id: pendingRequestId,
            role: 'user' as const,
            text: 'How am I today?',
            createdAt: '2026-08-03T12:00:00.000Z',
          },
          {
            id: 'assistant-refresh-response',
            role: 'assistant' as const,
            text: 'Your refreshed answer is ready.',
            createdAt: '2026-08-03T12:00:01.000Z',
            evidence: [],
          },
        ],
      };
      sessionStorage.setItem(
        'quantified-self.assistant.pending-request-id',
        JSON.stringify({
          storageVersion: 2,
          uid: 'assistant-user',
          requestId: pendingRequestId,
          message: 'How am I today?',
          timeZone: 'Europe/Helsinki',
          submittedAtMs: Date.now(),
        }),
      );
      assistantService.getConversationState.mockReset()
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId,
        })
        .mockResolvedValueOnce({
          conversation: completedConversation,
          pendingRequestId: null,
        });

      await component.ngOnInit();
      fixture.detectChanges();

      expect(component.sending()).toBe(true);
      expect(component.messages().at(-1)).toMatchObject({
        id: pendingRequestId,
        role: 'user',
        text: 'How am I today?',
      });
      expect(fixture.nativeElement.textContent).toContain(
        'Checking the relevant Quantified Self data',
      );
      expect(fixture.nativeElement.textContent).toContain('How am I today?');

      await vi.advanceTimersByTimeAsync(2_000);
      fixture.detectChanges();

      expect(component.sending()).toBe(false);
      expect(component.conversation()).toEqual(completedConversation);
      expect(component.errorMessage()).toBeNull();
      expect(fixture.nativeElement.textContent).toContain('Your refreshed answer is ready.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('resubmits and renders a stored question when refresh beats server registration', async () => {
    const pendingRequestId = 'assistant-request-cancelled-before-registration';
    const submittedAtMs = Date.now();
    let resolveSend: ((response: AssistantChatResponse) => void) | undefined;
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: null,
      pendingRequestId: null,
    });
    assistantService.sendMessage.mockReset().mockReturnValueOnce(new Promise(
      resolve => {
        resolveSend = resolve;
      },
    ));
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'How has my sleep changed?',
        timeZone: 'Europe/Helsinki',
        submittedAtMs,
      }),
    );

    await component.ngOnInit();
    fixture.detectChanges();

    expect(assistantService.sendMessage).toHaveBeenCalledWith({
      requestId: pendingRequestId,
      message: 'How has my sleep changed?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
    });
    expect(component.sending()).toBe(true);
    expect(component.messages().at(-1)).toMatchObject({
      id: pendingRequestId,
      role: 'user',
      text: 'How has my sleep changed?',
    });
    expect(fixture.nativeElement.textContent).toContain('How has my sleep changed?');
    expect(JSON.parse(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    ) || '{}')).toMatchObject({ submittedAtMs });

    resolveSend?.({
      ...chatResponse,
      conversation: {
        ...chatResponse.conversation,
        messages: [
          {
            ...chatResponse.conversation.messages[0],
            id: pendingRequestId,
            text: 'How has my sleep changed?',
          },
          chatResponse.conversation.messages[1],
        ],
      },
    });
    await vi.waitFor(() => expect(component.sending()).toBe(false));

    expect(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    )).toBeNull();
  });

  it('polls the original turn without a conflict when a resumed request loses registration', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-original-won-registration';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      const completedConversation = {
        ...chatResponse.conversation,
        messages: [
          {
            id: pendingRequestId,
            role: 'user' as const,
            text: 'How has my sleep changed?',
            createdAt: '2026-08-03T12:00:00.000Z',
          },
          chatResponse.conversation.messages[1],
        ],
      };
      assistantService.sendMessage.mockReset().mockResolvedValueOnce({
        ...chatResponse,
        conversation: pendingConversation,
        pendingRequestId,
      });
      assistantService.getConversationState.mockReset()
        .mockResolvedValueOnce({
          conversation: null,
          pendingRequestId: null,
        })
        .mockResolvedValueOnce({
          conversation: completedConversation,
          pendingRequestId: null,
        });
      sessionStorage.setItem(
        'quantified-self.assistant.pending-request-id',
        JSON.stringify({
          storageVersion: 2,
          uid: 'assistant-user',
          requestId: pendingRequestId,
          message: 'How has my sleep changed?',
          timeZone: 'Europe/Helsinki',
          submittedAtMs: Date.now(),
        }),
      );

      await component.ngOnInit();

      expect(component.sending()).toBe(true);
      expect(component.errorMessage()).toBeNull();
      expect(component.messages().at(-1)?.text).toBe('How has my sleep changed?');
      expect(assistantService.sendMessage).toHaveBeenCalledWith({
        requestId: pendingRequestId,
        message: 'How has my sleep changed?',
        timeZone: 'Europe/Helsinki',
        locationAccess: 'coordinate_free',
      });
      expect(assistantService.getConversationState).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(2_000);

      expect(component.sending()).toBe(false);
      expect(component.conversation()).toEqual(completedConversation);
      expect(component.errorMessage()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resumes a first request after it created an empty conversation generation', async () => {
    const pendingRequestId = 'assistant-request-created-empty-conversation';
    const createdConversation = {
      ...chatResponse.conversation,
      messages: [],
    };
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: createdConversation,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'How has my recovery changed?',
        timeZone: 'Europe/Helsinki',
        submittedAtMs: Date.now(),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).toHaveBeenCalledWith({
      requestId: pendingRequestId,
      message: 'How has my recovery changed?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
      conversationId: createdConversation.conversationId,
    });
  });

  it('does not move a first request into a populated conversation generation', async () => {
    const pendingRequestId = 'assistant-request-before-generation-change';
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'Keep this question safe',
        timeZone: 'Europe/Helsinki',
        submittedAtMs: Date.now(),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('Keep this question safe');
    expect(component.errorMessage()).toContain('could not be resumed');
  });

  it('resumes a follow-up request only in its matching conversation generation', async () => {
    const pendingRequestId = 'assistant-follow-up-matching-generation';
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'What contributed to that?',
        timeZone: 'Europe/Helsinki',
        conversationId: chatResponse.conversation.conversationId,
        submittedAtMs: Date.now(),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).toHaveBeenCalledWith({
      requestId: pendingRequestId,
      message: 'What contributed to that?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
      conversationId: chatResponse.conversation.conversationId,
    });
  });

  it('does not resend a follow-up request after its conversation generation changed', async () => {
    const pendingRequestId = 'assistant-follow-up-changed-generation';
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'Do not cross the reset',
        timeZone: 'Europe/Helsinki',
        conversationId: 'replaced-conversation-generation',
        submittedAtMs: Date.now(),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('Do not cross the reset');
    expect(component.errorMessage()).toContain('could not be resumed');
  });

  it('discards a pending question created by a different signed-in account', async () => {
    const pendingRequestId = 'assistant-request-from-previous-account';
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: null,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'previous-account',
        requestId: pendingRequestId,
        message: 'A private question from the previous account',
        timeZone: 'Europe/Helsinki',
        submittedAtMs: Date.now(),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('');
    expect(fixture.nativeElement.textContent).not.toContain(
      'A private question from the previous account',
    );
    expect(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    )).toBeNull();
  });

  it('discards initialization results when the signed-in account changes mid-load', async () => {
    const pendingRequestId = 'assistant-request-during-account-switch';
    let resolveConversationState: ((value: {
      conversation: typeof chatResponse.conversation;
      pendingRequestId: null;
    }) => void) | undefined;
    assistantService.getConversationState.mockReset().mockReturnValueOnce(new Promise(
      resolve => {
        resolveConversationState = resolve;
      },
    ));
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'Do not show this after switching accounts',
        timeZone: 'Europe/Helsinki',
        submittedAtMs: Date.now(),
      }),
    );

    const initialization = component.ngOnInit();
    auth.currentUser = { uid: 'replacement-user' };
    resolveConversationState?.({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    await initialization;

    expect(component.conversation()).toBeNull();
    expect(component.quota()).toBeNull();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('');
    expect(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    )).toBeNull();
  });

  it('persists a bounded resumable request only while its result is ambiguous', async () => {
    let resolveSend: ((response: AssistantChatResponse) => void) | undefined;
    assistantService.sendMessage.mockReset().mockReturnValueOnce(new Promise(
      resolve => {
        resolveSend = resolve;
      },
    ));
    component.promptControl.setValue('How am I today?');

    const sendPromise = component.sendMessage();
    const storedRequest = JSON.parse(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    ) || '{}') as Record<string, unknown>;

    expect(storedRequest).toMatchObject({
      storageVersion: 2,
      uid: 'assistant-user',
      requestId: expect.stringMatching(/^[A-Za-z0-9_-]{16,120}$/),
      message: 'How am I today?',
      timeZone: expect.any(String),
      locationAccess: 'coordinate_free',
      submittedAtMs: expect.any(Number),
    });

    resolveSend?.(chatResponse);
    await sendPromise;

    expect(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    )).toBeNull();
  });

  it('does not automatically resend a stale stored question', async () => {
    const pendingRequestId = 'assistant-request-stale-before-registration';
    assistantService.getConversationState.mockReset().mockResolvedValueOnce({
      conversation: null,
      pendingRequestId: null,
    });
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      JSON.stringify({
        storageVersion: 2,
        uid: 'assistant-user',
        requestId: pendingRequestId,
        message: 'How was my old week?',
        timeZone: 'Europe/Helsinki',
        submittedAtMs: Date.now() - (5 * 60 * 1_000),
      }),
    );

    await component.ngOnInit();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('How was my old week?');
    expect(component.errorMessage()).toBe(
      'Your previous question could not be resumed. It is ready for you to send again.',
    );
    expect(sessionStorage.getItem(
      'quantified-self.assistant.pending-request-id',
    )).toBeNull();
  });

  it('clears a remembered request with a malformed measurement permission instead of retaining it for retries', () => {
    sessionStorage.setItem('quantified-self.assistant.pending-request-id', JSON.stringify({
      storageVersion: 2,
      uid: 'assistant-user',
      requestId: 'assistant-invalid-measurement-permission',
      message: 'Log my weight as 80 kg.',
      timeZone: 'Europe/Helsinki',
      submittedAtMs: Date.now(),
      measurementChangesEnabled: 'true',
    }));

    expect((component as unknown as { readRememberedPendingRequest(): unknown }).readRememberedPendingRequest()).toBeNull();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
  });

  it('survives a refresh that reaches the server before the pending turn is registered', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-registration-race';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      const completedConversation = {
        ...pendingConversation,
        messages: [
          {
            id: pendingRequestId,
            role: 'user' as const,
            text: 'How am I today?',
            createdAt: '2026-08-03T12:00:00.000Z',
          },
          {
            id: 'assistant-registration-race-response',
            role: 'assistant' as const,
            text: 'The interrupted answer is ready.',
            createdAt: '2026-08-03T12:00:01.000Z',
            evidence: [],
          },
        ],
      };
      sessionStorage.setItem(
        'quantified-self.assistant.pending-request-id',
        pendingRequestId,
      );
      assistantService.getConversationState.mockReset()
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId: null,
        })
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId,
        })
        .mockResolvedValueOnce({
          conversation: completedConversation,
          pendingRequestId: null,
        });

      await component.ngOnInit();
      expect(component.sending()).toBe(true);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(component.sending()).toBe(true);
      expect(component.errorMessage()).toBeNull();

      await vi.advanceTimersByTimeAsync(3_000);

      expect(component.sending()).toBe(false);
      expect(component.conversation()).toEqual(completedConversation);
      expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed initial state read for a remembered in-flight request', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-initial-read-retry';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      const completedConversation = {
        ...pendingConversation,
        messages: [
          {
            id: pendingRequestId,
            role: 'user' as const,
            text: 'How am I today?',
            createdAt: '2026-08-03T12:00:00.000Z',
          },
          {
            id: 'assistant-initial-read-retry-response',
            role: 'assistant' as const,
            text: 'The recovered answer is ready.',
            createdAt: '2026-08-03T12:00:01.000Z',
            evidence: [],
          },
        ],
      };
      sessionStorage.setItem(
        'quantified-self.assistant.pending-request-id',
        pendingRequestId,
      );
      assistantService.getConversationState.mockReset()
        .mockRejectedValueOnce(new Error('temporary state read failure'))
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId,
        })
        .mockResolvedValueOnce({
          conversation: completedConversation,
          pendingRequestId: null,
        });

      await component.ngOnInit();

      expect(component.sending()).toBe(true);
      expect(component.errorMessage()).toBeNull();

      await vi.advanceTimersByTimeAsync(5_000);

      expect(component.sending()).toBe(false);
      expect(component.conversation()).toEqual(completedConversation);
      expect(component.errorMessage()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off pending-turn polling while keeping it bounded', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-progressive-polling';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      assistantService.getConversationState.mockReset().mockResolvedValue({
        conversation: pendingConversation,
        pendingRequestId,
      });

      await component.ngOnInit();
      await vi.advanceTimersByTimeAsync(20_000);

      // Initial load, then polls after 2s, 3s, 4.5s, 5s, and 5s.
      expect(assistantService.getConversationState).toHaveBeenCalledTimes(6);
      expect(component.sending()).toBe(true);
    } finally {
      component.ngOnDestroy();
      vi.useRealTimers();
    }
  });

  it('restores the exact question when the server ends a turn without an answer', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-generation-failed';
      const pendingConversation = {
        ...chatResponse.conversation,
        messages: [],
      };
      sessionStorage.setItem(
        'quantified-self.assistant.pending-request-id',
        JSON.stringify({
          storageVersion: 2,
          uid: 'assistant-user',
          requestId: pendingRequestId,
          message: 'How has my sleep changed?',
          timeZone: 'Europe/Helsinki',
          submittedAtMs: Date.now(),
        }),
      );
      assistantService.getConversationState.mockReset()
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId,
        })
        .mockResolvedValueOnce({
          conversation: pendingConversation,
          pendingRequestId: null,
        });

      await component.ngOnInit();
      expect(component.messages().at(-1)?.text).toBe('How has my sleep changed?');

      await vi.advanceTimersByTimeAsync(2_000);

      expect(component.sending()).toBe(false);
      expect(component.promptControl.value).toBe('How has my sleep changed?');
      expect(component.errorMessage()).toBe(
        'The Assistant could not answer this question. It is ready below to send again.',
      );
      expect(component.errorMessage()).not.toContain('previous Assistant request');
      expect(sessionStorage.getItem(
        'quantified-self.assistant.pending-request-id',
      )).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops pending-turn polling when the state read fails permanently', async () => {
    vi.useFakeTimers();
    try {
      const pendingRequestId = 'assistant-request-permanent-read-failure';
      assistantService.getConversationState.mockReset()
        .mockResolvedValueOnce({
          conversation: null,
          pendingRequestId,
        })
        .mockRejectedValueOnce(new AssistantError(
          'UNAUTHENTICATED',
          'Authentication required.',
        ));
      assistantService.getErrorMessage.mockReturnValueOnce(
        'Sign in before using the Assistant.',
      );

      await component.ngOnInit();
      await vi.advanceTimersByTimeAsync(2_000);

      expect(component.sending()).toBe(false);
      expect(component.errorMessage()).toBe('Sign in before using the Assistant.');
      expect(assistantService.getConversationState).toHaveBeenCalledTimes(2);
      expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks the composer and offers retry after an initial state failure', async () => {
    const pendingRequestId = 'assistant-request-initial-permanent-failure';
    sessionStorage.setItem(
      'quantified-self.assistant.pending-request-id',
      pendingRequestId,
    );
    assistantService.getConversationState.mockReset().mockRejectedValueOnce(
      new AssistantError('PERMISSION_DENIED', 'Assistant access denied.'),
    );
    assistantService.getErrorMessage.mockReturnValueOnce(
      'The Assistant is unavailable for this account.',
    );

    await component.ngOnInit();
    fixture.detectChanges();

    expect(component.sending()).toBe(false);
    expect(component.errorMessage()).toBeNull();
    expect(component.conversationLoadError()).toBe(
      'The Assistant is unavailable for this account.',
    );
    expect(assistantService.getConversationState).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('quantified-self.assistant.pending-request-id')).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-load-error')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('Conversation unavailable');
    expect(fixture.nativeElement.querySelector('.composer-shell')).toBeNull();
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    component.promptControl.setValue('This must not send');

    await component.sendMessage();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();

    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: null,
      pendingRequestId: null,
    });

    await component.retryConversationLoad();
    fixture.detectChanges();

    expect(component.conversationLoadError()).toBeNull();
    expect(fixture.nativeElement.querySelector('.assistant-load-error')).toBeNull();
    expect(fixture.nativeElement.querySelector('.composer-shell')).toBeTruthy();
  });

  it('opens the explore sheet and inserts a selected example', () => {
    const routeExample = ASSISTANT_PROMPT_EXAMPLES.find(example => (
      example.id === 'saved-cycling-routes'
    ));
    if (!routeExample) {
      throw new Error('Expected the saved-route prompt example.');
    }
    const componentBottomSheet = (component as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;
    const openSpy = vi.spyOn(componentBottomSheet, 'open').mockReturnValue({
      afterDismissed: () => of({ kind: 'prompt', prompt: routeExample.prompt }),
    } as never);

    component.openExploreSheet();

    expect(openSpy).toHaveBeenCalledWith(AssistantExploreBottomSheetComponent, {
      data: {
        conversationId: null,
        trainingThresholdsEnabled: false,
        locationAccess: 'coordinate_free',
        timelineNotesEnabled: false,
        activityTagChangesEnabled: false,
        timelineNoteChangesEnabled: false,
        measurementChangesEnabled: true,
        reflectionChangesEnabled: true,
        trainingPlansEnabled: false,
        trainingPlanChangesEnabled: false,
        trainingDeliveryEnabled: false,
      },
    });
    expect(component.promptControl.value).toBe(routeExample.prompt);
    openSpy.mockRestore();
  });
  it('keeps threshold access independent, defaults it off and removes it on New chat', async () => {
    await component.ngOnInit(); expect(component.trainingThresholdsEnabled()).toBe(false);
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({
      afterDismissed: () => of({ kind: 'training_thresholds', enabled: true }),
    } as never);
    component.openExploreSheet(); await fixture.whenStable();
    expect(component.trainingThresholdsEnabled()).toBe(true);
    expect(component.trainingPlanChangesEnabled()).toBe(false);
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith('coordinate_free', false, null,
      false, false, false, false, false, true, true, true);
    await component.resetConversation();
    expect(component.trainingThresholdsEnabled()).toBe(false);
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith('coordinate_free', false,
      expect.any(String), false, false, false, false, false, true, true, false);
    open.mockRestore();
  });
  it('defaults manual measurements on only for fresh chats and resets it on New chat', async () => {
    await component.ngOnInit();
    expect(component.measurementChangesEnabled()).toBe(true);
    assistantService.getConversationState.mockResolvedValueOnce({ conversation: chatResponse.conversation, pendingRequestId: null });
    await component.ngOnInit();
    expect(component.measurementChangesEnabled()).toBe(false);
    await component.resetConversation();
    expect(component.measurementChangesEnabled()).toBe(true);
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith('coordinate_free', false, chatResponse.conversation.conversationId,
      false, false, false, false, false, true, true, false);
  });

  it('changes manual-entry access independently in a fresh chat, preserving other choices', async () => {
    await component.ngOnInit();
    component.timelineNotesEnabled.set(true);
    component.trainingPlansEnabled.set(true);
    component.promptControl.setValue('Keep my draft');
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => of({ kind: 'measurement_changes', enabled: false }) } as never);
    component.openExploreSheet();
    await fixture.whenStable();
    expect(component.measurementChangesEnabled()).toBe(false);
    expect(component.timelineNotesEnabled()).toBe(true);
    expect(component.trainingPlansEnabled()).toBe(true);
    expect(component.promptControl.value).toBe('Keep my draft');
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith('coordinate_free', true, null, true, false, false, false, false, false, true, false);
    open.mockRestore();
  });

  it('starts reflection access on, allows disabling it independently, and restores it on New chat', async () => {
    await component.ngOnInit();
    expect(component.reflectionChangesEnabled()).toBe(true);
    component.timelineNotesEnabled.set(true);
    component.promptControl.setValue('Keep my draft');
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({
      afterDismissed: () => of({ kind: 'reflection_changes', enabled: false }),
    } as never);
    component.openExploreSheet(); await fixture.whenStable();
    expect(component.reflectionChangesEnabled()).toBe(false);
    expect(component.timelineNotesEnabled()).toBe(true);
    expect(component.promptControl.value).toBe('Keep my draft');
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith(
      'coordinate_free', true, null, false, false, false, false, false, true, false, false);
    component.openExploreSheet();
    expect(assistantService.resetConversation).toHaveBeenCalledTimes(1);
    await component.resetConversation();
    expect(component.reflectionChangesEnabled()).toBe(true);
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith(
      'coordinate_free', false, chatResponse.conversation.conversationId, false, false, false, false, false, true, true, false);
    open.mockRestore();
  });

  it.each([undefined, false, true])('preserves a saved reflection choice %s when loading an existing chat', async enabled => {
    assistantService.getConversationState.mockResolvedValueOnce({ conversation: chatResponse.conversation,
      pendingRequestId: null, reflectionChangesEnabled: enabled });
    await component.ngOnInit();
    expect(component.reflectionChangesEnabled()).toBe(enabled === true);
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
  });

  it.each([undefined, false, true])('preserves a remembered first request reflection choice %s', async enabled => {
    const requestId = 'reflection-remembered-first-request';
    sessionStorage.setItem('quantified-self.assistant.pending-request-id', JSON.stringify({
      storageVersion: 2, uid: 'assistant-user', requestId, message: 'How did my run feel?',
      timeZone: 'Europe/Helsinki', submittedAtMs: Date.now(), measurementChangesEnabled: true,
      ...(enabled === undefined ? {} : { reflectionChangesEnabled: enabled }),
    }));
    await component.ngOnInit(); await fixture.whenStable();
    expect(component.reflectionChangesEnabled()).toBe(enabled === true);
    expect(assistantService.sendMessage).toHaveBeenCalledOnce();
    const request = assistantService.sendMessage.mock.calls[0][0];
    expect(request.requestId).toBe(requestId);
    expect(request.reflectionChangesEnabled === true).toBe(enabled === true);
  });

  it.each([undefined, false])('keeps a failed first request reflection choice %s off when no server chat exists', async enabled => {
    const requestId = 'reflection-remembered-failed-request';
    sessionStorage.setItem('quantified-self.assistant.pending-request-id', JSON.stringify({
      storageVersion: 2, uid: 'assistant-user', requestId, message: 'How did my run feel?',
      timeZone: 'Europe/Helsinki', submittedAtMs: Date.now(), measurementChangesEnabled: true,
      ...(enabled === undefined ? {} : { reflectionChangesEnabled: enabled }),
    }));
    assistantService.sendMessage.mockRejectedValueOnce(new Error('offline'));
    await component.ngOnInit(); await fixture.whenStable();
    expect(component.reflectionChangesEnabled()).toBe(false);
    await component.sendMessage();
    const requests = assistantService.sendMessage.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.requestId).toBe(requestId);
      expect(request.reflectionChangesEnabled).not.toBe(true);
    }
  });

  it('starts a fresh chat when precise activity locations are enabled', async () => {
    component.promptControl.setValue('Where was my biggest MTB jump?');
    const componentBottomSheet = (component as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;
    const openSpy = vi.spyOn(componentBottomSheet, 'open').mockReturnValue({
      afterDismissed: () => of({
        kind: 'location_access',
        locationAccess: 'precise_activity',
      }),
    } as never);

    component.openExploreSheet();
    await vi.waitFor(() => {
      expect(assistantService.resetConversation).toHaveBeenCalledWith(
        'precise_activity',
        false,
        null, false, false, false, false, false, true, true, false);
    });
    fixture.detectChanges();

    expect(component.locationAccess()).toBe('precise_activity');
    expect(component.promptControl.value).toBe('Where was my biggest MTB jump?');
    expect(fixture.nativeElement.textContent).toContain('Precise locations on');
    openSpy.mockRestore();
  });

  it('cancels native form navigation before sending', async () => {
    component.promptControl.setValue('How am I today?');
    fixture.detectChanges();
    const submitEvent = new SubmitEvent('submit', {
      bubbles: true,
      cancelable: true,
    });
    const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;

    const dispatchResult = form.dispatchEvent(submitEvent);
    await fixture.whenStable();

    expect(dispatchResult).toBe(false);
    expect(submitEvent.defaultPrevented).toBe(true);
    expect(assistantService.sendMessage).toHaveBeenCalledOnce();
  });

  it('does not auto-scroll an empty initial conversation', async () => {
    const scrollSpy = vi.spyOn(
      component as unknown as { scrollToConversationEnd: () => void },
      'scrollToConversationEnd',
    );
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: null,
      pendingRequestId: null,
    });

    await component.ngOnInit();

    expect(scrollSpy).not.toHaveBeenCalled();

    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    await component.ngOnInit();

    expect(scrollSpy).toHaveBeenCalledOnce();
  });

  it('returns an empty first-turn failure to the page start', async () => {
    const scrollEndSpy = vi.spyOn(
      component as unknown as { scrollToConversationEnd: () => void },
      'scrollToConversationEnd',
    );
    const scrollStartSpy = vi.spyOn(
      component as unknown as { scrollToPageStart: () => void },
      'scrollToPageStart',
    );
    assistantService.sendMessage.mockRejectedValueOnce(new Error('model unavailable'));
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(scrollEndSpy).not.toHaveBeenCalled();
    expect(scrollStartSpy).toHaveBeenCalledOnce();
  });

  it('overlays a send error above the composer without resizing the dock', () => {
    component.errorMessage.set('Something went wrong while preparing the answer.');
    fixture.detectChanges();
    const dock = fixture.nativeElement.querySelector('.assistant-composer-dock') as HTMLElement;
    const composer = fixture.nativeElement.querySelector('.composer-shell') as HTMLElement;
    const error = fixture.nativeElement.querySelector('.assistant-error') as HTMLElement;
    const dismiss = error.querySelector('button') as HTMLButtonElement;

    expect(error).toBeTruthy();
    expect(error.parentElement).toBe(dock);
    expect(error.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss Assistant error');

    const styles = readFileSync(resolve(
      process.cwd(),
      'src/app/components/assistant/assistant-page.component.scss',
    ), 'utf8');
    expect(styles).toMatch(
      /\.assistant-composer-dock\s*{[^}]*position:\s*relative;/s,
    );
    expect(styles).toMatch(
      /\.assistant-error\s*{[^}]*position:\s*absolute;[^}]*bottom:\s*calc\(100% \+ 8px\);/s,
    );
  });

  it('sends a starter prompt and renders the grounded response evidence', async () => {
    component.useStarterPrompt("Give me today's sleep, readiness, and Training report.");
    await component.sendMessage();
    fixture.detectChanges();

    expect(assistantService.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: "Give me today's sleep, readiness, and Training report.",
      requestId: expect.stringMatching(/^[A-Za-z0-9_-]{16,120}$/),
    }));
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Your readiness is 72 today.');
    expect(text).toContain('Data used');
    expect(fixture.nativeElement.querySelector('.evidence-count')?.textContent.trim()).toBe('1');
    expect(text).toContain('Get daily report');
    const evidenceCard = fixture.nativeElement.querySelector('.evidence-item') as HTMLElement;
    expect(evidenceCard.tagName).toBe('MAT-CARD');
    expect(evidenceCard.querySelector('.evidence-source-copy strong')?.textContent)
      .toContain('Get daily report');
    expect(evidenceCard.querySelector('.evidence-source-copy > span')?.textContent)
      .toContain('Grounded in Get daily report.');
    expect(text).toContain('19 of 20 remaining');
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(hapticsService.success).toHaveBeenCalledOnce();
  });

  it('starts a new server-owned conversation', async () => {
    component.conversation.set(chatResponse.conversation);
    component.locationAccess.set('precise_activity');
    component.timelineNotesEnabled.set(true);
    component.trainingPlansEnabled.set(true);

    await component.resetConversation();

    expect(assistantService.resetConversation).toHaveBeenCalledWith(
      'coordinate_free', false, 'conversation-1', false, false, false, false, false, true, true, false);
    expect(component.messages()).toEqual([]);
    expect(component.locationAccess()).toBe('coordinate_free');
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.trainingPlansEnabled()).toBe(false);
  });

  it('keeps enabled Training access visible without reopening the access panel', () => {
    component.trainingPlansEnabled.set(true);
    fixture.detectChanges();

    const explore = fixture.nativeElement.querySelector('.assistant-explore-trigger') as HTMLElement;
    expect(explore.textContent).toContain('Training read on');
    expect(explore.querySelector('.assistant-training-status mat-icon')?.textContent).toContain('event_note');

    component.trainingDeliveryEnabled.set(true);
    fixture.detectChanges();
    expect(explore.textContent).toContain('Training read + 1 change');
  });

  it('keeps enabled tag and note access visible without reopening the access panel', () => {
    component.activityTagChangesEnabled.set(true);
    component.timelineNotesEnabled.set(true);
    component.timelineNoteChangesEnabled.set(true);
    fixture.detectChanges();

    const explore = fixture.nativeElement.querySelector('.assistant-explore-trigger') as HTMLElement;
    expect(explore.textContent).toContain('Tag changes · Notes read/change');
    expect(explore.querySelector('.assistant-content-status mat-icon')?.textContent).toContain('edit_note');
  });

  it('changes Training consent independently, preserving notes, locations, drafts and single-owner haptics', async () => {
    component.locationAccess.set('precise_activity'); component.timelineNotesEnabled.set(true);
    component.promptControl.setValue('What is planned next week?');
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => of({ kind: 'training_plans', enabled: true }) } as never);
    component.openExploreSheet(); await vi.waitFor(() => expect(component.trainingPlansEnabled()).toBe(true));
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith(
      'precise_activity', true, null, true, false, false, false, false, true, true, false);
    expect(component.timelineNotesEnabled()).toBe(true); expect(component.locationAccess()).toBe('precise_activity');
    expect(component.promptControl.value).toBe('What is planned next week?');
    expect(hapticsService.selection).toHaveBeenCalledTimes(1); expect(hapticsService.success).toHaveBeenCalledTimes(1);
    component.openExploreSheet(); expect(assistantService.resetConversation).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('changes notes in a fresh chat without changing locations, preserves drafts and owns haptics once', async () => {
    component.locationAccess.set('precise_activity');
    component.promptControl.setValue('Compare sleep and my notes.');
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({
      afterDismissed: () => of({ kind: 'timeline_notes', enabled: true }),
    } as never);
    component.openExploreSheet();
    await vi.waitFor(() => expect(component.timelineNotesEnabled()).toBe(true));
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith(
      'precise_activity', true, null, false, false, false, false, false, true, true, false);
    expect(component.locationAccess()).toBe('precise_activity');
    expect(component.promptControl.value).toBe('Compare sleep and my notes.');
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    expect(hapticsService.success).toHaveBeenCalledTimes(1);
    component.openExploreSheet();
    expect(assistantService.resetConversation).toHaveBeenCalledTimes(1);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    open.mockReturnValue({ afterDismissed: () => of({ kind: 'location_access', locationAccess: 'coordinate_free' }) } as never);
    component.openExploreSheet();
    await vi.waitFor(() => expect(component.locationAccess()).toBe('coordinate_free'));
    expect(component.timelineNotesEnabled()).toBe(true);
    expect(assistantService.resetConversation).toHaveBeenLastCalledWith(
      'coordinate_free', true, 'conversation-1', false, false, false, false, false, true, true, false);
    open.mockRestore();
  });

  it('does not change notes consent after a failed reset', async () => {
    assistantService.resetConversation.mockRejectedValueOnce(new Error('Unavailable'));
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => of({ kind: 'timeline_notes', enabled: true }) } as never);
    component.promptControl.setValue('Keep my draft');
    component.openExploreSheet();
    await vi.waitFor(() => expect(component.errorMessage()).toBe('Friendly conversation error'));
    expect(assistantService.getConversationUpdateErrorMessage).toHaveBeenCalledOnce();
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.promptControl.value).toBe('Keep my draft');
    expect(hapticsService.error).toHaveBeenCalledTimes(1);
    expect(hapticsService.success).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('refreshes stale consent without retrying a reset or losing the draft', async () => {
    component.conversation.set(chatResponse.conversation);
    component.timelineNotesEnabled.set(true);
    component.promptControl.setValue('Keep my draft');
    assistantService.resetConversation.mockRejectedValueOnce(new AssistantError('CONVERSATION_CHANGED', 'Changed'));
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: { ...chatResponse.conversation, conversationId: 'new-chat', messages: [] },
      locationAccess: 'coordinate_free', timelineNotesEnabled: false, pendingRequestId: null,
    });
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({
      afterDismissed: () => of({ kind: 'location_access', locationAccess: 'precise_activity' }),
    } as never);
    component.openExploreSheet();
    await vi.waitFor(() => expect(component.resetting()).toBe(false));
    expect(assistantService.resetConversation).toHaveBeenCalledExactlyOnceWith(
      'precise_activity', true, 'conversation-1', false, false, false, false, false, true, true, false);
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.reflectionChangesEnabled()).toBe(false);
    expect(component.locationAccess()).toBe('coordinate_free');
    expect(component.conversation()?.conversationId).toBe('new-chat');
    expect(component.promptControl.value).toBe('Keep my draft');
    expect(hapticsService.success).not.toHaveBeenCalled();
    expect(hapticsService.error).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('blocks keyboard and button submission while a notes permission change is pending', async () => {
    let finish!: (value: typeof chatResponse.conversation) => void;
    assistantService.resetConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => of({ kind: 'timeline_notes', enabled: true }) } as never);
    component.promptControl.setValue('Read my notes');
    component.openExploreSheet();
    fixture.detectChanges();
    const disabled = fixture.nativeElement.querySelector('button[type="submit"]').disabled;
    const readonly = fixture.nativeElement.querySelector('textarea').readOnly;
    component.handleComposerKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    const sends = assistantService.sendMessage.mock.calls.length;
    finish({ ...chatResponse.conversation, messages: [] });
    await fixture.whenStable();
    expect(disabled).toBe(true);
    expect(readonly).toBe(true);
    expect(sends).toBe(0);
    expect(component.promptControl.value).toBe('Read my notes');
    expect(component.timelineNotesEnabled()).toBe(true);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('ignores a permission-sheet result opened for a previous account', async () => {
    const dismissed = new Subject<{ kind: 'timeline_notes'; enabled: boolean }>();
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => dismissed } as never);
    component.openExploreSheet();
    auth.currentUser = { uid: 'another-account' };
    await component.ngOnInit();
    dismissed.next({ kind: 'timeline_notes', enabled: true });
    dismissed.complete();
    await fixture.whenStable();
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(hapticsService.selection).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('ignores a permission-sheet result after the same account loads a new chat generation', async () => {
    const dismissed = new Subject<{ kind: 'timeline_notes'; enabled: boolean }>();
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => dismissed } as never);
    component.conversation.set(chatResponse.conversation);
    component.openExploreSheet();
    component.conversation.set({ ...chatResponse.conversation, conversationId: 'replacement-chat', messages: [] });
    dismissed.next({ kind: 'timeline_notes', enabled: true });
    dismissed.complete();
    await fixture.whenStable();
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(hapticsService.selection).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('clears the previous account view instead of sending its draft after an account switch', async () => {
    component.conversation.set(chatResponse.conversation);
    component.timelineNotesEnabled.set(true);
    component.promptControl.setValue('Old private note question');
    auth.currentUser = { uid: 'another-account' };
    await component.sendMessage();
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.messages()).toEqual([]);
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.promptControl.value).toBe('');
    expect(component.sending()).toBe(false);
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('does not resume a saved notes-enabled request in a notes-disabled chat', async () => {
    assistantService.getConversationState.mockResolvedValueOnce({ conversation: chatResponse.conversation,
      pendingRequestId: null, locationAccess: 'coordinate_free', timelineNotesEnabled: false });
    sessionStorage.setItem('quantified-self.assistant.pending-request-id', JSON.stringify({ storageVersion: 2,
      uid: 'assistant-user', requestId: 'notes-request-00001', message: 'Read my private notes', timeZone: 'UTC',
      locationAccess: 'coordinate_free', timelineNotesEnabled: true, submittedAtMs: Date.now(),
      conversationId: chatResponse.conversation.conversationId }));
    await component.ngOnInit();
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('Read my private notes');
  });

  it('preserves a notes-enabled retry until the server confirms its permission and generation', async () => {
    const remembered = { storageVersion: 2, uid: 'assistant-user', requestId: 'notes-retry-00001',
      message: 'Read my private notes', timeZone: 'UTC', locationAccess: 'coordinate_free',
      timelineNotesEnabled: true, submittedAtMs: Date.now(), conversationId: chatResponse.conversation.conversationId };
    sessionStorage.setItem('quantified-self.assistant.pending-request-id', JSON.stringify(remembered));
    assistantService.getConversationState.mockRejectedValueOnce(new Error('offline'));
    await component.ngOnInit();
    expect(component.conversationLoadError()).toBe('Friendly error');
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem('quantified-self.assistant.pending-request-id')!)).toEqual(remembered);
    assistantService.getConversationState.mockResolvedValueOnce({ conversation: chatResponse.conversation,
      pendingRequestId: null, locationAccess: 'coordinate_free', timelineNotesEnabled: true });
    await component.retryConversationLoad();
    await fixture.whenStable();
    expect(assistantService.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      requestId: remembered.requestId, timelineNotesEnabled: true, conversationId: remembered.conversationId,
    }));
  });

  it.each(['success', 'failure'])('discards an old account send %s without reconciling its question into a new account', async outcome => {
    component.timelineNotesEnabled.set(true);
    component.promptControl.setValue('Private note question');
    let finish!: () => void;
    assistantService.sendMessage.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'success' ? resolve(chatResponse) : reject(new Error('account changed'));
    }));
    const sending = component.sendMessage();
    const readsBefore = assistantService.getConversationState.mock.calls.length;
    auth.currentUser = { uid: 'another-account' };
    finish();
    await sending;
    expect(assistantService.getConversationState).toHaveBeenCalledTimes(readsBefore);
    expect(component.messages()).toEqual([]);
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.promptControl.value).toBe('');
    expect(component.sending()).toBe(false);
  });

  it('does not apply a notes-access reset from a previous account', async () => {
    await component.ngOnInit();
    let finish!: (value: typeof chatResponse.conversation) => void;
    assistantService.resetConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sheet = (component as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    const open = vi.spyOn(sheet, 'open').mockReturnValue({ afterDismissed: () => of({ kind: 'timeline_notes', enabled: true }) } as never);
    component.openExploreSheet();
    auth.currentUser = { uid: 'another-account' };
    finish(chatResponse.conversation);
    await fixture.whenStable();
    expect(component.conversation()).toBeNull();
    expect(component.timelineNotesEnabled()).toBe(false);
    expect(component.resetting()).toBe(false);
    open.mockRestore();
  });

  it('does not clear a newly loaded account when an old send completes', async () => {
    component.promptControl.setValue('Old private question');
    let finish!: (value: AssistantChatResponse) => void;
    assistantService.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sending = component.sendMessage();
    auth.currentUser = { uid: 'another-account' };
    const replacement = { ...chatResponse.conversation, conversationId: 'new-account-conversation', messages: [] };
    assistantService.getConversationState.mockResolvedValueOnce({ conversation: replacement,
      pendingRequestId: null, locationAccess: 'coordinate_free', timelineNotesEnabled: true });
    const loading = component.ngOnInit();
    const oldPendingText = component.pendingUserMessage()?.text;
    await loading;
    finish(chatResponse);
    await sending;
    expect(oldPendingText).toBeUndefined();
    expect(component.conversation()).toEqual(replacement);
    expect(component.timelineNotesEnabled()).toBe(true);
    expect(component.messages()).toEqual([]);
    expect(component.sending()).toBe(false);
  });

  it('does not send after the current Assistant allowance is exhausted', async () => {
    component.quota.set({
      ...chatResponse.quota,
      remainingCount: 0,
      blockedReason: 'limit_reached',
    });
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(component.promptControl.value).toBe('How am I today?');
  });

  it('refreshes an exhausted Pro allowance at the next UTC month without sending a message', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-31T23:59:59Z'));

      const exhausted = {
        ...chatResponse.quota, role: 'pro' as const, limit: 200, successfulRequestCount: 200, remainingCount: 0,
        blockedReason: 'limit_reached' as const, periodStart: '2026-03-01T00:00:00.000Z', periodEnd: '2026-04-01T00:00:00.000Z',
      };

      quotaService.loadQuotaStatus.mockResolvedValueOnce({
        ...exhausted, successfulRequestCount: 0, remainingCount: 200, blockedReason: null,
        periodStart: '2026-04-01T00:00:00.000Z', periodEnd: '2026-05-01T00:00:00.000Z',
      });
      component.quota.set(exhausted);
      fixture.detectChanges();
      expect(component.quotaBlocked()).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      expect(component.quotaText()).toBe('200 of 200 remaining');
      expect(component.quotaBlocked()).toBe(false);
      expect(assistantService.sendMessage).not.toHaveBeenCalled();
      expect(hapticsService.selection).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('retries an already expired quota automatically in a focused tab', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-04-01T00:00:01Z'));

      const expired: AssistantQuotaStatus = {
        ...chatResponse.quota, remainingCount: 0, blockedReason: 'limit_reached',
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...expired, remainingCount: 20, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      quotaService.loadQuotaStatus.mockResolvedValueOnce(expired).mockResolvedValueOnce(renewed);
      component.quota.set(expired);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      expect(component.quotaBlocked()).toBe(true);

      await vi.advanceTimersByTimeAsync(5000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaBlocked()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('backs off repeated stale renewal replies and eventually recovers in a focused tab', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-04-01T00:00:01Z'));

      const expired: AssistantQuotaStatus = {
        ...chatResponse.quota, remainingCount: 0, blockedReason: 'limit_reached',
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...expired, remainingCount: 20, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      quotaService.loadQuotaStatus.mockResolvedValueOnce(expired).mockResolvedValueOnce({ ...expired })
        .mockResolvedValueOnce({ ...expired }).mockResolvedValueOnce(expired)
        .mockResolvedValueOnce(expired).mockResolvedValueOnce(expired).mockResolvedValueOnce(renewed);
      component.quota.set(expired);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 3);
      expect(component.quotaBlocked()).toBe(true);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 4);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 5);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 5);
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 6);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 7);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaBlocked()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('refreshes a late expired initial status without requiring the tab to regain focus', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-04-01T00:00:01Z'));

      const expired: AssistantQuotaStatus = {
        ...chatResponse.quota, remainingCount: 0, blockedReason: 'limit_reached',
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...expired, remainingCount: 20, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      quotaService.loadQuotaStatus.mockResolvedValueOnce(expired).mockResolvedValueOnce(renewed);
      await component.ngOnInit();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaBlocked()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('pauses stale allowance retries while hidden and resumes on visibility', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    try {
      vi.setSystemTime(new Date('2026-04-01T00:00:01Z'));

      const expired: AssistantQuotaStatus = {
        ...chatResponse.quota, remainingCount: 0, blockedReason: 'limit_reached',
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...expired, remainingCount: 20, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      quotaService.loadQuotaStatus.mockResolvedValueOnce(renewed);
      component.quota.set(expired);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls);
      expect(component.quotaBlocked()).toBe(true);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      expect(component.quota()).toEqual(renewed);
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it.each(['focus', 'periodic check'] as const)('checks a grace hold on %s and restores only the server-reported allowance', async trigger => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-31T23:59:59Z'));

      const held: AssistantQuotaStatus = {
        ...chatResponse.quota, role: 'pro', limit: 200, remainingCount: 0,
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
        periodKind: 'grace_hold', resetMode: 'next_successful_payment', blockedReason: 'limit_reached',
      };

      const renewed: AssistantQuotaStatus = {
        ...held, remainingCount: 200, successfulRequestCount: 0, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
        periodKind: 'calendar_month', resetMode: 'date',
      };

      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      quotaService.loadQuotaStatus.mockResolvedValueOnce({ ...held }).mockResolvedValueOnce(renewed);
      component.quota.set(held);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls);
      expect(component.quotaBlocked()).toBe(true);

      if (trigger === 'focus') window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(trigger === 'focus' ? 1 : 59_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      expect(component.quota()).toEqual(held);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaBlocked()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('preserves an exhausted allowance during a failed background read and retries it', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-31T23:59:59Z'));

      const expired: AssistantQuotaStatus = {
        ...chatResponse.quota, remainingCount: 0, blockedReason: 'limit_reached',
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...expired, remainingCount: 20, blockedReason: null,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      quotaService.loadQuotaStatus.mockResolvedValueOnce(null).mockResolvedValueOnce(renewed);
      component.quota.set(expired);
      component.promptControl.setValue('How am I today?');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      expect(component.quota()).toEqual(expired);
      expect(component.quotaPreventsSend()).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaPreventsSend()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('keeps renewed quota when a message reserved in the previous month finishes', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-31T23:59:59Z'));

      const previous = {
        ...chatResponse.quota, role: 'pro' as const, limit: 200, successfulRequestCount: 199, remainingCount: 1,
        periodStart: '2026-03-01T00:00:00.000Z', periodEnd: '2026-04-01T00:00:00.000Z',
      };

      const renewed = {
        ...previous, successfulRequestCount: 0, remainingCount: 200,
        periodStart: '2026-04-01T00:00:00.000Z', periodEnd: '2026-05-01T00:00:00.000Z',
      };

      let finish: (response: AssistantChatResponse) => void;
      assistantService.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      quotaService.loadQuotaStatus.mockResolvedValueOnce(renewed).mockResolvedValueOnce(renewed);
      component.quota.set(previous);
      component.promptControl.setValue('How am I today?');
      fixture.detectChanges();

      const sending = component.sendMessage();
      await vi.advanceTimersByTimeAsync(1000);
      expect(component.quota()).toEqual(renewed);
      finish({ ...chatResponse, quota: { ...previous, successfulRequestCount: 200, remainingCount: 0, blockedReason: 'limit_reached' } });
      await sending;
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaBlocked()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(['failed send', 'Stop', 'recovery'] as const)('keeps a renewed allowance after a delayed %s quota read', async action => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-31T23:59:50Z'));

      const previous: AssistantQuotaStatus = {
        ...chatResponse.quota, role: 'pro', limit: 200, remainingCount: 1,
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...previous, successfulRequestCount: 0, remainingCount: 200,
        periodStart: '2026-04-01T00:00:00Z', periodEnd: '2026-05-01T00:00:00Z',
      };

      if (action === 'recovery') {
        assistantService.getConversationState.mockResolvedValueOnce({ conversation: null, pendingRequestId: 'old-turn' });
        quotaService.loadQuotaStatus.mockResolvedValueOnce(previous);
        await component.ngOnInit();
      } else {
        component.quota.set(previous);
        component.promptControl.setValue('Compare my recent rides');
      }

      fixture.detectChanges();
      let resolveStale!: (quota: AssistantQuotaStatus | null) => void;
      const pendingRead = new Promise<AssistantQuotaStatus | null>(resolve => { resolveStale = resolve; });
      quotaService.loadQuotaStatus.mockReturnValueOnce(pendingRead).mockResolvedValueOnce(renewed);
      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      let operation: Promise<void> | undefined;

      if (action === 'failed send') {
        assistantService.sendMessage.mockRejectedValueOnce(new Error('Network failed'));
        operation = component.sendMessage();
      } else if (action === 'Stop') {
        assistantService.sendMessage.mockReturnValueOnce(new Promise(() => {}));
        void component.sendMessage();
        operation = component.stopResponse();
      }

      await vi.advanceTimersByTimeAsync(2_000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(component.quota()).toEqual(renewed);
      resolveStale(action === 'recovery' ? null : { ...previous, remainingCount: 0, blockedReason: 'limit_reached' });
      await operation;
      await vi.advanceTimersByTimeAsync(1);
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaPreventsSend()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the newer entitlement when an earlier chat settles an overlapping window', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-15T11:59:59Z'));

      const previous: AssistantQuotaStatus = {
        ...chatResponse.quota, role: 'pro', limit: 200, remainingCount: 1,
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-03-15T12:00:00Z',
      };

      const renewed: AssistantQuotaStatus = {
        ...previous, role: 'free', limit: 20, remainingCount: 20, successfulRequestCount: 0,
        periodEnd: '2026-04-01T00:00:00Z',
      };

      let finish!: (response: AssistantChatResponse) => void;
      assistantService.sendMessage.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      quotaService.loadQuotaStatus.mockResolvedValueOnce(renewed).mockResolvedValueOnce(renewed);
      component.quota.set(previous);
      component.promptControl.setValue('How am I today?');
      fixture.detectChanges();
      const sending = component.sendMessage();
      await vi.advanceTimersByTimeAsync(1000);
      expect(component.quota()).toEqual(renewed);
      finish({ ...chatResponse, quota: { ...previous, remainingCount: 0, blockedReason: 'limit_reached' } });
      await sending;
      expect(component.quota()).toEqual(renewed);
      expect(component.quotaPreventsSend()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(['completed', 'pending'] as const)('reconciles a different chat allowance after a %s quota refresh', async state => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-03-15T11:59:59Z'));

      const previous: AssistantQuotaStatus = {
        ...chatResponse.quota, role: 'pro', limit: 200, remainingCount: 1,
        periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-03-15T12:00:00Z',
      };

      const exhausted: AssistantQuotaStatus = {
        ...previous, role: 'free', limit: 20, remainingCount: 0, blockedReason: 'limit_reached',
        periodEnd: '2026-04-01T00:00:00Z',
      };

      const restored: AssistantQuotaStatus = {
        ...previous, remainingCount: 199, periodEnd: '2026-04-01T00:00:00Z',
      };

      let finish!: (response: AssistantChatResponse) => void;
      let finishRenewal!: (quota: AssistantQuotaStatus) => void;
      let finishReconcile!: (quota: AssistantQuotaStatus) => void;
      assistantService.sendMessage.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const renewalRead = new Promise<AssistantQuotaStatus>(resolve => { finishRenewal = resolve; });
      const reconcileRead = new Promise<AssistantQuotaStatus>(resolve => { finishReconcile = resolve; });
      quotaService.loadQuotaStatus.mockReturnValueOnce(renewalRead).mockReturnValueOnce(reconcileRead);
      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      component.quota.set(previous);
      component.promptControl.setValue('How am I today?');
      fixture.detectChanges();
      const sending = component.sendMessage();
      await vi.advanceTimersByTimeAsync(1000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);

      if (state === 'completed') {
        finishRenewal(exhausted);
        await vi.advanceTimersByTimeAsync(1);
        expect(component.quotaBlocked()).toBe(true);
      }

      finish({ ...chatResponse, quota: restored });
      await sending;

      if (state === 'pending') {
        expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
        finishRenewal(exhausted);
      }

      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      expect(component.quota()).toEqual(exhausted);
      finishReconcile(restored);
      await vi.advanceTimersByTimeAsync(1);
      expect(component.quota()).toEqual(restored);
      expect(component.quotaPreventsSend()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('reconciles an entitlement change first reported by a successful chat', async () => {
    const upgraded: AssistantQuotaStatus = {
      ...chatResponse.quota, role: 'pro', limit: 200, remainingCount: 199,
    };

    assistantService.sendMessage.mockResolvedValueOnce({ ...chatResponse, quota: upgraded });
    quotaService.loadQuotaStatus.mockResolvedValueOnce(upgraded);
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();
    await fixture.whenStable();

    expect(component.quota()).toEqual(upgraded);
    expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(2);
    expect(component.quotaPreventsSend()).toBe(false);
  });

  it('retries a failed entitlement reconciliation before the next renewal date', async () => {
    vi.useFakeTimers();

    try {
      const previous = chatResponse.quota;
      const upgraded: AssistantQuotaStatus = { ...previous, role: 'pro', limit: 200, remainingCount: 199 };
      assistantService.sendMessage.mockResolvedValueOnce({ ...chatResponse, quota: upgraded });
      quotaService.loadQuotaStatus.mockResolvedValueOnce(null).mockResolvedValueOnce(upgraded);
      const calls = quotaService.loadQuotaStatus.mock.calls.length;
      component.promptControl.setValue('How am I today?');
      await component.sendMessage();
      await vi.advanceTimersByTimeAsync(1);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 1);
      expect(component.quota()).toEqual(previous);
      await vi.advanceTimersByTimeAsync(5000);
      expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(calls + 2);
      expect(component.quota()).toEqual(upgraded);
    } finally { vi.useRealTimers(); }
  });

  it('keeps whitespace-only prompts invalid', async () => {
    await component.ngOnInit();
    component.promptControl.setValue('   \n  ');

    await component.sendMessage();

    expect(component.promptControl.invalid).toBe(true);
    expect(assistantService.sendMessage).not.toHaveBeenCalled();
  });

  it('refreshes the authoritative quota after a failed grounded attempt', async () => {
    assistantService.sendMessage.mockRejectedValueOnce(new Error('model unavailable'));
    quotaService.loadQuotaStatus.mockResolvedValueOnce({
      ...chatResponse.quota,
      successfulRequestCount: 2,
      remainingCount: 18,
    });
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(component.errorMessage()).toBe('Friendly error');
    expect(component.promptControl.value).toBe('How am I today?');
    expect(component.quota()?.remainingCount).toBe(18);
    expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(2);
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(hapticsService.error).toHaveBeenCalledOnce();
  });

  it('marks quota unavailable when a failed-send refresh returns no status', async () => {
    const existingQuota = {
      ...chatResponse.quota,
      successfulRequestCount: 2,
      remainingCount: 18,
    };
    component.quota.set(existingQuota);
    assistantService.sendMessage.mockRejectedValueOnce(new Error('model unavailable'));
    quotaService.loadQuotaStatus.mockResolvedValueOnce(null);
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(component.quota()).toBeNull();
    expect(component.quotaText()).toBe('Allowance checked when you send');
    expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(2);
  });

  it('recovers a turn committed before the callable response was lost', async () => {
    let recoveredConversation = chatResponse.conversation;
    assistantService.sendMessage.mockImplementationOnce(async request => {
      recoveredConversation = {
        ...chatResponse.conversation,
        messages: [
          {
            ...chatResponse.conversation.messages[0],
            id: request.requestId,
          },
          chatResponse.conversation.messages[1],
        ],
      };
      assistantService.getConversationState.mockResolvedValueOnce({
        conversation: recoveredConversation,
        pendingRequestId: null,
      });
      throw new Error('network response lost');
    });
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(component.conversation()).toEqual(recoveredConversation);
    expect(component.promptControl.value).toBe('');
    expect(component.errorMessage()).toBeNull();
    expect(quotaService.loadQuotaStatus).toHaveBeenCalledTimes(2);
  });

  it('recovers a committed turn after bounded history drops the oldest pair', async () => {
    const previousMessages = Array.from({ length: 6 }, (_, index) => ([
      {
        id: `user-${index}`,
        role: 'user' as const,
        text: `Question ${index}`,
        createdAt: '2026-08-03T12:00:00.000Z',
      },
      {
        id: `assistant-${index}`,
        role: 'assistant' as const,
        text: `Answer ${index}`,
        createdAt: '2026-08-03T12:00:00.000Z',
        evidence: [],
      },
    ])).flat();
    const previousConversation = {
      ...chatResponse.conversation,
      messages: previousMessages,
    };
    let refreshedConversation = previousConversation;
    component.conversation.set(previousConversation);
    component.promptControl.setValue('One more question');
    assistantService.sendMessage.mockImplementationOnce(async request => {
      refreshedConversation = {
        ...previousConversation,
        messages: [
          ...previousMessages.slice(2),
          {
            id: request.requestId,
            role: 'user' as const,
            text: 'One more question',
            createdAt: '2026-08-03T12:05:00.000Z',
          },
          {
            id: 'new-assistant',
            role: 'assistant' as const,
            text: 'One more answer',
            createdAt: '2026-08-03T12:05:00.000Z',
            evidence: [],
          },
        ],
      };
      assistantService.getConversationState.mockResolvedValueOnce({
        conversation: refreshedConversation,
        pendingRequestId: null,
      });
      throw new Error('network response lost');
    });

    await component.sendMessage();

    expect(component.conversation()).toEqual(refreshedConversation);
    expect(component.promptControl.value).toBe('');
    expect(component.errorMessage()).toBeNull();
  });

  it('does not mistake another completed turn with the same text for its own response', async () => {
    assistantService.sendMessage.mockRejectedValueOnce(new Error('network response lost'));
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: chatResponse.conversation,
      pendingRequestId: null,
    });
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(component.conversation()).toEqual(chatResponse.conversation);
    expect(component.promptControl.value).toBe('How am I today?');
    expect(component.errorMessage()).toBe('Friendly error');
  });

  it('recovers its exact turn when another tab committed a later turn', async () => {
    let refreshedConversation = chatResponse.conversation;
    assistantService.sendMessage.mockImplementationOnce(async request => {
      refreshedConversation = {
        ...chatResponse.conversation,
        messages: [
          {
            id: request.requestId,
            role: 'user' as const,
            text: 'How am I today?',
            createdAt: '2026-08-03T12:00:00.000Z',
          },
          chatResponse.conversation.messages[1],
          {
            id: 'other-user',
            role: 'user' as const,
            text: 'What happened later?',
            createdAt: '2026-08-03T12:01:00.000Z',
          },
          {
            id: 'other-assistant',
            role: 'assistant' as const,
            text: 'A later answer.',
            createdAt: '2026-08-03T12:01:00.000Z',
            evidence: [],
          },
        ],
      };
      assistantService.getConversationState.mockResolvedValueOnce({
        conversation: refreshedConversation,
        pendingRequestId: null,
      });
      throw new Error('network response lost');
    });
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();

    expect(component.conversation()).toEqual(refreshedConversation);
    expect(component.promptControl.value).toBe('');
    expect(component.errorMessage()).toBeNull();
  });

  it('reuses one request identifier for an ambiguous retry and replaces it for new text', async () => {
    assistantService.sendMessage.mockRejectedValue(new Error('network unavailable'));
    assistantService.getConversationState.mockRejectedValue(new Error('reconciliation unavailable'));
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();
    await component.sendMessage();
    component.promptControl.setValue('How was my sleep?');
    await component.sendMessage();

    const requests = assistantService.sendMessage.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(3);
    expect(requests[0].requestId).toBe(requests[1].requestId);
    expect(requests[2].requestId).not.toBe(requests[0].requestId);
  });

  it('retries the first request after it consumed the final quota slot', async () => {
    const createdConversation = {
      ...chatResponse.conversation,
      messages: [],
    };
    const exhaustedQuota = {
      ...chatResponse.quota,
      successfulRequestCount: chatResponse.quota.limit,
      remainingCount: 0,
      blockedReason: 'limit_reached' as const,
    };
    assistantService.sendMessage
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({
        ...chatResponse,
        quota: exhaustedQuota,
      });
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: createdConversation,
      pendingRequestId: null,
      measurementChangesEnabled: true,
      reflectionChangesEnabled: true,
    });
    quotaService.loadQuotaStatus.mockResolvedValueOnce(exhaustedQuota);
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();
    fixture.detectChanges();

    expect(component.quota()?.remainingCount).toBe(0);
    expect(fixture.nativeElement.querySelector('button[type="submit"]')?.disabled)
      .toBe(false);

    component.promptControl.setValue('Ask a different question');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[type="submit"]')?.disabled)
      .toBe(true);

    component.promptControl.setValue('How am I today?');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[type="submit"]')?.disabled)
      .toBe(false);

    await component.sendMessage();

    const requests = assistantService.sendMessage.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(2);
    expect(requests[0].conversationId).toBeUndefined();
    expect(requests[1].conversationId).toBe(createdConversation.conversationId);
    expect(requests[1].requestId).toBe(requests[0].requestId);
  });

  it('reloads a conversation generation changed by another tab', async () => {
    const replacementConversation = {
      ...chatResponse.conversation,
      conversationId: 'conversation-2',
      messages: [],
    };
    assistantService.sendMessage.mockRejectedValueOnce(new AssistantError(
      'CONVERSATION_CHANGED',
      'Conversation changed.',
    ));
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: replacementConversation,
      pendingRequestId: null,
    });
    component.conversation.set(chatResponse.conversation);
    component.promptControl.setValue('Keep this prompt');

    await component.sendMessage();

    expect(component.conversation()).toEqual(replacementConversation);
    expect(component.promptControl.value).toBe('Keep this prompt');
    expect(component.errorMessage()).toContain('It has been refreshed');
    expect(assistantService.getConversationState).toHaveBeenCalledTimes(2);
  });

  it('reconciles an authoritative replacement after a generic send failure', async () => {
    const replacementConversation = {
      ...chatResponse.conversation,
      conversationId: 'conversation-2',
      messages: [],
    };
    assistantService.sendMessage.mockRejectedValueOnce(new Error('network unavailable'));
    assistantService.getConversationState.mockResolvedValueOnce({
      conversation: replacementConversation,
      pendingRequestId: null,
    });
    component.conversation.set(chatResponse.conversation);
    component.promptControl.setValue('Keep this prompt');

    await component.sendMessage();

    expect(component.conversation()).toEqual(replacementConversation);
    expect(component.promptControl.value).toBe('Keep this prompt');
    expect(component.errorMessage()).toBe('Friendly error');
  });

  it('does not race send or reset against the initial conversation load', async () => {
    component.loadingConversation.set(true);
    component.promptControl.setValue('How am I today?');

    await component.sendMessage();
    await component.resetConversation();

    expect(assistantService.sendMessage).not.toHaveBeenCalled();
    expect(assistantService.resetConversation).not.toHaveBeenCalled();
  });
});
