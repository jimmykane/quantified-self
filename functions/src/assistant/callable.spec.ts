import { describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';
import { GenkitError } from 'genkit';
import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { createAssistantRuntime, generateAssistantModelAnswer } from './runtime';
import { assistantGenkit } from './model';
import { encodeOpaqueValue } from '../mcp/data.service';
import {
  AssistantConversationStoreError,
  createAssistantRequestFingerprint,
  type AssistantConversationStore,
} from './conversation-store';
import type { AssistantCallableDependencies } from './callable';
import { AssistantTrainingMetricsPreparingError } from './mcp-session';
import {
  APPLY_ASSISTANT_TRAINING_PROPOSAL_OPTIONS,
  ASSISTANT_CALLABLE_OPTIONS,
  CANCEL_ASSISTANT_CHAT_OPTIONS,
  RESET_ASSISTANT_CONVERSATION_OPTIONS,
  assertAssistantLegalAccess,
  resolveAssistantAppBaseUrl,
  runAssistantChat,
  runCancelAssistantChat,
  runApplyAssistantContentProposal,
  runApplyAssistantTrainingProposal,
  runGetAssistantConversation,
  runGetAssistantQuotaStatus,
  runResetAssistantConversation,
} from './callable';

const quota = {
  role: 'pro' as const,
  limit: 100,
  successfulRequestCount: 1,
  activeRequestCount: 0,
  remainingCount: 99,
  periodStart: '2026-08-01T00:00:00.000Z',
  periodEnd: '2026-09-01T00:00:00.000Z',
  periodKind: 'subscription' as const,
  resetMode: 'date' as const,
  isEligible: true,
  blockedReason: null,
};
const REQUEST_ID = 'assistant-request-0001';

function createDependencies() {
  const conversation = {
    version: 1 as const,
    conversationId: 'conversation-1',
    messages: [
      {
        id: 'user-message',
        role: 'user' as const,
        text: 'How am I today?',
        createdAt: '2026-08-03T12:00:00.000Z',
      },
      {
        id: 'assistant-message',
        role: 'assistant' as const,
        text: 'Your readiness is 72 today.',
        createdAt: '2026-08-03T12:00:00.000Z',
        evidence: [],
      },
    ],
    expiresAt: '2026-08-10T12:00:00.000Z',
  };
  const store: AssistantConversationStore = {
    getActiveConversation: vi.fn().mockResolvedValue(null),
    getActiveConversationState: vi.fn().mockResolvedValue({
      conversation: null,
      pendingRequestId: null,
      locationAccess: 'coordinate_free',
    }),
    findRequestState: vi.fn().mockResolvedValue(null),
    cancelTurn: vi.fn().mockResolvedValue({ status: 'stopped' }),
    isTurnCancelled: vi.fn().mockResolvedValue(false),
    observeTurn: vi.fn().mockReturnValue({ assertActive: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() }),
    beginTurn: vi.fn().mockResolvedValue({
      kind: 'started',
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      history: [],
      locationAccess: 'coordinate_free',
    }),
    completeTurn: vi.fn().mockResolvedValue({ conversation }),
    clearTrainingProposal: vi.fn().mockResolvedValue(undefined),
    clearContentProposal: vi.fn().mockResolvedValue(undefined),
    releaseTurn: vi.fn().mockResolvedValue(undefined),
    resetConversation: vi.fn().mockResolvedValue(conversation),
  };
  const reservation = {
    userID: 'user-1',
    reservationID: 'reservation-1',
    periodDocId: 'period-1',
    role: 'pro' as const,
    limit: 100,
    periodStart: quota.periodStart as string,
    periodEnd: quota.periodEnd as string,
    periodKind: quota.periodKind,
    resetMode: quota.resetMode,
    isEligible: true,
  };
  const dependencies: AssistantCallableDependencies = {
    assertLegalAccess: vi.fn().mockResolvedValue(undefined),
    getQuotaStatus: vi.fn().mockResolvedValue(quota),
    reserveQuota: vi.fn().mockResolvedValue(reservation),
    finalizeQuota: vi.fn().mockResolvedValue(quota),
    releaseQuota: vi.fn().mockResolvedValue(quota),
    conversationStore: store,
    answer: vi.fn().mockImplementation(async (
      input: Parameters<AssistantCallableDependencies['answer']>[0],
    ) => {
      await input.onBillableAttempt();
      return {
        answer: 'Your readiness is 72 today.',
        evidence: [],
        toolNames: ['get_daily_report'],
        visuals: [],
      };
    }),
    createId: vi.fn().mockReturnValue('assistant-message'),
    now: () => new Date('2026-08-03T12:00:00.000Z'),
  };
  return { dependencies, store, reservation, conversation };
}

const context = {
  auth: { uid: 'user-1' },
  app: { appId: 'app-1' },
  rawRequest: {
    get: (name: string) => name === 'origin'
      ? 'https://beta.quantified-self.io'
      : undefined,
  },
};

describe('Assistant callable', () => {
  it('requires Auth and App Check for Stop and derives the owner from Auth', async () => {
    const { store } = createDependencies();
    const request = { requestId: REQUEST_ID, conversationId: 'conversation-1', uid: 'another-owner' };
    await expect(runCancelAssistantChat(request, undefined, store)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(runCancelAssistantChat(request, { auth: context.auth }, store))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(runCancelAssistantChat({ requestId: 'bad' }, context, store))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    expect(store.cancelTurn).not.toHaveBeenCalled();
    await expect(runCancelAssistantChat(request, context, store)).resolves.toEqual({ status: 'stopped' });
    expect(store.cancelTurn).toHaveBeenCalledWith('user-1', { requestId: REQUEST_ID, conversationId: 'conversation-1' });
    expect(CANCEL_ASSISTANT_CHAT_OPTIONS).toMatchObject({
      region: 'europe-west2', enforceAppCheck: true, memory: '512MiB', timeoutSeconds: 15,
    });
  });

  it('does not reserve quota or start a model call for a request stopped before registration', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(store.findRequestState).mockRejectedValue(new AssistantConversationStoreError('turn_cancelled', 'Stopped.'));
    await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'Question', timeZone: 'UTC' },
      context, dependencies)).rejects.toMatchObject({ code: 'cancelled' });
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
  });

  it.each([false, true])('aborts the run without saving or retrying after Stop (billable=%s)', async billable => {
    const { dependencies, store, reservation } = createDependencies();
    const dispose = vi.fn();
    let controller: AbortController;
    vi.mocked(store.observeTurn).mockImplementation((_uid, _turn, signalController) => {
      controller = signalController;
      return { assertActive: async () => controller.signal.throwIfAborted(), dispose };
    });
    vi.mocked(store.isTurnCancelled).mockResolvedValue(true);
    vi.mocked(dependencies.answer).mockImplementationOnce(async input => {
      if (billable) await input.onBillableAttempt();
      controller.abort(new AssistantConversationStoreError('turn_lost', 'Ended.'));
      expect(input.abortSignal.aborted).toBe(true);
      throw new GenkitError({ status: 'UNAVAILABLE', message: 'Provider disconnected.' });
    });
    await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'Question', timeZone: 'UTC' },
      context, dependencies)).rejects.toMatchObject({ code: 'cancelled' });
    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(store.completeTurn).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
    if (billable) {
      expect(dependencies.finalizeQuota).toHaveBeenCalledExactlyOnceWith(reservation);
      expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    } else {
      expect(dependencies.releaseQuota).toHaveBeenCalledExactlyOnceWith(reservation);
      expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    }
  });

  it.each(['apply_training_changes', 'private-user@example.test/tool-payload'])(
    'logs rejected model calls on both attempts without raw model data: %s', async requested => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const logError = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const generate = vi.spyOn(assistantGenkit, 'generate').mockResolvedValue({
        toolRequests: [{ toolRequest: { name: requested, input: { secret: 'private-value' } } }], messages: [],
      } as never);
      const dynamicTool = vi.spyOn(assistantGenkit, 'dynamicTool').mockReturnValue({} as never);
      try {
        const { dependencies, store } = createDependencies();
        const execute = vi.fn();
        dependencies.answer = async input => {
          const result = await generateAssistantModelAnswer({ ...input, currentTime: '2026-10-16T10:00:00Z',
            mcpInstructions: 'Use current data.', tools: [{ name: 'get_daily_report', description: 'Read current data.',
              inputJsonSchema: { type: 'object' }, execute }], workflow: null });
          return { answer: result.answer, evidence: [], toolNames: [], visuals: [] };
        };
        await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'private-prompt', timeZone: 'UTC' }, context, dependencies))
          .rejects.toMatchObject({ code: 'unavailable' });
        const fields = { errorReason: 'unavailable_model_tool',
          toolName: requested === 'apply_training_changes' ? requested : 'unknown',
          toolFailureStage: 'model_tool_selection',
          toolRejectionReason: requested === 'apply_training_changes' ? 'not_in_turn_catalog' : 'unknown_tool',
          modelGeneration: 1, requestedToolCount: 1, toolCallCount: 1, toolCallLimit: 6 };
        expect(warn).toHaveBeenCalledWith('[Assistant] Retrying grounded response generation.', expect.objectContaining(fields));
        expect(logError).toHaveBeenCalledWith('[Assistant] Grounded response generation failed.', expect.objectContaining(fields));
        expect(JSON.stringify([...warn.mock.calls, ...logError.mock.calls])).not.toMatch(/private|secret|user-1|conversation-1/);
        expect(generate).toHaveBeenCalledTimes(2);
        expect(execute).not.toHaveBeenCalled();
        expect(store.completeTurn).not.toHaveBeenCalled();
      } finally { warn.mockRestore(); logError.mockRestore(); generate.mockRestore(); dynamicTool.mockRestore(); }
    },
  );

  it('logs bounded cause diagnostics on retry and final failure without private request/schema data', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const logError = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    try {
      const { dependencies } = createDependencies();
      const invalid = z.object({ title: z.string() }).strict().safeParse({
        title: { token: 'private-token' }, 'private-user-id': 'private-activity',
      });
      const runtime = createAssistantRuntime({
        createMcpSession: vi.fn().mockResolvedValue({
          instructions: 'Use current evidence.',
          tools: [{ name: 'get_daily_report', description: 'Read', inputSchema: { type: 'object' } }],
          callTool: vi.fn().mockRejectedValue(invalid.error), close: vi.fn(),
        }),
        generateAnswer: async ({ tools }) => {
          await tools[0].execute({});
          return { answer: 'unreachable', visualRequest: { chart: null, map: null } };
        },
      });
      dependencies.answer = runtime.answer;
      await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'private-prompt', timeZone: 'UTC' }, context, dependencies))
        .rejects.toMatchObject({ code: 'unavailable' });
      const fields = {
        errorReason: 'mcp_tool_failed', toolName: 'get_daily_report',
        toolErrorCode: 'invalid_assistant_preview', toolFailureStage: 'assistant_tool_execution',
        causeErrorType: 'ZodError', causeErrorCode: 'unknown',
        causeSchemaIssues: [
          { code: 'invalid_type', path: '$.title' }, { code: 'unrecognized_keys', path: '$' },
        ],
      };
      expect(warn).toHaveBeenCalledWith('[Assistant] Retrying grounded response generation.', expect.objectContaining(fields));
      expect(logError).toHaveBeenCalledWith('[Assistant] Grounded response generation failed.', expect.objectContaining(fields));
      expect(JSON.stringify([...warn.mock.calls, ...logError.mock.calls]))
        .not.toMatch(/private|user-1|conversation-1|reservation-1/);
    } finally { warn.mockRestore(); logError.mockRestore(); }
  });

  it.each(['create_manual_measurement', 'update_manual_measurement', 'delete_manual_measurement'] as const)('applies %s only with the current independent choice and review', async kind => {
    const { store, conversation } = createDependencies();
    const fields = { metricId: 'body_weight' as const, canonicalValue: 80, observedAtMs: Date.now(), timezoneOffsetSeconds: 0 };
    const args = kind === 'create_manual_measurement' ? { mutationId: '00000000-0000-4000-8000-000000000000', metricId: 'body_weight', value: 80, unit: 'kg', observedAt: new Date().toISOString() }
      : { measurementRef: 'manual-ref', expectedRevision: 1, ...(kind === 'update_manual_measurement' ? { value: 81, unit: 'kg' } : {}) };
    const proposal = { proposalRef: 'manual-proposal', kind, expiresAtMs: Date.now() + 60000,
      summary: 'Review manual measurement', requiresConfirmation: true as const, arguments: args,
      measurementReview: { before: kind === 'create_manual_measurement' ? null : fields,
        after: kind === 'delete_manual_measurement' ? null : fields } };
    const state = { conversation, pendingRequestId: null, measurementChangesEnabled: true, pendingContentProposal: proposal };
    vi.mocked(store.getActiveConversationState).mockResolvedValue(state as never);
    const manualMeasurement = vi.fn().mockResolvedValue({ deleted: true });
    const request = { conversationId: conversation.conversationId, proposalRef: proposal.proposalRef, confirm: true };
    await expect(runApplyAssistantContentProposal(request, context, store, { manualMeasurement } as never)).resolves.toMatchObject({ status: 'applied', kind });
    expect(manualMeasurement).toHaveBeenCalledWith(kind, expect.objectContaining({ scopes: ['measurements:write'], arguments: args,
      assistantConversationId: conversation.conversationId, assistantProposalRef: proposal.proposalRef }));
    manualMeasurement.mockClear();
    for (const changed of [{ measurementChangesEnabled: false }, { pendingContentProposal: { ...proposal, measurementReview: undefined } }]) {
      vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, ...changed } as never);
      await expect(runApplyAssistantContentProposal(request, context, store, { manualMeasurement } as never)).rejects.toMatchObject({ code: 'aborted' });
    }
    expect(manualMeasurement).not.toHaveBeenCalled();
  });
  it('applies threshold changes only from the current independently enabled app review', async () => {
    const { store, conversation } = createDependencies();
    const empty = { functionalThresholdPower: null, lactateThresholdHR: null, swimThresholdSpeed: null };
    const proposal = { proposalRef: 'local-review', kind: 'apply_training_threshold_change' as const,
      expiresAtMs: Date.now() + 60000, requiresConfirmation: true as const, summary: 'Review thresholds',
      arguments: { proposalRef: 'sealed-mcp-proposal' }, thresholdReview: { family: 'cycling', familyLabel: 'Cycling',
        before: empty, after: { ...empty, functionalThresholdPower: { value: 220, unit: 'watt', displayValue: '220', displayUnit: 'W' } } } };
    const state = { conversation, pendingRequestId: null, trainingThresholdsEnabled: true, pendingContentProposal: proposal };
    vi.mocked(store.getActiveConversationState).mockResolvedValue(state as never);
    const trainingThresholds = vi.fn().mockResolvedValue({ status: 'applied' });
    const request = { conversationId: conversation.conversationId, proposalRef: 'local-review', confirm: true };
    await expect(runApplyAssistantContentProposal(request, context, store, { trainingThresholds } as never))
      .resolves.toMatchObject({ status: 'applied', kind: 'apply_training_threshold_change' });
    expect(trainingThresholds).toHaveBeenCalledWith(proposal.kind, expect.objectContaining({
      scopes: ['training-thresholds:read', 'training-thresholds:write'], arguments: proposal.arguments,
      assistantConversationId: conversation.conversationId, assistantProposalRef: 'local-review' }));
    trainingThresholds.mockClear();
    for (const changed of [{ trainingThresholdsEnabled: false },
      { pendingContentProposal: { ...proposal, thresholdReview: undefined } }]) {
      vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, ...changed } as never);
      await expect(runApplyAssistantContentProposal(request, context, store, { trainingThresholds } as never))
        .rejects.toMatchObject({ code: 'aborted' });
    }
    expect(trainingThresholds).not.toHaveBeenCalled();
  });
  it.each(['save_workout_reflection', 'delete_workout_reflection'] as const)('applies %s only with current independent access and review', async kind => {
    const { store, conversation } = createDependencies();
    const args = { activityRef: 'reflection-activity', target: 'activity', expectedRevision: 1,
      mutationId: '11111111-1111-4111-8111-111111111111',
      ...(kind === 'save_workout_reflection' ? { note: 'Felt easy' } : {}) };
    const proposal = { proposalRef: 'reflection-proposal', kind, expiresAtMs: Date.now() + 60000,
      summary: 'Review Running reflection', requiresConfirmation: true as const, arguments: args,
      reflectionReview: { before: { note: 'Private text' } } };
    const state = { conversation, pendingRequestId: null, reflectionChangesEnabled: true, pendingContentProposal: proposal };
    vi.mocked(store.getActiveConversationState).mockResolvedValue(state as never);
    const workoutReflection = vi.fn().mockResolvedValue({ deleted: true });
    const request = { conversationId: conversation.conversationId, proposalRef: proposal.proposalRef, confirm: true };
    await expect(runApplyAssistantContentProposal(request, context, store, { workoutReflection } as never)).resolves.toMatchObject({ status: 'applied', kind });
    expect(workoutReflection).toHaveBeenCalledWith(kind, expect.objectContaining({
      scopes: ['activity-details:read', 'workout-reflections:read', 'workout-reflections:write'], arguments: args,
      assistantConversationId: conversation.conversationId, assistantProposalRef: proposal.proposalRef }));
    workoutReflection.mockClear();
    for (const changed of [{ reflectionChangesEnabled: false }, { pendingContentProposal: { ...proposal, reflectionReview: undefined } }]) {
      vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, ...changed } as never);
      await expect(runApplyAssistantContentProposal(request, context, store, { workoutReflection } as never)).rejects.toMatchObject({ code: 'aborted' });
    }
    expect(workoutReflection).not.toHaveBeenCalled();
  });

  it('applies a current content proposal through the existing mutation service and clears it', async () => {
    const { store, conversation } = createDependencies();
    const proposal = {
      proposalRef: 'content-proposal-1',
      kind: 'update_event_tags' as const,
      expiresAtMs: Date.now() + 60_000,
      summary: 'Replace one current activity tag with one.',
      requiresConfirmation: true as const,
      arguments: { activityRef: 'activity-ref', expectedTags: ['Easy'], tags: ['Quality'] },
    };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation,
      pendingRequestId: null,
      locationAccess: 'coordinate_free',
      activityTagChangesEnabled: true,
      pendingContentProposal: proposal,
    });
    const updateEventTags = vi.fn().mockResolvedValue({ changed: true, tags: ['Quality'] });
    const dataService = { updateEventTags };

    await expect(runApplyAssistantContentProposal({
      proposalRef: proposal.proposalRef,
      conversationId: conversation.conversationId,
      confirm: true,
    }, context, store, dataService as never)).resolves.toEqual({
      status: 'applied', kind: 'update_event_tags', message: 'Event tags updated.',
    });
    expect(updateEventTags).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: `first-party-assistant-v1:${conversation.conversationId}`,
      assistantConversationId: conversation.conversationId,
      assistantProposalRef: proposal.proposalRef,
      arguments: proposal.arguments,
    }));
    expect(store.clearContentProposal).toHaveBeenCalledWith(
      'user-1', conversation.conversationId, proposal.proposalRef,
    );
  });

  it('reports an accepted idempotent content write even if proposal cleanup loses a race', async () => {
    const { store, conversation } = createDependencies();
    const proposal = {
      proposalRef: 'content-proposal-1',
      kind: 'update_event_tags' as const,
      expiresAtMs: Date.now() + 60_000,
      summary: 'Replace one current activity tag with one.',
      requiresConfirmation: true as const,
      arguments: { activityRef: 'activity-ref', expectedTags: ['Easy'], tags: ['Quality'] },
    };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation, pendingRequestId: null, locationAccess: 'coordinate_free',
      activityTagChangesEnabled: true, pendingContentProposal: proposal,
    });
    vi.mocked(store.clearContentProposal).mockRejectedValue(
      new AssistantConversationStoreError('conversation_changed', 'A newer proposal is current.'),
    );
    const updateEventTags = vi.fn().mockResolvedValue({ changed: true, tags: ['Quality'] });

    await expect(runApplyAssistantContentProposal({
      proposalRef: proposal.proposalRef,
      conversationId: conversation.conversationId,
      confirm: true,
    }, context, store, { updateEventTags } as never)).resolves.toMatchObject({
      status: 'applied',
      kind: 'update_event_tags',
    });
    expect(updateEventTags).toHaveBeenCalledOnce();
  });

  it('reports when an accepted event-tag proposal was already satisfied', async () => {
    const { store, conversation } = createDependencies();
    const proposal = {
      proposalRef: 'content-proposal-1',
      kind: 'update_event_tags' as const,
      expiresAtMs: Date.now() + 60_000,
      summary: 'Keep the current activity tags.',
      requiresConfirmation: true as const,
      arguments: { activityRef: 'activity-ref', expectedTags: ['Quality'], tags: ['Quality'] },
    };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation, pendingRequestId: null, locationAccess: 'coordinate_free',
      activityTagChangesEnabled: true, pendingContentProposal: proposal,
    });
    const updateEventTags = vi.fn().mockResolvedValue({ changed: false, tags: ['Quality'] });

    await expect(runApplyAssistantContentProposal({
      proposalRef: proposal.proposalRef,
      conversationId: conversation.conversationId,
      confirm: true,
    }, context, store, { updateEventTags } as never)).resolves.toEqual({
      status: 'applied',
      kind: 'update_event_tags',
      message: 'Event tags already matched the requested list.',
    });
    expect(updateEventTags).toHaveBeenCalledOnce();
  });

  it('dismisses a content proposal without calling a mutation service', async () => {
    const { store, conversation } = createDependencies();
    const proposal = {
      proposalRef: 'content-proposal-1',
      kind: 'delete_timeline_note' as const,
      expiresAtMs: Date.now() + 60_000,
      summary: 'Permanently delete the selected Timeline note.',
      requiresConfirmation: true as const,
      arguments: { noteRef: 'note-ref', expectedRevision: 2 },
    };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation, pendingRequestId: null, locationAccess: 'coordinate_free', timelineNotesEnabled: true,
      timelineNoteChangesEnabled: true, pendingContentProposal: proposal,
    });
    const deleteTimelineNote = vi.fn();
    await expect(runApplyAssistantContentProposal({ proposalRef: proposal.proposalRef,
      conversationId: conversation.conversationId, confirm: false }, context, store,
    { deleteTimelineNote } as never)).resolves.toMatchObject({ status: 'dismissed' });
    expect(deleteTimelineNote).not.toHaveBeenCalled();
  });

  it('dismisses only the current server-owned Training proposal without applying it', async () => {
    const { store } = createDependencies();
    const proposal = { proposalRef: 'opaque-proposal', permissionMode: 'combined' as const,
      expiresAtMs: Date.parse('2026-08-03T12:15:00Z'), scheduleRevision: 7,
      summary: 'Create and send a workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'create-workout', summary: 'Create it.' }], providerPreviews: [] };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation: { version: 1, conversationId: 'conversation-1', messages: [],
        expiresAt: '2026-08-10T12:00:00.000Z' }, pendingRequestId: null, locationAccess: 'coordinate_free',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: true,
      pendingTrainingProposal: proposal,
    });
    await expect(runApplyAssistantTrainingProposal({ proposalRef: proposal.proposalRef,
      permissionMode: proposal.permissionMode, conversationId: 'conversation-1', confirm: false }, context, store))
      .resolves.toEqual({ status: 'dismissed', scheduleRevision: 7, changes: [], providers: [] });
    expect(store.clearTrainingProposal).toHaveBeenCalledWith('user-1', 'conversation-1', proposal.proposalRef,
      { status: 'dismissed', scheduleRevision: 7, changes: [], providers: [] });
  });

  it('applies the current proposal with the exact Assistant conversation authority and then clears it', async () => {
    const { store } = createDependencies();
    const proposal = { proposalRef: 'opaque-proposal', permissionMode: 'combined' as const,
      expiresAtMs: Date.parse('2026-08-03T12:15:00Z'), scheduleRevision: 7,
      summary: 'Create and send a workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'create-workout', summary: 'Create it.' }], providerPreviews: [] };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation: { version: 1, conversationId: 'conversation-1', messages: [],
        expiresAt: '2026-08-10T12:00:00.000Z' }, pendingRequestId: null, locationAccess: 'coordinate_free',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: true,
      pendingTrainingProposal: proposal,
    });
    const applyProposal = vi.fn().mockResolvedValue({ proposalRef: proposal.proposalRef, status: 'applied' as const,
      scheduleRevision: 8, changes: [{ index: 0, kind: 'create-workout', status: 'applied' as const,
        message: 'Created the workout.' }], providers: [{ index: 1, provider: 'garmin' as const,
        status: 'applied' as const, message: 'Delivery was queued.' }], createdReferences: [] });

    await expect(runApplyAssistantTrainingProposal({ proposalRef: proposal.proposalRef,
      permissionMode: proposal.permissionMode, conversationId: 'conversation-1', confirm: true }, context, store, applyProposal))
      .resolves.toMatchObject({ status: 'applied', scheduleRevision: 8 });
    expect(applyProposal).toHaveBeenCalledWith(expect.objectContaining({
      uid: 'user-1', connectionId: 'first-party-assistant-v1:conversation-1',
      scopes: ['training-plans:read', 'training-plans:write', 'training-delivery:write'],
      arguments: { proposalRef: proposal.proposalRef, permissionMode: 'combined' },
    }));
    expect(store.clearTrainingProposal).toHaveBeenCalledWith('user-1', 'conversation-1', proposal.proposalRef,
      { status: 'applied', scheduleRevision: 8,
        changes: [{ index: 0, kind: 'create-workout', status: 'applied', message: 'Created the workout.' }],
        providers: [{ index: 1, provider: 'garmin', status: 'applied', message: 'Delivery was queued.' }] });
    vi.mocked(store.clearTrainingProposal).mockRejectedValue(new Error('Receipt persistence failed'));
    await expect(runApplyAssistantTrainingProposal({ proposalRef: proposal.proposalRef,
      permissionMode: proposal.permissionMode, conversationId: 'conversation-1', confirm: true }, context, store, applyProposal))
      .resolves.toMatchObject({ status: 'applied', scheduleRevision: 8 });
  });

  it('routes a confirmed saved-workout proposal only to the library apply path', async () => {
    const { store } = createDependencies();
    const proposalRef = encodeOpaqueValue('training_proposal', { kind: 'library-proposal',
      id: 'library-proposal-1', createdAtMs: 1 }, 'user-1', 'first-party-assistant-v1:conversation-1');
    const proposal = { proposalRef, permissionMode: 'schedule' as const,
      expiresAtMs: Date.now() + 60_000, scheduleRevision: 7,
      summary: 'Place a saved workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'place', summary: 'Add two copies.' }], providerPreviews: [] };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation: { version: 1, conversationId: 'conversation-1', messages: [],
        expiresAt: '2026-10-10T12:00:00.000Z' }, pendingRequestId: null, locationAccess: 'coordinate_free',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false,
      pendingTrainingProposal: proposal,
    });
    const applySchedule = vi.fn();
    const applyLibrary = vi.fn().mockResolvedValue({ proposalRef, status: 'applied', kind: 'place',
      libraryRevision: 1, scheduleRevision: 8, savedWorkoutRef: 'saved', workoutRefs: ['one', 'two'] });
    await expect(runApplyAssistantTrainingProposal({ proposalRef, permissionMode: 'schedule',
      conversationId: 'conversation-1', confirm: true }, context, store, applySchedule, applyLibrary))
      .resolves.toMatchObject({ status: 'applied', scheduleRevision: 8,
        changes: [{ kind: 'place', message: '2 workouts added to the schedule.' }], providers: [] });
    expect(applySchedule).not.toHaveBeenCalled();
    expect(applyLibrary).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: 'first-party-assistant-v1:conversation-1',
      scopes: ['training-plans:read', 'training-plans:write'],
    }));
    expect(store.clearTrainingProposal).toHaveBeenCalledWith('user-1', 'conversation-1', proposalRef,
      expect.objectContaining({ status: 'applied', changes: [expect.objectContaining({ kind: 'place' })] }));
  });

  it.each(['delete-workout', 'delete-plan'] as const)('keeps %s cleanup behind the current app-owned approval and both permissions', async kind => {
    const { store } = createDependencies();
    const proposal = { proposalRef: 'opaque-deletion', permissionMode: 'combined' as const,
      expiresAtMs: Date.parse('2026-08-03T12:15:00Z'), scheduleRevision: 7,
      summary: 'Review deletion and service-copy choice.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind, summary: 'Request older uncompleted service-copy cleanup.' }], providerPreviews: [] };
    const state = { conversation: { version: 1 as const, conversationId: 'conversation-1', messages: [],
      expiresAt: '2026-08-10T12:00:00.000Z' }, pendingRequestId: null, locationAccess: 'coordinate_free' as const,
    trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: true,
    pendingTrainingProposal: proposal };
    vi.mocked(store.getActiveConversationState).mockResolvedValue(state);
    const result = { proposalRef: proposal.proposalRef, status: 'applied' as const, scheduleRevision: 8,
      changes: [{ index: 0, kind, status: 'applied' as const,
        message: 'Deletion applied. Service-copy cleanup was requested; removal is not yet confirmed.' }],
      providers: [], createdReferences: [] };
    const applyProposal = vi.fn().mockResolvedValue(result);
    const request = { proposalRef: proposal.proposalRef, permissionMode: proposal.permissionMode,
      conversationId: 'conversation-1', confirm: true };
    for (const revoked of [{ trainingDeliveryEnabled: false }, { trainingPlanChangesEnabled: false },
      { trainingPlansEnabled: false }, { conversation: { ...state.conversation, conversationId: 'new-chat' } }]) {
      vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, ...revoked });
      await expect(runApplyAssistantTrainingProposal(request, context, store, applyProposal)).rejects.toMatchObject({ code: 'aborted' });
      expect(applyProposal).not.toHaveBeenCalled();
    }
    vi.mocked(store.getActiveConversationState).mockResolvedValue(state);
    await expect(runApplyAssistantTrainingProposal({ ...request, confirm: false }, context, store, applyProposal))
      .resolves.toMatchObject({ status: 'dismissed' });
    expect(applyProposal).not.toHaveBeenCalled();
    vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, pendingTrainingProposal: undefined });
    await expect(runApplyAssistantTrainingProposal(request, context, store, applyProposal)).rejects.toMatchObject({ code: 'aborted' });
    expect(applyProposal).not.toHaveBeenCalled();
    const freshProposal = { ...proposal, proposalRef: 'fresh-deletion-preview' };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({ ...state, pendingTrainingProposal: freshProposal });
    applyProposal.mockResolvedValue({ ...result, proposalRef: freshProposal.proposalRef });
    await expect(runApplyAssistantTrainingProposal({ ...request, proposalRef: freshProposal.proposalRef }, context, store, applyProposal))
      .resolves.toMatchObject({ status: 'applied', changes: result.changes, providers: [] });
    expect(applyProposal).toHaveBeenCalledOnce();
    expect(applyProposal).toHaveBeenCalledWith({ uid: 'user-1',
      connectionId: 'first-party-assistant-v1:conversation-1',
      scopes: ['training-plans:read', 'training-plans:write', 'training-delivery:write'],
      arguments: { proposalRef: freshProposal.proposalRef, permissionMode: 'combined' } });
  });

  it('does not expose unexpected apply failures through the Assistant callable', async () => {
    const { store } = createDependencies();
    const proposal = { proposalRef: 'opaque-proposal', permissionMode: 'schedule' as const,
      expiresAtMs: Date.now() + 60_000, scheduleRevision: 7,
      summary: 'Create a workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'create-workout', summary: 'Create it.' }], providerPreviews: [] };
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation: { version: 1, conversationId: 'conversation-1', messages: [],
        expiresAt: '2026-08-10T12:00:00.000Z' }, pendingRequestId: null, locationAccess: 'coordinate_free',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false,
      pendingTrainingProposal: proposal,
    });
    const applyProposal = vi.fn().mockRejectedValue(new Error('private-provider-account-token'));

    const response = runApplyAssistantTrainingProposal({ proposalRef: proposal.proposalRef,
      permissionMode: proposal.permissionMode, conversationId: 'conversation-1', confirm: true }, context, store, applyProposal);
    await expect(response).rejects.toMatchObject({ code: 'internal',
      message: 'The Training proposal could not be applied safely.' });
    await expect(response).rejects.not.toThrow('private-provider-account-token');
  });

  it('returns Assistant quota status using Firestore role resolution in hosted mode', async () => {
    const getQuotaStatus = vi.fn().mockResolvedValue(quota);

    await expect(runGetAssistantQuotaStatus({
      auth: {
        uid: 'user-1',
        token: { stripeRole: 'basic' },
      },
      app: { appId: 'app-1' },
    }, getQuotaStatus)).resolves.toEqual(quota);

    expect(getQuotaStatus).toHaveBeenCalledWith('user-1');
  });

  it('uses callable role claims only in explicit Functions emulator mode', async () => {
    const originalFunctionsEmulator = process.env.FUNCTIONS_EMULATOR;
    process.env.FUNCTIONS_EMULATOR = 'true';
    const getQuotaStatus = vi.fn().mockResolvedValue(quota);

    try {
      await expect(runGetAssistantQuotaStatus({
        auth: {
          uid: 'user-1',
          token: {
            stripeRole: 'basic',
            gracePeriodUntil: '1775237359811',
          },
        },
        app: { appId: 'app-1' },
      }, getQuotaStatus)).resolves.toEqual(quota);

      expect(getQuotaStatus).toHaveBeenCalledWith('user-1', {
        role: 'basic',
        gracePeriodUntil: 1775237359811,
      });
    } finally {
      if (originalFunctionsEmulator === undefined) {
        delete process.env.FUNCTIONS_EMULATOR;
      } else {
        process.env.FUNCTIONS_EMULATOR = originalFunctionsEmulator;
      }
    }
  });

  it('checks the server-authoritative required legal agreements', async () => {
    const get = vi.fn()
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          acceptedPrivacyPolicy: true,
          acceptedDataPolicy: true,
          acceptedTos: true,
        }),
      })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          acceptedPrivacyPolicy: true,
          acceptedDataPolicy: false,
          acceptedTos: true,
        }),
      });
    const db = {
      doc: vi.fn(() => ({ get })),
    };

    await expect(assertAssistantLegalAccess('user-1', db as never))
      .resolves.toBeUndefined();
    await expect(assertAssistantLegalAccess('user-1', db as never))
      .rejects.toMatchObject({ code: 'permission-denied' });
    expect(db.doc).toHaveBeenCalledWith('users/user-1/legal/agreements');
  });

  it('keeps an explicit platform concurrency and instance cost bound', () => {
    expect(ASSISTANT_CALLABLE_OPTIONS).toMatchObject({
      concurrency: 10,
      maxInstances: 10,
      timeoutSeconds: 180,
    });
  });

  it('gives conversation changes enough memory for the shared Assistant runtime', () => {
    expect(RESET_ASSISTANT_CONVERSATION_OPTIONS.memory).toBe('512MiB');
    expect(APPLY_ASSISTANT_TRAINING_PROPOSAL_OPTIONS.memory).toBe('512MiB');
  });

  it('uses only allowlisted app origins for generated MCP links', () => {
    expect(resolveAssistantAppBaseUrl(context)).toBe('https://beta.quantified-self.io');
    expect(resolveAssistantAppBaseUrl({
      rawRequest: { get: () => 'https://attacker.example' },
    })).toBe('https://quantified-self.io');
    expect(resolveAssistantAppBaseUrl({
      rawRequest: { get: () => 'https://beta.quantified-self.io/path' },
    })).toBe('https://quantified-self.io');
  });

  it('authenticates, consumes quota, and saves a grounded turn', async () => {
    const { dependencies, store, reservation, conversation } = createDependencies();

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: '  How am I today?  ',
      timeZone: 'Europe/Helsinki',
      conversationId: 'conversation-1',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota,
      pendingRequestId: null,
    });

    expect(dependencies.assertLegalAccess).toHaveBeenCalledWith('user-1');
    expect(dependencies.reserveQuota).toHaveBeenCalledWith('user-1');
    expect(store.beginTurn).toHaveBeenCalledWith(
      'user-1',
      'conversation-1',
      REQUEST_ID,
      createAssistantRequestFingerprint(REQUEST_ID, 'How am I today?'),
      'coordinate_free',
      false, false, false, false, false, false, false, false, false);
    expect(dependencies.finalizeQuota).toHaveBeenCalledWith(reservation);
    expect(dependencies.answer).toHaveBeenCalledWith(expect.objectContaining({
      uid: 'user-1',
      appBaseUrl: 'https://beta.quantified-self.io',
      prompt: 'How am I today?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'coordinate_free',
      history: [],
      onBillableAttempt: expect.any(Function),
    }));
    expect(store.completeTurn).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ turnId: 'turn-1' }),
      expect.objectContaining({
        id: REQUEST_ID,
        role: 'user',
        text: 'How am I today?',
      }),
      expect.objectContaining({ role: 'assistant', text: 'Your readiness is 72 today.' }),
      undefined,
      undefined,
    );
  });

  it.each([
    { trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false },
    { trainingPlanChangesEnabled: false, trainingDeliveryEnabled: true },
    { trainingPlanChangesEnabled: true, trainingDeliveryEnabled: true },
  ])('accepts independent Training consent with omitted off switches: %j', async permissions => {
    const { dependencies, store, conversation } = createDependencies();
    const consent = { trainingPlansEnabled: true,
      ...(permissions.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
      ...(permissions.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}) };
    vi.mocked(store.beginTurn).mockResolvedValue({ kind: 'started', conversationId: conversation.conversationId,
      turnId: 'turn-1', history: [], locationAccess: 'coordinate_free', ...consent });
    vi.mocked(store.getActiveConversationState).mockResolvedValue({ conversation, pendingRequestId: null,
      locationAccess: 'coordinate_free', ...consent });
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.assertTrainingWriteAccess!();
      await input.onBillableAttempt();
      await input.assertTrainingWriteAccess!();
      return { answer: 'Review the proposal before applying.', evidence: [], toolNames: [] };
    });
    await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'Prepare a Training change.',
      timeZone: 'Europe/Helsinki', conversationId: conversation.conversationId,
      trainingPlansEnabled: true, ...permissions }, context, dependencies)).resolves.toMatchObject({ conversation });
    expect(store.getActiveConversationState).toHaveBeenCalledTimes(2);
    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(store.completeTurn).toHaveBeenCalledOnce();
  });

  it.each(['schedule', 'delivery', 'read', 'generation'] as const)('rejects %s consent changes during a Training read', async revoked => {
    const { dependencies, store, conversation } = createDependencies();
    const consent = { trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: true };
    vi.mocked(store.beginTurn).mockResolvedValue({ kind: 'started', conversationId: conversation.conversationId,
      turnId: 'turn-1', history: [], locationAccess: 'coordinate_free', ...consent });
    const current = { conversation, pendingRequestId: null, locationAccess: 'coordinate_free' as const, ...consent };
    const changed = { ...current, ...(revoked === 'generation' ? { conversation: { ...conversation, conversationId: 'new-chat' } }
      : revoked === 'read' ? { trainingPlansEnabled: undefined }
      : revoked === 'schedule' ? { trainingPlanChangesEnabled: undefined } : { trainingDeliveryEnabled: undefined }) };
    vi.mocked(store.getActiveConversationState).mockResolvedValueOnce(current).mockResolvedValue(changed);
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.assertTrainingWriteAccess!();
      await input.onBillableAttempt();
      await input.assertTrainingWriteAccess!();
      return { answer: 'Must not release this proposal.', evidence: [], toolNames: [] };
    });
    await expect(runAssistantChat({ requestId: REQUEST_ID, message: 'Prepare a Training change.',
      timeZone: 'Europe/Helsinki', conversationId: conversation.conversationId, ...consent }, context, dependencies))
      .rejects.toMatchObject({ code: 'aborted' });
    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(store.completeTurn).not.toHaveBeenCalled();
    expect(store.releaseTurn).toHaveBeenCalledOnce();
  });

  it('releases a pending Training preparation turn without finalizing its allowance', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.onBillableAttempt();
      throw new AssistantTrainingMetricsPreparingError(5);
    });
    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How is my Training load?',
      timeZone: 'Europe/Helsinki',
      conversationId: 'conversation-1',
    }, context, dependencies)).rejects.toMatchObject({
      code: 'unavailable',
      details: { reason: 'training_metrics_preparing', retryAfterSeconds: 5 },
    });
    expect(dependencies.answer).toHaveBeenCalledTimes(1);
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(store.releaseTurn).toHaveBeenCalledOnce();
    expect(store.completeTurn).not.toHaveBeenCalled();
  });

  it('does not charge pending Training preparation when releasing its reservation fails', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.onBillableAttempt();
      throw new AssistantTrainingMetricsPreparingError(5);
    });
    vi.mocked(dependencies.releaseQuota).mockRejectedValueOnce(new Error('Firestore unavailable'));

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How is my Training load?',
      timeZone: 'Europe/Helsinki',
      conversationId: 'conversation-1',
    }, context, dependencies)).rejects.toMatchObject({
      code: 'unavailable',
      details: { reason: 'training_metrics_preparing', retryAfterSeconds: 5 },
    });
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(store.releaseTurn).toHaveBeenCalledOnce();
  });

  it('returns a proposal retained by the authoritative conversation completion', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const proposal = {
      proposalRef: 'content-proposal-retained',
      kind: 'update_event_tags' as const,
      expiresAtMs: Date.parse('2026-08-03T12:10:00Z'),
      summary: 'Change tags on Running from 2026-08-03.',
      requiresConfirmation: true as const,
      arguments: { activityRef: 'activity-ref', expectedTags: ['Easy'], tags: ['Quality'] },
    };
    vi.mocked(store.completeTurn).mockResolvedValue({
      conversation,
      pendingContentProposal: proposal,
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'What else should I know?',
      timeZone: 'Europe/Helsinki',
      conversationId: 'conversation-1',
    }, context, dependencies)).resolves.toMatchObject({
      pendingContentProposal: proposal,
    });
  });

  it('binds explicit precise activity-location access through idempotency and runtime', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(store.beginTurn).mockResolvedValue({
      kind: 'started',
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      history: [],
      locationAccess: 'precise_activity',
    });

    await runAssistantChat({
      requestId: REQUEST_ID,
      message: 'Where was my biggest jump?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'precise_activity',
      conversationId: 'conversation-1',
    }, context, dependencies);

    expect(store.beginTurn).toHaveBeenCalledWith(
      'user-1',
      'conversation-1',
      REQUEST_ID,
      createAssistantRequestFingerprint(
        REQUEST_ID,
        'Where was my biggest jump?',
        'precise_activity',
      ),
      'precise_activity',
      false, false, false, false, false, false, false, false, false);
    expect(dependencies.answer).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Where was my biggest jump?',
      locationAccess: 'precise_activity',
    }));
  });

  it('binds notes access to the server-owned chat and rechecks the generation around private reads', async () => {
    const { dependencies, store, conversation } = createDependencies();
    vi.mocked(store.beginTurn).mockResolvedValue({ kind: 'started', conversationId: 'conversation-1', turnId: 'turn-1',
      history: [], locationAccess: 'coordinate_free', timelineNotesEnabled: true });
    vi.mocked(store.getActiveConversationState).mockResolvedValue({ conversation, pendingRequestId: REQUEST_ID,
      locationAccess: 'coordinate_free', timelineNotesEnabled: true });
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      expect(input.timelineNotesEnabled).toBe(true);
      await input.assertTimelineNotesAccess!();
      await input.onBillableAttempt();
      return { answer: 'User-reported context.', evidence: [], toolNames: ['query_timeline_notes'], visuals: [] };
    });
    const request = { requestId: REQUEST_ID, message: 'What did my note say?', timeZone: 'UTC',
      locationAccess: 'coordinate_free', timelineNotesEnabled: true, conversationId: 'conversation-1' };
    expect(await runAssistantChat(request, context, dependencies)).toMatchObject({ timelineNotesEnabled: true });
    expect(store.beginTurn).toHaveBeenCalledWith('user-1', 'conversation-1', REQUEST_ID,
      createAssistantRequestFingerprint(REQUEST_ID, request.message, 'coordinate_free', true), 'coordinate_free', true,
      false, false, false, false, false, false, false, false);
    vi.mocked(store.getActiveConversationState).mockResolvedValue({ conversation: { ...conversation, conversationId: 'new-chat' },
      pendingRequestId: null, locationAccess: 'coordinate_free', timelineNotesEnabled: false });
    await expect(runAssistantChat(request, context, dependencies)).rejects.toMatchObject({ code: 'aborted' });
  });

  it('rejects a replay under a different notes permission and malformed consent before work', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const request = { requestId: REQUEST_ID, message: 'Notes?', timeZone: 'UTC' };
    vi.mocked(store.findRequestState).mockResolvedValue({ kind: 'replayed', conversation,
      requestFingerprint: createAssistantRequestFingerprint(REQUEST_ID, request.message, 'coordinate_free', true) });
    await expect(runAssistantChat(request, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runAssistantChat({ ...request, timelineNotesEnabled: 'yes' }, context, dependencies))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    expect(dependencies.answer).not.toHaveBeenCalled();
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    await expect(runResetAssistantConversation({ locationAccess: 'precise_activity', timelineNotesEnabled: true, conversationId: null }, context, store))
      .resolves.toMatchObject({ timelineNotesEnabled: true });
    expect(store.resetConversation).toHaveBeenLastCalledWith('user-1', 'precise_activity', true, null,
      false, false, false, false, false, false, false, false);
  });

  it.each([undefined, '', ' ', 42, 'x'.repeat(121)])('rejects an unbound or malformed notes reset generation: %j', async conversationId => {
    const { store } = createDependencies();
    await expect(runResetAssistantConversation({ timelineNotesEnabled: true, conversationId }, context, store))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    expect(store.resetConversation).not.toHaveBeenCalled();
  });

  it('passes the expected notes generation to the transaction and reports stale consent safely', async () => {
    const { store } = createDependencies();
    vi.mocked(store.resetConversation).mockRejectedValue(new AssistantConversationStoreError('conversation_changed', 'Changed'));
    await expect(runResetAssistantConversation({ timelineNotesEnabled: true, conversationId: 'old-chat' }, context, store))
      .rejects.toMatchObject({ code: 'aborted' });
    expect(store.resetConversation).toHaveBeenCalledWith('user-1', 'coordinate_free', true, 'old-chat',
      false, false, false, false, false, false, false, false);
  });

  it('persists bounded server-owned visuals with the assistant message', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.onBillableAttempt();
      return {
        answer: 'Your HRV trend is shown below.',
        evidence: [],
        toolNames: ['get_sleep_trend'],
        visuals: [{
          kind: 'chart',
          title: 'Overnight HRV trend',
          chartType: 'line',
          xAxis: {
            type: 'time',
            label: 'Date',
            unit: null,
            timeZone: 'Europe/Helsinki',
          },
          series: [{
            label: 'Overnight HRV',
            unit: 'ms',
            points: [{ x: '2026-08-03T00:00:00.000Z', y: 52 }],
          }],
        }],
      };
    });

    await runAssistantChat({
      requestId: REQUEST_ID,
      message: 'Show my HRV trend.',
      timeZone: 'Europe/Helsinki',
    }, context, dependencies);

    expect(store.completeTurn).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        visuals: [expect.objectContaining({ kind: 'chart' })],
      }),
      undefined,
      undefined,
    );
  });

  it('rejects unknown Assistant location-access modes before reserving quota', async () => {
    const { dependencies } = createDependencies();

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'Where was my biggest jump?',
      timeZone: 'Europe/Helsinki',
      locationAccess: 'all_locations',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
  });

  it('requires accepted legal agreements before reserving quota or starting a turn', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(dependencies.assertLegalAccess).mockRejectedValue(new HttpsError(
      'permission-denied',
      'Complete onboarding before using the Assistant.',
    ));

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
  });

  it('releases an unused quota reservation when the conversation is busy', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(store.beginTurn).mockRejectedValue(new AssistantConversationStoreError(
      'turn_in_progress',
      'Another Assistant response is still in progress.',
    ));

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({
      code: 'aborted',
      details: { reason: 'turn_in_progress' },
    });
    expect(dependencies.reserveQuota).toHaveBeenCalledWith('user-1');
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
  });

  it('acknowledges an identical in-flight retry without returning an HTTP conflict', async () => {
    const { dependencies, store, reservation, conversation } = createDependencies();
    vi.mocked(store.beginTurn).mockResolvedValue({
      kind: 'pending',
      conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'How am I today?',
      ),
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota,
      pendingRequestId: REQUEST_ID,
    });

    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(dependencies.answer).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(store.releaseTurn).not.toHaveBeenCalled();
  });

  it('acknowledges an existing in-flight request before reserving its last quota slot', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const exhaustedQuota = {
      ...quota,
      successfulRequestCount: quota.limit - 1,
      activeRequestCount: 1,
      remainingCount: 0,
      blockedReason: 'limit_reached' as const,
    };
    vi.mocked(store.findRequestState).mockResolvedValue({
      kind: 'pending',
      conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'How am I today?',
      ),
    });
    vi.mocked(dependencies.getQuotaStatus).mockResolvedValue(exhaustedQuota);

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota: exhaustedQuota,
      pendingRequestId: REQUEST_ID,
    });

    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
  });

  it('does not acquire a turn lock when quota cannot be reserved', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(dependencies.reserveQuota).mockRejectedValue(new HttpsError(
      'resource-exhausted',
      'Assistant limit reached for this billing period.',
    ));

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'resource-exhausted' });

    expect(store.beginTurn).not.toHaveBeenCalled();
    expect(store.releaseTurn).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
  });

  it('clears a pending turn but does not refund a consumed model attempt', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.onBillableAttempt();
      throw new Error('model unavailable');
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'unavailable' });
    expect(store.releaseTurn).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ turnId: 'turn-1' }),
    );
    expect(dependencies.answer).toHaveBeenCalledTimes(2);
    expect(dependencies.finalizeQuota).toHaveBeenCalledTimes(1);
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
  });

  it('recovers one runtime setup failure without consuming another allowance', async () => {
    const { dependencies, store, conversation } = createDependencies();
    vi.mocked(dependencies.answer).mockRejectedValueOnce(
      new Error('MCP session setup unavailable'),
    );

    const request = {
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
      conversationId: 'conversation-1',
    };
    await expect(runAssistantChat(request, context, dependencies)).resolves.toEqual({
      conversation,
      quota,
      pendingRequestId: null,
    });
    expect(dependencies.reserveQuota).toHaveBeenCalledOnce();
    expect(dependencies.answer).toHaveBeenCalledTimes(2);
    expect(dependencies.finalizeQuota).toHaveBeenCalledTimes(1);
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(store.releaseTurn).not.toHaveBeenCalled();
  });

  it('releases a quota reservation when both runtime setup attempts fail', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(dependencies.answer).mockRejectedValue(
      new Error('MCP session setup unavailable'),
    );

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
      conversationId: 'conversation-1',
    }, context, dependencies)).rejects.toMatchObject({ code: 'unavailable' });

    expect(dependencies.answer).toHaveBeenCalledTimes(2);
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(store.releaseTurn).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ turnId: 'turn-1' }),
    );
  });

  it('retries a failed billable generation under the same finalized allowance', async () => {
    const { dependencies, store, conversation } = createDependencies();
    vi.mocked(dependencies.answer)
      .mockImplementationOnce(async input => {
        await input.onBillableAttempt();
        throw new Error('invalid model response');
      });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota,
      pendingRequestId: null,
    });

    expect(dependencies.answer).toHaveBeenCalledTimes(2);
    expect(dependencies.finalizeQuota).toHaveBeenCalledTimes(1);
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(store.releaseTurn).not.toHaveBeenCalled();
    expect(store.completeTurn).toHaveBeenCalledOnce();
  });

  it('does not retry when quota finalization itself fails', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(dependencies.finalizeQuota).mockRejectedValue(
      new Error('quota persistence unavailable'),
    );
    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'unavailable' });

    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(dependencies.finalizeQuota).toHaveBeenCalledOnce();
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(store.releaseTurn).toHaveBeenCalledOnce();
    expect(store.completeTurn).not.toHaveBeenCalled();
  });

  it('does not retry a permanent callable error from grounded work', async () => {
    const { dependencies, store, reservation } = createDependencies();
    vi.mocked(dependencies.answer).mockRejectedValue(new HttpsError(
      'permission-denied',
      'Grounded access denied.',
    ));

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'permission-denied' });

    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(store.releaseTurn).toHaveBeenCalledOnce();
  });

  it('does not retry a permanent Genkit provider error', async () => {
    const { dependencies, store } = createDependencies();
    const providerError = Object.assign(new Error('Invalid model request.'), {
      name: 'GenkitError',
      status: 'INVALID_ARGUMENT',
    });
    vi.mocked(dependencies.answer).mockImplementation(async input => {
      await input.onBillableAttempt();
      throw providerError;
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'unavailable' });

    expect(dependencies.answer).toHaveBeenCalledOnce();
    expect(dependencies.finalizeQuota).toHaveBeenCalledOnce();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(store.releaseTurn).toHaveBeenCalledOnce();
  });

  it('rejects invalid input before reserving quota', async () => {
    const { dependencies } = createDependencies();

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: '   ',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
      conversationId: '   ',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(dependencies.assertLegalAccess).not.toHaveBeenCalled();
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
  });

  it('rejects a missing or malformed request identifier before backend work', async () => {
    const { dependencies, store } = createDependencies();

    await expect(runAssistantChat({
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runAssistantChat({
      requestId: 'too short',
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(dependencies.assertLegalAccess).not.toHaveBeenCalled();
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
  });

  it('replays a completed request after it consumed the final quota slot', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const completedConversation = {
      ...conversation,
      messages: [
        { ...conversation.messages[0], id: REQUEST_ID },
        conversation.messages[1],
      ],
    };
    const exhaustedQuota = {
      ...quota,
      successfulRequestCount: quota.limit,
      remainingCount: 0,
      blockedReason: 'limit_reached' as const,
    };
    vi.mocked(dependencies.getQuotaStatus).mockResolvedValue(exhaustedQuota);
    vi.mocked(store.findRequestState).mockResolvedValue({
      kind: 'replayed',
      conversation: completedConversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'How am I today?',
      ),
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
      conversationId: 'conversation-1',
    }, context, dependencies)).resolves.toEqual({
      conversation: completedConversation,
      quota: exhaustedQuota,
      pendingRequestId: null,
    });

    expect(dependencies.getQuotaStatus).toHaveBeenCalledWith('user-1');
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
    expect(store.completeTurn).not.toHaveBeenCalled();
  });

  it('rechecks replay when the final quota slot completes during reservation', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const completedConversation = {
      ...conversation,
      messages: [
        { ...conversation.messages[0], id: REQUEST_ID },
        conversation.messages[1],
      ],
    };
    const exhaustedQuota = {
      ...quota,
      successfulRequestCount: quota.limit,
      remainingCount: 0,
      blockedReason: 'limit_reached' as const,
    };
    vi.mocked(store.findRequestState)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        kind: 'replayed',
        conversation: completedConversation,
        requestFingerprint: createAssistantRequestFingerprint(
          REQUEST_ID,
          'How am I today?',
        ),
      });
    vi.mocked(dependencies.reserveQuota).mockRejectedValue(new HttpsError(
      'resource-exhausted',
      'Assistant limit reached for this billing period.',
    ));
    vi.mocked(dependencies.getQuotaStatus).mockResolvedValue(exhaustedQuota);

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation: completedConversation,
      quota: exhaustedQuota,
      pendingRequestId: null,
    });

    expect(store.findRequestState).toHaveBeenCalledTimes(2);
    expect(store.beginTurn).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
  });

  it('rechecks a pending retry when its final quota slot is reserved concurrently', async () => {
    const { dependencies, store, conversation } = createDependencies();
    const exhaustedQuota = {
      ...quota,
      successfulRequestCount: quota.limit - 1,
      activeRequestCount: 1,
      remainingCount: 0,
      blockedReason: 'limit_reached' as const,
    };
    vi.mocked(store.findRequestState)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        kind: 'pending',
        conversation,
        requestFingerprint: createAssistantRequestFingerprint(
          REQUEST_ID,
          'How am I today?',
        ),
      });
    vi.mocked(dependencies.reserveQuota).mockRejectedValue(new HttpsError(
      'resource-exhausted',
      'Assistant limit reached for this billing period.',
    ));
    vi.mocked(dependencies.getQuotaStatus).mockResolvedValue(exhaustedQuota);

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota: exhaustedQuota,
      pendingRequestId: REQUEST_ID,
    });

    expect(store.findRequestState).toHaveBeenCalledTimes(2);
    expect(store.beginTurn).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
  });

  it('releases a reservation when the request completes before turn acquisition', async () => {
    const { dependencies, store, reservation, conversation } = createDependencies();
    vi.mocked(store.beginTurn).mockResolvedValue({
      kind: 'replayed',
      conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'How am I today?',
      ),
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).resolves.toEqual({
      conversation,
      quota,
      pendingRequestId: null,
    });

    expect(dependencies.reserveQuota).toHaveBeenCalledWith('user-1');
    expect(dependencies.releaseQuota).toHaveBeenCalledWith(reservation);
    expect(dependencies.getQuotaStatus).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
  });

  it('maps a completed-request quota refresh failure to a safe error', async () => {
    const { dependencies, store, conversation } = createDependencies();
    vi.mocked(store.findRequestState).mockResolvedValue({
      kind: 'replayed',
      conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'How am I today?',
      ),
    });
    vi.mocked(dependencies.getQuotaStatus).mockRejectedValue(
      new Error('firestore quota detail'),
    );

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'The Assistant could not answer right now. Please try again.',
    });

    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
  });

  it('rejects reuse of a completed request identifier for different text', async () => {
    const { dependencies, store, conversation } = createDependencies();
    vi.mocked(store.findRequestState).mockResolvedValue({
      kind: 'replayed',
      conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        REQUEST_ID,
        'Original question',
      ),
    });

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'Different question',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(dependencies.getQuotaStatus).not.toHaveBeenCalled();
    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
  });

  it('rejects a request identifier collision before model work', async () => {
    const { dependencies, store } = createDependencies();
    vi.mocked(store.findRequestState).mockRejectedValue(
      new AssistantConversationStoreError(
        'request_id_conflict',
        'The Assistant request identifier conflicts with a saved message.',
      ),
    );

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, context, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(dependencies.reserveQuota).not.toHaveBeenCalled();
    expect(dependencies.releaseQuota).not.toHaveBeenCalled();
    expect(dependencies.finalizeQuota).not.toHaveBeenCalled();
    expect(dependencies.answer).not.toHaveBeenCalled();
    expect(store.beginTurn).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const { dependencies } = createDependencies();

    await expect(runAssistantChat({
      requestId: REQUEST_ID,
      message: 'How am I today?',
      timeZone: 'UTC',
    }, { app: { appId: 'app-1' } }, dependencies))
      .rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('maps conversation load and reset failures to a safe callable error', async () => {
    const { store } = createDependencies();
    vi.mocked(store.getActiveConversationState).mockRejectedValue(new Error('firestore detail'));
    vi.mocked(store.resetConversation).mockRejectedValue(new Error('firestore detail'));

    await expect(runGetAssistantConversation(context, store))
      .rejects.toMatchObject({ code: 'unavailable' });
    await expect(runResetAssistantConversation({}, context, store))
      .rejects.toMatchObject({ code: 'unavailable' });
  });

  it('returns the owner-visible pending request identity with the conversation', async () => {
    const { store, conversation } = createDependencies();
    vi.mocked(store.getActiveConversationState).mockResolvedValue({
      conversation,
      pendingRequestId: REQUEST_ID,
      locationAccess: 'precise_activity',
    });

    await expect(runGetAssistantConversation(context, store)).resolves.toEqual({
      conversation,
      pendingRequestId: REQUEST_ID,
      locationAccess: 'precise_activity',
    });
  });

  it('starts a new server-owned conversation with the requested location boundary', async () => {
    const { store, conversation } = createDependencies();

    await expect(runResetAssistantConversation({
      locationAccess: 'precise_activity',
    }, context, store)).resolves.toEqual({ conversation });

    expect(store.resetConversation).toHaveBeenCalledWith(
      'user-1',
      'precise_activity',
      false,
      undefined, false, false, false, false, false, false, false, false);
  });

  it('rejects an unknown reset location boundary without replacing the conversation', async () => {
    const { store } = createDependencies();

    await expect(runResetAssistantConversation({
      locationAccess: 'all_locations',
    }, context, store)).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(store.resetConversation).not.toHaveBeenCalled();
  });
});
