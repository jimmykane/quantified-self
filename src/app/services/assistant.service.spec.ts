import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantChatResponse } from '@shared/assistant.types';
import { Auth } from 'app/firebase/auth';
import { AppFunctionsService } from './app.functions.service';
import { AssistantError, AssistantService } from './assistant.service';

const response: AssistantChatResponse = {
  conversation: {
    version: 1,
    conversationId: 'conversation-1',
    messages: [
      {
        id: 'message-1',
        role: 'user',
        text: 'How am I today?',
        createdAt: '2026-08-03T12:00:00.000Z',
      },
      {
        id: 'message-2',
        role: 'assistant',
        text: 'Your readiness is 72 today.',
        createdAt: '2026-08-03T12:00:00.000Z',
        evidence: [],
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
    periodStart: '2026-08-01T00:00:00.000Z',
    periodEnd: '2026-09-01T00:00:00.000Z',
    periodKind: 'calendar_month',
    resetMode: 'date',
    isEligible: true,
    blockedReason: null,
  },
  pendingRequestId: null,
};

const requestId = 'assistant-request-0001';

describe('AssistantService', () => {
  const functionsService = { call: vi.fn() };

  const auth: {
    currentUser: { uid: string; getIdToken: ReturnType<typeof vi.fn> } | null;
  } = {
    currentUser: { uid: 'owner', getIdToken: vi.fn() },
  };

  let service: AssistantService;

  beforeEach(() => {
    functionsService.call.mockReset();
    auth.currentUser = { uid: 'owner', getIdToken: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        AssistantService,
        { provide: AppFunctionsService, useValue: functionsService },
        { provide: Auth, useValue: auth },
      ],
    });
    service = TestBed.inject(AssistantService);
  });

  it('requires explicit Training consent confirmation and preserves its independence from notes', async () => {
    const request = { requestId, message: 'What is planned tomorrow?', timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free' as const, trainingPlansEnabled: true };

    functionsService.call.mockResolvedValue({ data: response });
    await expect(service.sendMessage(request)).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    await expect(service.resetConversation('coordinate_free', false, 'expected-chat', true))
      .rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    functionsService.call.mockResolvedValue({ data: { ...response, trainingPlansEnabled: true } });
    await expect(service.sendMessage(request)).resolves.toMatchObject({ trainingPlansEnabled: true });
    await expect(service.sendMessage({ ...request, trainingPlansEnabled: false }))
      .rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    await expect(service.getConversationState()).resolves.toMatchObject({ trainingPlansEnabled: true });
    await expect(service.resetConversation('coordinate_free', false, 'expected-chat', true)).resolves.toEqual(response.conversation);
    expect(functionsService.call).toHaveBeenLastCalledWith('resetAssistantConversation', {
      locationAccess: 'coordinate_free', conversationId: 'expected-chat', trainingPlansEnabled: true,
    });
    functionsService.call.mockResolvedValue({ data: { ...response, trainingPlansEnabled: 'true' } });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(service.sendMessage(request)).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('calls the Assistant callable and validates its response', async () => {
    functionsService.call.mockResolvedValue({ data: response });

    await expect(service.sendMessage({
      requestId,
      message: 'How am I today?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
    })).resolves.toEqual(response);
    expect(functionsService.call).toHaveBeenCalledWith('assistantChat', {
      requestId,
      message: 'How am I today?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
    });
  });

  it('sends an exact Stop request and accepts only known completion states', async () => {
    const request = { requestId, conversationId: 'conversation-1' };
    functionsService.call.mockResolvedValue({ data: { status: 'stopped' } });
    await expect(service.cancelMessage(request)).resolves.toEqual({ status: 'stopped' });
    expect(functionsService.call).toHaveBeenLastCalledWith('cancelAssistantChat', request);
    functionsService.call.mockResolvedValue({ data: { status: 'unknown' } });
    await expect(service.cancelMessage(request)).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('requires matching notes consent in replies and confirms it before enabling a reset chat', async () => {
    const request = { requestId, message: 'Read my notes', timeZone: 'UTC', locationAccess: 'coordinate_free' as const,
      timelineNotesEnabled: true };

    functionsService.call.mockResolvedValue({ data: response });
    await expect(service.sendMessage(request)).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    await expect(service.resetConversation('coordinate_free', true)).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    functionsService.call.mockResolvedValue({ data: { ...response, timelineNotesEnabled: true } });
    await expect(service.sendMessage(request)).resolves.toMatchObject({ timelineNotesEnabled: true });
    await expect(service.sendMessage({ ...request, timelineNotesEnabled: false })).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    await expect(service.getConversationState()).resolves.toMatchObject({ timelineNotesEnabled: true });
    await expect(service.resetConversation('precise_activity', true, 'expected-chat')).resolves.toEqual(response.conversation);
    expect(functionsService.call).toHaveBeenLastCalledWith('resetAssistantConversation', { locationAccess: 'precise_activity', timelineNotesEnabled: true, conversationId: 'expected-chat' });
    functionsService.call.mockResolvedValue({ data: { ...response, timelineNotesEnabled: 'true' } });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(service.sendMessage(request)).rejects.toMatchObject({ code: 'INTERNAL' });
  });
  it('binds manual measurement choice to requests, replies and current conversation state', async () => {
    const request = { requestId, message: 'Log my weight', timeZone: 'UTC', measurementChangesEnabled: true };
    functionsService.call.mockResolvedValue({ data: response });
    await expect(service.sendMessage(request)).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    functionsService.call.mockResolvedValue({ data: { ...response, measurementChangesEnabled: true } });
    await expect(service.sendMessage(request)).resolves.toMatchObject({ measurementChangesEnabled: true });
    await expect(service.sendMessage({ ...request, measurementChangesEnabled: false })).rejects.toMatchObject({ code: 'CONVERSATION_CHANGED' });
    await expect(service.getConversationState()).resolves.toMatchObject({ measurementChangesEnabled: true });
    functionsService.call.mockResolvedValue({ data: { ...response, measurementChangesEnabled: 'true' } });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('does not return an old account response or retry its request as a newly signed-in account', async () => {
    functionsService.call.mockImplementationOnce(async () => {
      auth.currentUser = { uid: 'other-owner', getIdToken: vi.fn() };

      return { data: response };
    });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    auth.currentUser = { uid: 'owner', getIdToken: vi.fn() };
    functionsService.call.mockClear().mockImplementationOnce(async () => {
      auth.currentUser = { uid: 'other-owner', getIdToken: vi.fn() };
      throw { code: 'functions/unauthenticated' };
    });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(functionsService.call).toHaveBeenCalledTimes(1);
    expect(auth.currentUser.getIdToken).not.toHaveBeenCalled();
  });

  it('rejects a manual measurement proposal without its server-owned value review', async () => {
    const pendingContentProposal = { proposalRef: 'manual-review', kind: 'create_manual_measurement',
      expiresAtMs: 1_800_000_000_000, summary: 'Log weight', requiresConfirmation: true,
      arguments: { mutationId: '00000000-0000-4000-8000-000000000000', metricId: 'body_weight',
        observedAt: '2026-10-01T09:00:00Z', value: 80, unit: 'kg' } };

    functionsService.call.mockResolvedValue({ data: { ...response, pendingContentProposal } });
    await expect(service.getConversationState()).rejects.toMatchObject({ code: 'INTERNAL' });
    functionsService.call.mockResolvedValue({ data: { ...response, pendingContentProposal: {
      ...pendingContentProposal, measurementReview: { before: null, after: { metricId: 'body_weight',
        canonicalValue: 80, observedAtMs: Date.parse('2026-10-01T09:00:00Z'), timezoneOffsetSeconds: 0 } },
    } } });
    await expect(service.getConversationState()).resolves.toMatchObject({ pendingContentProposal: { kind: 'create_manual_measurement' } });
  });

  it.each(['2026-10-01T09:00:00.123Z', '2026-10-01T12:00:00.123+03:00',
    '2026-10-01T03:30:00-05:30', '2026-10-01T09:00Z'])('accepts exact manual observation instants (%s)', async observedAt => {
    const pendingContentProposal = { proposalRef: 'manual-review', kind: 'create_manual_measurement',
      expiresAtMs: 1_800_000_000_000, summary: 'Log weight', requiresConfirmation: true,
      arguments: { mutationId: '00000000-0000-4000-8000-000000000000', metricId: 'body_weight', observedAt, value: 80, unit: 'kg' },
      measurementReview: { before: null, after: { metricId: 'body_weight', canonicalValue: 80,
        observedAtMs: Date.parse(observedAt), timezoneOffsetSeconds: 0 } } };

    functionsService.call.mockResolvedValue({ data: { ...response, pendingContentProposal } });
    await expect(service.getConversationState()).resolves.toMatchObject({ pendingContentProposal: { arguments: { observedAt } } });

    for (const invalidAt of ['2026-10-01T12:00:00', '2026-02-30T09:00:00Z', '2026-10-01T24:00:00Z', '2026-10-01T09:00:00+24:00']) {
      functionsService.call.mockResolvedValue({ data: { ...response, pendingContentProposal: { ...pendingContentProposal,
        arguments: { ...pendingContentProposal.arguments, observedAt: invalidAt } } } });
      await expect(service.getConversationState()).rejects.toMatchObject({ code: 'INTERNAL' });
    }
  });

  it('rejects malformed conversation payloads', async () => {
    functionsService.call.mockResolvedValue({
      data: {
        ...response,
        conversation: {
          ...response.conversation,
          messages: [{ role: 'assistant', text: '' }],
        },
      },
    });

    await expect(service.sendMessage({
      requestId,
      message: 'How am I today?',
      timeZone: 'UTC',
      locationAccess: 'coordinate_free',
    })).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('accepts only a pending acknowledgement for the request being sent', async () => {
    functionsService.call.mockResolvedValueOnce({
      data: { ...response, pendingRequestId: requestId },
    });

    await expect(service.sendMessage({
      requestId,
      message: 'How am I today?',
      timeZone: 'UTC',
      locationAccess: 'coordinate_free',
    })).resolves.toMatchObject({ pendingRequestId: requestId });

    functionsService.call.mockResolvedValueOnce({
      data: { ...response, pendingRequestId: 'assistant-request-different-0001' },
    });
    await expect(service.sendMessage({
      requestId,
      message: 'How am I today?',
      timeZone: 'UTC',
      locationAccess: 'coordinate_free',
    })).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('maps concurrent conversation failures without presenting them as quota errors', async () => {
    functionsService.call.mockRejectedValue({
      code: 'functions/aborted',
      message: 'Another Assistant response is still in progress.',
      details: { reason: 'turn_in_progress' },
    });

    await expect(service.sendMessage({
      requestId,
      message: 'How am I today?',
      timeZone: 'UTC',
      locationAccess: 'coordinate_free',
    })).rejects.toMatchObject({ code: 'TURN_IN_PROGRESS' });
    expect(service.getErrorMessage(new AssistantError(
      'TURN_IN_PROGRESS',
      'Another Assistant response is still in progress.',
    ))).toContain('still in progress');
  });

  it('shows a retry message for pending Training metrics without suggesting quota was used', async () => {
    functionsService.call.mockRejectedValue({
      code: 'functions/unavailable',
      message: 'Training metrics are still preparing.',
      details: { reason: 'training_metrics_preparing', retryAfterSeconds: 5 },
    });

    const error = await service.sendMessage({
      requestId, message: 'How is my Training load?', timeZone: 'UTC', locationAccess: 'coordinate_free',
    }).catch(value => value);

    expect(error).toMatchObject({ code: 'TRAINING_METRICS_PREPARING' });
    expect(service.getErrorMessage(error)).toContain('does not use your Assistant allowance');
  });

  it('uses conversation-specific copy for reset failures while preserving actionable errors', () => {
    expect(service.getConversationUpdateErrorMessage(new AssistantError(
      'INTERNAL',
      'Function crashed.',
    ))).toBe('The Assistant could not update this chat. Your conversation and data access settings are unchanged. Please try again.');
    expect(service.getConversationUpdateErrorMessage(new AssistantError(
      'APP_CHECK_REQUIRED',
      'App verification failed.',
    ))).toContain('App verification failed');
  });

  it('loads and resets the server-owned active conversation', async () => {
    functionsService.call
      .mockResolvedValueOnce({
        data: { conversation: response.conversation, pendingRequestId: requestId },
      })
      .mockResolvedValueOnce({ data: { conversation: response.conversation } });

    await expect(service.getConversation()).resolves.toEqual(response.conversation);
    await expect(service.resetConversation()).resolves.toEqual(response.conversation);
    expect(functionsService.call).toHaveBeenNthCalledWith(1, 'getAssistantConversation');
    expect(functionsService.call).toHaveBeenNthCalledWith(
      2,
      'resetAssistantConversation',
      { locationAccess: 'coordinate_free', conversationId: null },
    );
  });

  it('refreshes the signed-in user token and retries an unauthenticated Assistant callable once', async () => {
    functionsService.call
      .mockRejectedValueOnce({ code: 'functions/unauthenticated' })
      .mockResolvedValueOnce({
        data: { conversation: response.conversation, pendingRequestId: null },
      });

    await expect(service.getConversationState()).resolves.toMatchObject({
      conversation: response.conversation,
    });
    expect(auth.currentUser?.getIdToken).toHaveBeenCalledWith(true);
    expect(functionsService.call).toHaveBeenNthCalledWith(1, 'getAssistantConversation');
    expect(functionsService.call).toHaveBeenNthCalledWith(2, 'getAssistantConversation');
  });

  it('preserves an unauthenticated failure when there is no signed-in user to refresh', async () => {
    auth.currentUser = null;
    functionsService.call.mockRejectedValueOnce({ code: 'functions/unauthenticated' });

    await expect(service.getConversationState()).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(functionsService.call).not.toHaveBeenCalled();
  });

  it('cleans legacy storage-unit suffixes from saved evidence labels', async () => {
    const conversation = {
      ...response.conversation,
      messages: response.conversation.messages.map(message => (
        message.role === 'assistant'
          ? {
            ...message,
            evidence: [{
              toolName: 'get_daily_report',
              title: 'Get daily health and training report',
              summary: 'Grounded in the daily report.',
              facts: [
                { label: 'Start Time Ms', value: '2026-08-03T20:26:00.000Z' },
                { label: 'End Time', value: '2026-08-04T06:15:00.000Z' },
                { label: 'Duration Seconds', value: '9h 18m' },
                { label: 'Recovery Time Seconds', value: '3600' },
                { label: 'Activity Group', value: 'unspecified_group' },
              ],
              links: [],
            }],
          }
          : message
      )),
    };

    functionsService.call.mockResolvedValue({
      data: { conversation, pendingRequestId: null },
    });

    const loaded = await service.getConversation();

    const formatTimestamp = (value: string): string => new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));

    expect(loaded?.messages[1].evidence?.[0].facts).toEqual([
      {
        label: 'Start Time',
        value: formatTimestamp('2026-08-03T20:26:00.000Z'),
      },
      {
        label: 'End Time',
        value: formatTimestamp('2026-08-04T06:15:00.000Z'),
      },
      { label: 'Duration', value: '9h 18m' },
      { label: 'Recovery Time Seconds', value: '3600' },
      { label: 'Activity Group', value: 'Unspecified' },
    ]);
  });

  it('removes saved catalog discovery cards when substantive evidence exists', async () => {
    const conversation = {
      ...response.conversation,
      messages: response.conversation.messages.map(message => (
        message.role === 'assistant'
          ? {
            ...message,
            evidence: [
              {
                toolName: 'list_activity_types',
                title: 'List activity types',
                summary: '130 activity types returned.',
                facts: [
                  { label: 'Activity Group', value: 'unspecified_group' },
                ],
                links: [],
              },
              {
                toolName: 'rank_activities_by_metric',
                title: 'Rank activities by metric',
                summary: '10 ranked activities returned.',
                facts: [
                  { label: 'Value', value: '10.41 m' },
                ],
                links: [],
              },
            ],
          }
          : message
      )),
    };

    functionsService.call.mockResolvedValue({
      data: { conversation, pendingRequestId: null },
    });

    const loaded = await service.getConversation();

    expect(loaded?.messages[1].evidence).toEqual([
      expect.objectContaining({ toolName: 'rank_activities_by_metric' }),
    ]);
  });

  it('loads and validates an active pending request identity', async () => {
    functionsService.call.mockResolvedValue({
      data: {
        conversation: response.conversation,
        pendingRequestId: requestId,
      },
    });

    await expect(service.getConversationState()).resolves.toEqual({
      conversation: response.conversation,
      pendingRequestId: requestId,
      locationAccess: 'coordinate_free',
    });

    functionsService.call.mockResolvedValue({
      data: {
        conversation: response.conversation,
        pendingRequestId: 'unsafe request id',
      },
    });
    await expect(service.getConversationState())
      .rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('accepts a conversation response from before pending recovery was deployed', async () => {
    functionsService.call.mockResolvedValue({
      data: { conversation: response.conversation },
    });

    await expect(service.getConversationState()).resolves.toEqual({
      conversation: response.conversation,
      pendingRequestId: null,
      locationAccess: 'coordinate_free',
    });
  });

  it('preserves precise activity-location access from the server-owned chat state', async () => {
    functionsService.call.mockResolvedValue({
      data: {
        conversation: response.conversation,
        pendingRequestId: null,
        locationAccess: 'precise_activity',
      },
    });

    await expect(service.getConversationState()).resolves.toMatchObject({
      locationAccess: 'precise_activity',
    });
    await expect(service.resetConversation('precise_activity')).resolves
      .toEqual(response.conversation);
    expect(functionsService.call).toHaveBeenLastCalledWith(
      'resetAssistantConversation',
      { locationAccess: 'precise_activity', conversationId: null },
    );
  });
});
