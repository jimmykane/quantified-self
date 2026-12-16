import { describe, expect, it } from 'vitest';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import type {
  ApplyAssistantTrainingProposalResponse,
  AssistantEvidence,
  AssistantMessage,
  AssistantVisual,
} from '../../../shared/assistant.types';
import {
  ASSISTANT_MAX_REPLAY_RECEIPTS,
  AssistantConversationStoreError,
  createAssistantRequestFingerprint,
  createAssistantConversationStore,
  type AssistantTurnStart,
  type BegunAssistantTurn,
} from './conversation-store';

interface FakeDocumentReference {
  path: string;
  collection: (name: string) => {
    doc: (id: string) => FakeDocumentReference;
  };
  get: () => Promise<FakeSnapshot>;
  onSnapshot: (listener: (snapshot: FakeSnapshot) => void) => () => void;
}

interface FakeSnapshot {
  exists: boolean;
  data: () => Record<string, unknown> | undefined;
}

function createFirestoreHarness(watch?: 'silent' | 'throws') {
  const documents = new Map<string, Record<string, unknown>>();
  const listeners = new Map<string, Set<(snapshot: FakeSnapshot) => void>>();
  const snapshotFor = (path: string): FakeSnapshot => ({
    exists: documents.has(path),
    data: () => documents.get(path),
  });
  const documentRef = (path: string): FakeDocumentReference => ({
    path,
    collection: (name: string) => ({
      doc: (id: string) => documentRef(`${path}/${name}/${id}`),
    }),
    get: async () => snapshotFor(path),
    onSnapshot: listener => {
      if (watch === 'silent') return () => {};
      if (watch === 'throws') throw new Error('Watch unavailable');
      const current = listeners.get(path) ?? new Set();
      current.add(listener);
      listeners.set(path, current);
      listener(snapshotFor(path));
      return () => { current.delete(listener); };
    },
  });
  const transaction = {
    get: async (ref: FakeDocumentReference) => snapshotFor(ref.path),
    set: (ref: FakeDocumentReference, data: Record<string, unknown>) => {
      documents.set(ref.path, data);
      listeners.get(ref.path)?.forEach(listener => listener(snapshotFor(ref.path)));
    },
    update: (ref: FakeDocumentReference, data: Record<string, unknown>) => {
      documents.set(ref.path, { ...(documents.get(ref.path) ?? {}), ...data });
      listeners.get(ref.path)?.forEach(listener => listener(snapshotFor(ref.path)));
    },
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => documentRef(`${name}/${id}`),
    }),
    runTransaction: async <T>(handler: (value: typeof transaction) => Promise<T>) => (
      handler(transaction)
    ),
  };
  return { db, documents };
}

function message(
  id: string,
  role: AssistantMessage['role'],
  text: string,
): AssistantMessage {
  return {
    id,
    role,
    text,
    createdAt: '2026-08-03T12:00:00.000Z',
  };
}

function largeValidVisual(seed: string): AssistantVisual {
  return {
    kind: 'chart',
    title: 'Large deterministic chart',
    chartType: 'line',
    xAxis: {
      type: 'category',
      label: 'Period',
      unit: null,
      timeZone: null,
    },
    series: Array.from({ length: 4 }, (_, seriesIndex) => ({
      label: `Series ${seriesIndex}`,
      unit: 'ms',
      points: Array.from({ length: 72 }, (_, pointIndex) => ({
        x: `${seed}-${seriesIndex}-${pointIndex}-${'🔥'.repeat(45)}`,
        y: pointIndex,
      })),
    })),
  };
}

function largeValidEvidence(): AssistantEvidence[] {
  return Array.from({ length: 6 }, () => ({
    toolName: 't'.repeat(120),
    title: '🔥'.repeat(80),
    summary: '🔥'.repeat(150),
    facts: Array.from({ length: 6 }, () => ({
      label: '🔥'.repeat(40),
      value: '🔥'.repeat(80),
    })),
    links: Array.from({ length: 3 }, () => ({
      label: '🔥'.repeat(40),
      url: 'https://quantified-self.io/help',
    })),
  }));
}

function requireStartedTurn(turn: AssistantTurnStart): BegunAssistantTurn {
  expect(turn.kind).toBe('started');
  if (turn.kind !== 'started') {
    throw new Error('Expected a newly started Assistant turn.');
  }
  return turn;
}

describe('Assistant conversation store', () => {
  function cancellationHarness(watch?: 'silent' | 'throws') {
    const harness = createFirestoreHarness(watch);
    let time = Date.parse('2026-08-03T12:00:00Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
      now: () => new Date(time),
      createId: () => `id-${++sequence}`,
    });
    return { ...harness, store, advanceTime: (ms: number) => { time += ms; } };
  }

  it('records an early stop without creating a chat and rejects delayed registration for only that owner', async () => {
    const { store, documents, advanceTime } = cancellationHarness();
    const requestId = 'early-stop-request-001';
    const fingerprint = createAssistantRequestFingerprint(requestId, 'Question');
    await expect(store.cancelTurn('owner', { requestId })).resolves.toEqual({ status: 'stopped' });
    const receipt = documents.get('users/owner/assistantConversations/chat-cancellations');
    expect(documents.has('users/owner/assistantConversations/active')).toBe(false);
    await expect(store.findRequestState('owner', undefined, requestId, fingerprint))
      .rejects.toMatchObject({ code: 'turn_cancelled' });
    await expect(store.beginTurn('owner', undefined, requestId, fingerprint))
      .rejects.toMatchObject({ code: 'turn_cancelled' });
    await expect(store.beginTurn('another-owner', undefined, requestId, fingerprint))
      .resolves.toMatchObject({ kind: 'started' });

    advanceTime(60_000);
    await expect(store.cancelTurn('owner', { requestId })).resolves.toEqual({ status: 'stopped' });
    expect(documents.get('users/owner/assistantConversations/chat-cancellations')).toEqual(receipt);
    advanceTime(4 * 60_000);
    await expect(store.beginTurn('owner', undefined, requestId, fingerprint))
      .resolves.toMatchObject({ kind: 'started' });
  });

  it('aborts the watched lease and preserves the earlier chat when Stop wins', async () => {
    const { store } = cancellationHarness();
    const firstRequestId = 'completed-request-001';
    const firstQuestion = message(firstRequestId, 'user', 'Earlier question');
    const firstReply = message('reply-1', 'assistant', 'Earlier answer');
    const firstTurn = requireStartedTurn(await store.beginTurn('owner', undefined, firstRequestId,
      createAssistantRequestFingerprint(firstRequestId, firstQuestion.text, 'precise_activity'), 'precise_activity'));
    await store.completeTurn('owner', firstTurn, firstQuestion, firstReply);

    const requestId = 'cancel-second-request-001';
    const conversationId = firstTurn.conversationId;
    const turn = requireStartedTurn(await store.beginTurn('owner', conversationId, requestId,
      createAssistantRequestFingerprint(requestId, 'Question', 'precise_activity'), 'precise_activity'));
    const controller = new AbortController();
    const observer = store.observeTurn('owner', turn, controller);
    await observer.assertActive();

    await expect(store.cancelTurn('owner', { requestId, conversationId })).resolves.toEqual({ status: 'stopped' });
    await expect(observer.assertActive()).rejects.toMatchObject({ code: 'turn_lost' });
    observer.dispose();
    await expect(store.completeTurn('owner', turn, message(requestId, 'user', 'Question'), firstReply))
      .rejects.toMatchObject({ code: 'turn_lost' });
    const nextRequestId = 'next-fresh-request-001';
    await store.beginTurn('owner', conversationId, nextRequestId, undefined, 'precise_activity');
    await store.cancelTurn('owner', { requestId, conversationId });
    await store.releaseTurn('owner', turn);
    expect(await store.getActiveConversationState('owner')).toMatchObject({
      conversation: { conversationId, messages: [firstQuestion, firstReply] },
      locationAccess: 'precise_activity',
      pendingRequestId: nextRequestId,
    });
  });

  it('reports the saved reply when completion wins and leaves a replacement conversation alone', async () => {
    const { store, documents } = cancellationHarness();
    const requestId = 'completed-before-stop-001';
    const turn = requireStartedTurn(await store.beginTurn('owner', undefined, requestId,
      createAssistantRequestFingerprint(requestId, 'Question')));
    await store.completeTurn('owner', turn, message(requestId, 'user', 'Question'),
      message('answer', 'assistant', 'Answer'));
    await expect(store.cancelTurn('owner', { requestId, conversationId: turn.conversationId }))
      .resolves.toEqual({ status: 'completed' });
    const replacement = await store.resetConversation('owner');
    const nextRequestId = 'replacement-request-001';
    await store.beginTurn('owner', replacement.conversationId, nextRequestId);
    await expect(store.cancelTurn('owner', { requestId, conversationId: turn.conversationId }))
      .resolves.toEqual({ status: 'superseded' });
    expect(documents.has('users/owner/assistantConversations/chat-cancellations')).toBe(false);
    expect((await store.getActiveConversationState('owner')).pendingRequestId).toBe(nextRequestId);
  });

  it.each(['silent', 'throws'] as const)('checks the lease directly when the Firestore watch is %s', async watch => {
    const { store } = cancellationHarness(watch);
    const requestId = 'cancel-with-watch-unavailable';
    const turn = requireStartedTurn(await store.beginTurn('owner', undefined, requestId));
    const controller = new AbortController();
    const observer = store.observeTurn('owner', turn, controller);
    await expect(observer.assertActive()).resolves.toBeUndefined();
    await store.cancelTurn('owner', { requestId });
    await expect(observer.assertActive()).rejects.toMatchObject({ code: 'turn_lost' });
    expect(controller.signal.aborted).toBe(true);
    expect(() => observer.dispose()).not.toThrow();
  });

  it('keeps threshold access opt-in, binds retries and refuses a stale chat after reset', async () => {
    const harness = createFirestoreHarness(); let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-11-04T12:00:00Z'), createId: () => `threshold-chat-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }) });
    const original = await store.resetConversation('owner');
    expect((await store.getActiveConversationState('owner')).trainingThresholdsEnabled).toBeUndefined();
    const enabled = await store.resetConversation('owner', 'coordinate_free', false, original.conversationId,
      false, false, false, false, false, false, false, true);
    expect((await store.getActiveConversationState('owner')).trainingThresholdsEnabled).toBe(true);
    await expect(store.beginTurn('owner', enabled.conversationId)).rejects.toMatchObject({ code: 'conversation_changed' });
    const base = ['request', 'Set my cycling FTP to 220', 'coordinate_free', false, false, false, false, false, false, false, false] as const;
    expect(createAssistantRequestFingerprint(...base)).not.toBe(createAssistantRequestFingerprint(...base, true));
    await store.resetConversation('owner', 'coordinate_free', false, enabled.conversationId);
    expect((await store.getActiveConversationState('owner')).trainingThresholdsEnabled).toBeUndefined();
    await expect(store.beginTurn('owner', enabled.conversationId)).rejects.toMatchObject({ code: 'conversation_changed' });
  });
  it.each([true, false])('binds the first turn to the requested reflection choice %s', async enabled => {
    const harness = createFirestoreHarness();
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-10-06T12:00:00Z'), createId: () => 'fresh-reflection-chat',
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }) });
    const turn = requireStartedTurn(await store.beginTurn('owner', null, 'reflection-first-turn-request', 'fingerprint',
      'coordinate_free', false, false, false, false, false, false, true, enabled));
    expect(turn.reflectionChangesEnabled === true).toBe(enabled);
    expect((await store.getActiveConversationState('owner')).reflectionChangesEnabled === true).toBe(enabled);
    await expect(store.beginTurn('owner', turn.conversationId, 'reflection-changed-choice-request', 'fingerprint',
      'coordinate_free', false, false, false, false, false, false, true, !enabled))
      .rejects.toMatchObject({ code: 'conversation_changed' });
  });

  it('keeps manual-entry permission default-off for legacy chats and fences stale choices', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-10-01T12:00:00Z'), createId: () => `measurement-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }) });
    const legacy = await store.resetConversation('owner');
    expect((await store.getActiveConversationState('owner')).measurementChangesEnabled).not.toBe(true);
    const enabled = await store.resetConversation('owner', 'coordinate_free', false, legacy.conversationId, false, false, false, false, false, true);
    expect((await store.getActiveConversationState('owner')).measurementChangesEnabled).toBe(true);
    await expect(store.resetConversation('owner', 'coordinate_free', false, legacy.conversationId, false, false, false, false, false, false))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    await expect(store.beginTurn('owner', enabled.conversationId, 'request-123456789', 'fingerprint',
      'coordinate_free', false, false, false, false, false, false, false)).rejects.toMatchObject({ code: 'conversation_changed' });
  });
  it('fences independent reflection consent by generation and clears it on reset', async () => {
    const harness = createFirestoreHarness(); let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-10-06T12:00:00Z'), createId: () => `reflection-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }) });
    const legacy = await store.resetConversation('owner');
    expect((await store.getActiveConversationState('owner')).reflectionChangesEnabled).not.toBe(true);
    const enabled = await store.resetConversation('owner', 'coordinate_free', false, legacy.conversationId,
      false, false, false, false, false, false, true);
    expect((await store.getActiveConversationState('owner')).reflectionChangesEnabled).toBe(true);
    await expect(store.beginTurn('owner', enabled.conversationId, 'reflection-request-12345', 'fingerprint',
      'coordinate_free', false, false, false, false, false, false, false, false)).rejects.toMatchObject({ code: 'conversation_changed' });
    const disabled = await store.resetConversation('owner', 'coordinate_free', false, enabled.conversationId);
    await expect(store.resetConversation('owner', 'coordinate_free', false, enabled.conversationId,
      false, false, false, false, false, false, true)).rejects.toMatchObject({ code: 'conversation_changed' });
    expect((await store.getActiveConversationState('owner')).conversation?.conversationId).toBe(disabled.conversationId);
    expect((await store.getActiveConversationState('owner')).reflectionChangesEnabled).not.toBe(true);
  });

  it('cannot restore notes consent from a stale tab or delayed reset retry', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `notes-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const enabled = await store.resetConversation('owner', 'coordinate_free', true, null);
    const disabled = await store.resetConversation('owner', 'coordinate_free', false, enabled.conversationId);
    await expect(store.resetConversation('owner', 'precise_activity', true, enabled.conversationId))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    await expect(store.resetConversation('owner', 'coordinate_free', true, null))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    await expect(store.resetConversation('owner', 'coordinate_free', true))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    expect(await store.getActiveConversationState('owner')).toMatchObject({
      conversation: { conversationId: disabled.conversationId }, locationAccess: 'coordinate_free',
    });
    expect((await store.getActiveConversationState('owner')).timelineNotesEnabled).not.toBe(true);
  });

  it('accepts an explicit empty expectation for an expired chat, but not its stale generation', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-03T12:00:00Z');
    let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => now, createId: () => `notes-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const previous = await store.resetConversation('owner');
    now = new Date('2026-08-11T12:00:00Z');
    await expect(store.resetConversation('owner', 'coordinate_free', true, previous.conversationId))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    await expect(store.resetConversation('owner', 'coordinate_free', true, null)).resolves.toBeDefined();
    expect((await store.getActiveConversationState('owner')).timelineNotesEnabled).toBe(true);
  });

  it('keeps notes access server-owned, independent, retry-bound and fenced by the chat generation', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `notes-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const request = 'notes-request-00001';
    const fingerprint = createAssistantRequestFingerprint(request, 'Context?', 'precise_activity', true);
    expect(fingerprint).not.toBe(createAssistantRequestFingerprint(request, 'Context?', 'precise_activity'));
    expect(createAssistantRequestFingerprint(request, 'Context?', 'coordinate_free', false))
      .toBe(createAssistantRequestFingerprint(request, 'Context?'));
    await expect(store.beginTurn('owner', undefined, request, fingerprint, 'precise_activity', true))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    const chat = await store.resetConversation('owner', 'precise_activity', true, null);
    expect(await store.getActiveConversationState('owner')).toMatchObject({
      timelineNotesEnabled: true, locationAccess: 'precise_activity', conversation: { conversationId: chat.conversationId },
    });
    await expect(store.beginTurn('owner', chat.conversationId, request, fingerprint, 'precise_activity'))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    const begun = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, request, fingerprint, 'precise_activity', true));
    expect(begun.timelineNotesEnabled).toBe(true);
    await store.completeTurn('owner', begun, message(request, 'user', 'Context?'), message('answer', 'assistant', 'Reported context.'));
    expect(await store.findRequestState('owner', chat.conversationId, request, fingerprint)).toMatchObject({ kind: 'replayed' });
    // The lookup returns the authoritative receipt; the callable rejects mismatched request fingerprints.
    expect(await store.findRequestState('owner', chat.conversationId, request,
      createAssistantRequestFingerprint(request, 'Context?', 'precise_activity'))).toMatchObject({ requestFingerprint: fingerprint });
    const next = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, undefined, undefined, 'precise_activity', true));
    const reset = await store.resetConversation('owner', 'precise_activity', false);
    expect(reset.conversationId).not.toBe(chat.conversationId);
    expect((await store.getActiveConversationState('owner')).timelineNotesEnabled ?? false).toBe(false);
    expect((await store.getActiveConversationState('owner')).locationAccess).toBe('precise_activity');
    await expect(store.completeTurn('owner', next, message('user', 'user', 'Question'), message('answer', 'assistant', 'Stale context')))
      .rejects.toMatchObject({ code: 'turn_lost' });
    await store.resetConversation('owner');
    expect((await store.getActiveConversationState('owner')).locationAccess).toBe('coordinate_free');
    expect((await store.getActiveConversationState('another-owner')).timelineNotesEnabled ?? false).toBe(false);
  });
  it('keeps Training consent independent, generation-bound and replay-bound, and resets it for new chats', async () => {
    const harness = createFirestoreHarness(); let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `training-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const request = 'training-request-0001';
    const fingerprint = createAssistantRequestFingerprint(request, 'Plans?', 'coordinate_free', false, true);
    expect(fingerprint).not.toBe(createAssistantRequestFingerprint(request, 'Plans?', 'coordinate_free', true));
    await expect(store.beginTurn('owner', undefined, request, fingerprint, 'coordinate_free', false, true)).rejects.toMatchObject({ code: 'conversation_changed' });
    await expect(store.resetConversation('owner', 'coordinate_free', false, undefined, true)).rejects.toMatchObject({ code: 'conversation_changed' });
    const chat = await store.resetConversation('owner', 'coordinate_free', false, null, true);
    expect(await store.getActiveConversationState('owner')).toMatchObject({ trainingPlansEnabled: true });
    expect((await store.getActiveConversationState('owner')).timelineNotesEnabled).not.toBe(true);
    await expect(store.beginTurn('owner', chat.conversationId, request, fingerprint)).rejects.toMatchObject({ code: 'conversation_changed' });
    const begun = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, request, fingerprint, 'coordinate_free', false, true));
    await store.completeTurn('owner', begun, message(request, 'user', 'Plans?'), message('reply', 'assistant', 'Your current plan.'));
    expect(await store.findRequestState('owner', chat.conversationId, request, fingerprint)).toMatchObject({ kind: 'replayed', requestFingerprint: fingerprint });
    await store.resetConversation('owner');
    expect((await store.getActiveConversationState('owner')).trainingPlansEnabled).not.toBe(true);
    await expect(store.resetConversation('owner', 'coordinate_free', false, chat.conversationId, true)).rejects.toMatchObject({ code: 'conversation_changed' });
    expect((await store.getActiveConversationState('another')).trainingPlansEnabled).not.toBe(true);
  });

  it('persists one bounded Training proposal across reloads and clears it on dismissal', async () => {
    const harness = createFirestoreHarness(); let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `proposal-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const chat = await store.resetConversation('owner', 'coordinate_free', false, null, true, true, true);
    const request = 'training-proposal-0001';
    const fingerprint = createAssistantRequestFingerprint(request, 'Create a run', 'coordinate_free', false, true, true, true);
    const begun = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, request, fingerprint,
      'coordinate_free', false, true, true, true));
    const proposal = { proposalRef: 'opaque-proposal', permissionMode: 'combined' as const,
      expiresAtMs: Date.parse('2026-08-03T12:15:00Z'), scheduleRevision: 1,
      summary: 'Create and send one workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'create-workout', summary: 'Create one workout.' }],
      workoutReviews: [{ index: 0, before: null, after: { title: 'New run', localDate: '2026-08-04', destination: 'Standalone', lifecycle: 'planned' as const,
        structure: { version: 1 as const, sport: ActivityTypes.Running, nodes: [{ kind: 'step' as const, id: 'run', purpose: 'work' as const,
          ending: { kind: 'time' as const, seconds: 75.1234567890123 }, targets: [] }] } },
        compatibility: (['garmin', 'coros', 'wahoo', 'suunto'] as const).map(provider => ({ provider, before: null, after: 'exact' as const, issues: [] })) }],
      providerPreviews: [{ index: 1, provider: 'garmin' as const, targetType: 'workout' as const,
        action: 'send' as const, availability: 'ready' as const, timeZone: 'Europe/Helsinki',
        eligibleCount: 1, warningCount: 0, summary: 'Garmin is ready.' }] };
    await store.completeTurn('owner', begun, message(request, 'user', 'Create a run'),
      message('reply', 'assistant', 'Review the proposal.'), proposal);
    await expect(store.getActiveConversationState('owner')).resolves.toMatchObject({ pendingTrainingProposal: proposal });
    await expect(store.findRequestState('owner', chat.conversationId, request, fingerprint))
      .resolves.toMatchObject({ kind: 'replayed', pendingTrainingProposal: proposal });
    await store.clearTrainingProposal('owner', chat.conversationId, proposal.proposalRef);
    expect((await store.getActiveConversationState('owner')).pendingTrainingProposal).toBeUndefined();
    await expect(store.clearTrainingProposal('owner', chat.conversationId, proposal.proposalRef))
      .rejects.toMatchObject({ code: 'conversation_changed' });
  });

  it.each(['applied', 'partially_applied', 'dismissed'] as const)('retains a bounded, safe %s Training outcome for follow-ups', async status => {
    const harness = createFirestoreHarness(); let sequence = 0;
    let deletion = false;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `confirmation-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: deletion, shouldSkip: deletion }) });
    const chat = await store.resetConversation('owner', 'coordinate_free', false, null, true, true, true);
    const begun = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, true, true));
    const proposal = { proposalRef: 'private-reference', permissionMode: 'combined' as const,
      expiresAtMs: Date.parse('2026-08-03T12:15:00Z'), scheduleRevision: 1,
      summary: 'Create and send one workout.', requiresConfirmation: true as const,
      changes: [{ index: 0, kind: 'create-workout', summary: 'Create one workout.' }], providerPreviews: [] };
    await store.completeTurn('owner', begun, message('question', 'user', 'Create a workout for tomorrow'),
      { ...message('reply', 'assistant', 'Review the proposal.'), evidence: largeValidEvidence() }, proposal);
    const result: ApplyAssistantTrainingProposalResponse = { status, scheduleRevision: 2,
      changes: status === 'dismissed' ? [] : [{ index: 0, kind: 'create-workout', status: 'applied', message: 'SECRET authored payload' }],
      providers: status === 'dismissed' ? [] : Array.from({ length: 100 }, (_, index) => ({ index,
        provider: 'garmin', status: index === 0 && status === 'partially_applied' ? 'blocked' : 'queued', message: 'SECRET destination IDs' })) };
    deletion = true;
    await expect(store.clearTrainingProposal('owner', chat.conversationId, proposal.proposalRef, result))
      .rejects.toBeInstanceOf(AssistantConversationStoreError);
    deletion = false;
    await expect(store.clearTrainingProposal('another-owner', chat.conversationId, proposal.proposalRef, result))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    const following = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, true, true));
    await store.clearTrainingProposal('owner', chat.conversationId, proposal.proposalRef, result);
    const state = await store.getActiveConversationState('owner');
    const evidence = state.conversation?.messages[1].evidence ?? [];
    expect(evidence).toHaveLength(6);
    expect(evidence[5]).toMatchObject({ toolName: 'assistant_training_confirmation',
      summary: status === 'dismissed' ? 'Dismissed. Nothing was applied.' : `Confirmed Training change: ${status.replace('_', ' ')}.`,
      facts: expect.arrayContaining([{ label: 'Service requests', value: status === 'dismissed' ? 'None'
        : `garmin: ${status === 'partially_applied' ? 'mixed' : 'queued'} (100)` }]) });
    expect(JSON.stringify(evidence[5])).not.toMatch(/SECRET|private-reference/);
    expect(state.conversation?.expiresAt).toBe(chat.expiresAt);
    // A turn begun before Apply must not overwrite the newly recorded confirmation.
    expect(following.history[1].evidence).not.toEqual(evidence);
    await store.completeTurn('owner', following, message('follow-up', 'user', 'What happened?'), message('answer', 'assistant', 'Confirmed result.'));
    expect((await store.getActiveConversationState('owner')).conversation?.messages[1].evidence).toEqual(evidence);
    const afterConfirmation = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, true, true));
    expect(afterConfirmation.history[1].evidence).toEqual(evidence);
    await store.resetConversation('owner');
    await expect(store.clearTrainingProposal('owner', chat.conversationId, proposal.proposalRef, result))
      .rejects.toMatchObject({ code: 'conversation_changed' });
  });

  it('binds content permissions and one expiring proposal to the active generation', async () => {
    const harness = createFirestoreHarness(); let sequence = 0;
    const store = createAssistantConversationStore({ db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00Z'), createId: () => `content-${++sequence}`,
      getDeletionGuard: async () => ({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    });
    const chat = await store.resetConversation('owner', 'coordinate_free', true, null,
      false, false, false, true, true);
    const request = 'content-proposal-0001';
    const fingerprint = createAssistantRequestFingerprint(request, 'Create a note', 'coordinate_free', true,
      false, false, false, true, true);
    const begun = requireStartedTurn(await store.beginTurn('owner', chat.conversationId, request, fingerprint,
      'coordinate_free', true, false, false, false, true, true));
    const proposal = { proposalRef: '5b5aa348-50a3-4e62-a1fd-46a7e6dd639f',
      kind: 'create_timeline_note' as const, expiresAtMs: Date.parse('2026-08-03T12:10:00Z'),
      summary: 'Create Timeline note “Travel”.', requiresConfirmation: true as const,
      arguments: { mutationId: '11111111-1111-4111-8111-111111111111', category: 'travel' as const,
        title: 'Travel', details: null, startDate: '2026-08-03', endDate: '2026-08-04',
        timeZone: 'UTC', showOnCharts: true, color: 'default' as const } };
    const completed = await store.completeTurn('owner', begun, message(request, 'user', 'Create a note'),
      message('reply', 'assistant', 'Review the note.'), undefined, proposal);
    expect(completed.pendingContentProposal).toEqual(proposal);
    const followUpRequest = 'content-proposal-follow-up-0001';
    const followUp = requireStartedTurn(await store.beginTurn(
      'owner', chat.conversationId, followUpRequest,
      createAssistantRequestFingerprint(followUpRequest, 'What else?', 'coordinate_free', true,
        false, false, false, true, true),
      'coordinate_free', true, false, false, false, true, true,
    ));
    const completedFollowUp = await store.completeTurn(
      'owner', followUp, message(followUpRequest, 'user', 'What else?'),
      message('follow-up-reply', 'assistant', 'The proposal is still waiting for review.'),
    );
    expect(completedFollowUp.pendingContentProposal).toEqual(proposal);
    await expect(store.getActiveConversationState('owner')).resolves.toMatchObject({
      timelineNotesEnabled: true,
      activityTagChangesEnabled: true,
      timelineNoteChangesEnabled: true,
      pendingContentProposal: proposal,
    });
    await store.clearContentProposal('owner', chat.conversationId, proposal.proposalRef);
    expect((await store.getActiveConversationState('owner')).pendingContentProposal).toBeUndefined();
  });

  it('serializes turns and persists only a bounded completed history', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });

    let expectedConversationId: string | undefined;
    for (let index = 0; index < 7; index += 1) {
      const begun = requireStartedTurn(await store.beginTurn(
        'user-1',
        expectedConversationId,
      ));
      expectedConversationId = begun.conversationId;
      await expect(store.beginTurn('user-1', expectedConversationId))
        .rejects.toMatchObject({ code: 'turn_in_progress' });
      await store.completeTurn(
        'user-1',
        begun,
        message(`user-${index}`, 'user', `Question ${index}`),
        message(`assistant-${index}`, 'assistant', `Answer ${index}`),
      );
    }

    const conversation = await store.getActiveConversation('user-1');
    expect(conversation?.messages).toHaveLength(12);
    expect(conversation?.messages[0].text).toBe('Question 1');
    expect(conversation?.messages.at(-1)?.text).toBe('Answer 6');
  });

  it('evicts oldest completed pairs before a bounded visual transcript exceeds its byte budget', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `large-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });

    let conversationId: string | undefined;
    for (let index = 0; index < 6; index += 1) {
      const requestId = `large-request-${index.toString().padStart(4, '0')}`;
      const begun = requireStartedTurn(await store.beginTurn(
        'user-1',
        conversationId,
        requestId,
      ));
      conversationId = begun.conversationId;
      await store.completeTurn(
        'user-1',
        begun,
        message(requestId, 'user', `Question ${index}`),
        {
          ...message(`large-answer-${index}`, 'assistant', `Answer ${index}`),
          evidence: largeValidEvidence(),
          visuals: [largeValidVisual(`${index}`)],
        },
      );
    }

    const conversation = await store.getActiveConversation('user-1');
    expect(conversation?.messages.length).toBeLessThan(12);
    expect(conversation?.messages.length).toBeGreaterThanOrEqual(2);
    expect(conversation?.messages.at(-2)?.text).toBe('Question 5');
    expect(conversation?.messages.at(-1)?.text).toBe('Answer 5');
    await expect(store.findRequestState(
      'user-1',
      conversationId,
      'large-request-0000',
      createAssistantRequestFingerprint('large-request-0000', 'Question 0'),
    )).resolves.toMatchObject({ kind: 'replayed' });
  });

  it('exposes the pending client request only while its turn lease is active', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-03T12:00:00.000Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => now,
      createId: () => `generated-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const reset = await store.resetConversation('user-1');
    const requestId = 'assistant-request-pending-0001';

    await store.beginTurn('user-1', reset.conversationId, requestId);

    await expect(store.getActiveConversationState('user-1')).resolves.toEqual({
      conversation: expect.objectContaining({
        conversationId: reset.conversationId,
      }),
      pendingRequestId: requestId,
      locationAccess: 'coordinate_free',
    });

    now = new Date('2026-08-03T12:04:00.001Z');
    await expect(store.getActiveConversationState('user-1')).resolves.toEqual({
      conversation: expect.objectContaining({
        conversationId: reset.conversationId,
      }),
      pendingRequestId: null,
      locationAccess: 'coordinate_free',
    });
  });

  it('binds precise activity-location consent to a fresh conversation generation', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `location-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const conversation = await store.resetConversation(
      'user-1',
      'precise_activity',
    );

    await expect(store.getActiveConversationState('user-1')).resolves.toEqual({
      conversation,
      pendingRequestId: null,
      locationAccess: 'precise_activity',
    });
    await expect(store.beginTurn(
      'user-1',
      conversation.conversationId,
      'assistant-location-request-0001',
      createAssistantRequestFingerprint(
        'assistant-location-request-0001',
        'Where was my biggest jump?',
      ),
      'coordinate_free',
    )).rejects.toMatchObject({ code: 'conversation_changed' });

    const begun = requireStartedTurn(await store.beginTurn(
      'user-1',
      conversation.conversationId,
      'assistant-location-request-0001',
      createAssistantRequestFingerprint(
        'assistant-location-request-0001',
        'Where was my biggest jump?',
        'precise_activity',
      ),
      'precise_activity',
    ));
    expect(begun.locationAccess).toBe('precise_activity');
    expect(createAssistantRequestFingerprint(
      'assistant-location-request-0001',
      'Where was my biggest jump?',
    )).not.toBe(createAssistantRequestFingerprint(
      'assistant-location-request-0001',
      'Where was my biggest jump?',
      'precise_activity',
    ));
  });

  it('recognizes only an identical request as the already-running turn', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `generated-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const requestId = 'assistant-request-pending-duplicate';
    const requestFingerprint = createAssistantRequestFingerprint(
      requestId,
      'How am I today?',
    );
    const begun = requireStartedTurn(await store.beginTurn(
      'user-1',
      undefined,
      requestId,
      requestFingerprint,
    ));

    await expect(store.findRequestState(
      'user-1',
      begun.conversationId,
      requestId,
      requestFingerprint,
    )).resolves.toEqual({
      kind: 'pending',
      conversation: expect.objectContaining({
        conversationId: begun.conversationId,
      }),
      requestFingerprint,
    });

    await expect(store.beginTurn(
      'user-1',
      begun.conversationId,
      requestId,
      requestFingerprint,
    )).resolves.toEqual({
      kind: 'pending',
      conversation: expect.objectContaining({
        conversationId: begun.conversationId,
      }),
      requestFingerprint,
    });

    await expect(store.beginTurn(
      'user-1',
      begun.conversationId,
      requestId,
      createAssistantRequestFingerprint(requestId, 'A different question'),
    )).rejects.toMatchObject({ code: 'request_id_conflict' });

    await expect(store.findRequestState(
      'user-1',
      begun.conversationId,
      requestId,
      createAssistantRequestFingerprint(requestId, 'A different question'),
    )).rejects.toMatchObject({ code: 'request_id_conflict' });

    await expect(store.beginTurn(
      'user-1',
      begun.conversationId,
      'assistant-request-different-pending',
      createAssistantRequestFingerprint(
        'assistant-request-different-pending',
        'How am I today?',
      ),
    )).rejects.toMatchObject({ code: 'turn_in_progress' });
  });

  it('replays a completed client request without creating another turn lock', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const requestId = 'assistant-request-replay-0001';
    const begun = requireStartedTurn(await store.beginTurn(
      'user-1',
      undefined,
      requestId,
    ));
    const completed = await store.completeTurn(
      'user-1',
      begun,
      message(requestId, 'user', 'Question once'),
      message('assistant-once', 'assistant', 'Answer once'),
    );
    const storedConversation = harness.documents.get(
      'users/user-1/assistantConversations/active',
    );
    if (storedConversation) {
      delete storedConversation.replayReceipts;
      delete storedConversation.locationAccess;
    }

    const replayed = await store.beginTurn(
      'user-1',
      completed.conversation.conversationId,
      requestId,
    );

    expect(replayed).toEqual({
      kind: 'replayed',
      conversation: completed.conversation,
      requestFingerprint: createAssistantRequestFingerprint(
        requestId,
        'Question once',
      ),
    });
    expect(harness.documents.get(
      'users/user-1/assistantConversations/active',
    )?.pendingTurn).toBeNull();
    await expect(store.getActiveConversationState('user-1')).resolves.toMatchObject({
      locationAccess: 'coordinate_free',
    });
  });

  it('clears replay receipts when a new conversation generation replaces the old one', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const requestId = 'assistant-request-before-reset-0001';
    const begun = requireStartedTurn(await store.beginTurn(
      'user-1',
      undefined,
      requestId,
    ));
    await store.completeTurn(
      'user-1',
      begun,
      message(requestId, 'user', 'Question before reset'),
      message('assistant-before-reset', 'assistant', 'Answer before reset'),
    );

    const reset = await store.resetConversation('user-1');

    expect(reset.conversationId).not.toBe(begun.conversationId);
    expect(harness.documents.get(
      'users/user-1/assistantConversations/active',
    )?.replayReceipts).toEqual([]);
    await expect(store.findRequestState(
      'user-1',
      reset.conversationId,
      requestId,
      createAssistantRequestFingerprint(requestId, 'Question before reset'),
    )).resolves.toBeNull();
  });

  it('replays a completed request after its messages leave the transcript', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const originalRequestId = 'assistant-request-original-0001';
    let conversationId: string | undefined;
    for (let index = 0; index < 7; index += 1) {
      const requestId = index === 0
        ? originalRequestId
        : `assistant-request-later-${index.toString().padStart(4, '0')}`;
      const begun = requireStartedTurn(await store.beginTurn(
        'user-1',
        conversationId,
        requestId,
      ));
      conversationId = begun.conversationId;
      await store.completeTurn(
        'user-1',
        begun,
        message(requestId, 'user', `Question ${index}`),
        message(`assistant-response-${index}`, 'assistant', `Answer ${index}`),
      );
    }

    const activeConversation = await store.getActiveConversation('user-1');
    expect(activeConversation?.messages).toHaveLength(12);
    expect(activeConversation).not.toHaveProperty('replayReceipts');
    expect(activeConversation?.messages.some(
      savedMessage => savedMessage.id === originalRequestId,
    )).toBe(false);

    const replayed = await store.findRequestState(
      'user-1',
      conversationId,
      originalRequestId,
      createAssistantRequestFingerprint(originalRequestId, 'Question 0'),
    );
    expect(replayed).toEqual({
      kind: 'replayed',
      conversation: activeConversation,
      requestFingerprint: createAssistantRequestFingerprint(
        originalRequestId,
        'Question 0',
      ),
    });
    await expect(store.beginTurn(
      'user-1',
      conversationId,
      originalRequestId,
    )).resolves.toEqual(replayed);
    expect(harness.documents.get(
      'users/user-1/assistantConversations/active',
    )?.pendingTurn).toBeNull();
  });

  it('bounds replay receipts without retaining evicted prompt text', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    let conversationId: string | undefined;
    for (let index = 0; index <= ASSISTANT_MAX_REPLAY_RECEIPTS; index += 1) {
      const requestId = `assistant-request-${index.toString().padStart(6, '0')}`;
      const begun = requireStartedTurn(await store.beginTurn(
        'user-1',
        conversationId,
        requestId,
      ));
      conversationId = begun.conversationId;
      await store.completeTurn(
        'user-1',
        begun,
        message(requestId, 'user', `Sensitive prompt ${index}`),
        message(`assistant-response-${index}`, 'assistant', `Answer ${index}`),
      );
    }

    const stored = harness.documents.get(
      'users/user-1/assistantConversations/active',
    );
    const receipts = stored?.replayReceipts as Array<Record<string, unknown>>;
    expect(receipts).toHaveLength(ASSISTANT_MAX_REPLAY_RECEIPTS);
    expect(receipts[0]?.requestId).toBe('assistant-request-000001');
    expect(receipts.at(-1)?.requestId).toBe(
      `assistant-request-${ASSISTANT_MAX_REPLAY_RECEIPTS.toString().padStart(6, '0')}`,
    );
    expect(JSON.stringify(receipts)).not.toContain('Sensitive prompt');
  });

  it('retains replay receipts while newer turns keep the conversation generation active', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-01T12:00:00.000Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => now,
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const oldRequestId = 'assistant-request-expiring-0001';
    const firstTurn = requireStartedTurn(await store.beginTurn(
      'user-1',
      undefined,
      oldRequestId,
    ));
    await store.completeTurn(
      'user-1',
      firstTurn,
      {
        ...message(oldRequestId, 'user', 'Old question'),
        createdAt: now.toISOString(),
      },
      {
        ...message('old-response', 'assistant', 'Old answer'),
        createdAt: now.toISOString(),
      },
    );

    now = new Date('2026-08-07T12:00:00.000Z');
    const keepAliveTurn = requireStartedTurn(await store.beginTurn(
      'user-1',
      firstTurn.conversationId,
      'assistant-request-keepalive-0001',
    ));
    await store.completeTurn(
      'user-1',
      keepAliveTurn,
      {
        ...message('assistant-request-keepalive-0001', 'user', 'New question'),
        createdAt: now.toISOString(),
      },
      {
        ...message('new-response', 'assistant', 'New answer'),
        createdAt: now.toISOString(),
      },
    );

    now = new Date('2026-08-08T12:00:00.001Z');
    await expect(store.getActiveConversation('user-1')).resolves.not.toBeNull();
    await expect(store.findRequestState(
      'user-1',
      firstTurn.conversationId,
      oldRequestId,
      createAssistantRequestFingerprint(oldRequestId, 'Old question'),
    )).resolves.toMatchObject({
      kind: 'replayed',
      requestFingerprint: createAssistantRequestFingerprint(
        oldRequestId,
        'Old question',
      ),
    });
  });

  it('rejects a request identifier that collides with a saved assistant message', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const begun = requireStartedTurn(await store.beginTurn('user-1'));
    const completed = await store.completeTurn(
      'user-1',
      begun,
      message('assistant-request-original-0001', 'user', 'Question once'),
      message('assistant-response-original-0001', 'assistant', 'Answer once'),
    );

    await expect(store.beginTurn(
      'user-1',
      completed.conversation.conversationId,
      'assistant-response-original-0001',
    )).rejects.toMatchObject({ code: 'request_id_conflict' });
    expect(harness.documents.get(
      'users/user-1/assistantConversations/active',
    )?.pendingTurn).toBeNull();
  });

  it('does not let an old in-flight response resurrect a reset conversation', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const begun = requireStartedTurn(await store.beginTurn('user-1'));
    const reset = await store.resetConversation('user-1');

    await expect(store.completeTurn(
      'user-1',
      begun,
      message('old-user', 'user', 'Old question'),
      message('old-assistant', 'assistant', 'Old answer'),
    )).rejects.toMatchObject({ code: 'turn_lost' });
    expect((await store.getActiveConversation('user-1'))?.conversationId)
      .toBe(reset.conversationId);
    expect((await store.getActiveConversation('user-1'))?.messages).toEqual([]);
  });

  it('extends retention only after a turn completes', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-01T12:00:00.000Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => now,
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const reset = await store.resetConversation('user-1');
    const originalExpiry = reset.expiresAt;

    now = new Date('2026-08-02T12:00:00.000Z');
    const releasedTurn = requireStartedTurn(await store.beginTurn(
      'user-1',
      reset.conversationId,
    ));
    await store.releaseTurn('user-1', releasedTurn);
    expect((await store.getActiveConversation('user-1'))?.expiresAt)
      .toBe(originalExpiry);

    const completedTurn = requireStartedTurn(await store.beginTurn(
      'user-1',
      reset.conversationId,
    ));
    const completed = await store.completeTurn(
      'user-1',
      completedTurn,
      message('completed-user', 'user', 'Completed question'),
      message('completed-assistant', 'assistant', 'Completed answer'),
    );
    expect(completed.conversation.expiresAt).toBe('2026-08-09T12:00:00.000Z');
  });

  it('keeps a nearly expired conversation alive for the pending-turn lease only', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-01T12:00:00.000Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => now,
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const reset = await store.resetConversation('user-1');

    now = new Date('2026-08-08T11:59:00.000Z');
    const begun = requireStartedTurn(await store.beginTurn(
      'user-1',
      reset.conversationId,
    ));
    expect((await store.getActiveConversation('user-1'))?.expiresAt)
      .toBe('2026-08-08T12:03:00.000Z');

    await store.releaseTurn('user-1', begun);
    expect((await store.getActiveConversation('user-1'))?.expiresAt)
      .toBe('2026-08-08T12:03:00.000Z');
  });

  it('preserves a valid turn lock when the reader clock trails the writer', async () => {
    const harness = createFirestoreHarness();
    let now = new Date('2026-08-03T12:00:01.000Z');
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => now,
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const begun = requireStartedTurn(await store.beginTurn('user-1'));

    now = new Date('2026-08-03T12:00:00.000Z');

    await expect(store.beginTurn('user-1', begun.conversationId))
      .rejects.toMatchObject({ code: 'turn_in_progress' });
  });

  it('does not let malformed or impossible persisted lease data lock the conversation', async () => {
    const harness = createFirestoreHarness();
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
      }),
    });
    const reset = await store.resetConversation('user-1');
    const path = 'users/user-1/assistantConversations/active';
    const stored = harness.documents.get(path);
    harness.documents.set(path, {
      ...stored,
      pendingTurn: {
        id: 'malformed-turn',
        expiresAtMs: Date.parse('2026-08-03T12:04:30.001Z'),
      },
    });

    await expect(store.beginTurn('user-1', reset.conversationId)).resolves.toMatchObject({
      conversationId: reset.conversationId,
      turnId: 'id-2',
    });
  });

  it('fails closed when account deletion has started', async () => {
    const harness = createFirestoreHarness();
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      getDeletionGuard: async () => ({
        userExists: false,
        deletionInProgress: true,
        shouldSkip: true,
      }),
    });

    await expect(store.beginTurn('user-1')).rejects.toBeInstanceOf(
      AssistantConversationStoreError,
    );
    expect(harness.documents.size).toBe(0);
  });

  it('does not rewrite a turn lock after account deletion starts', async () => {
    const harness = createFirestoreHarness();
    let deletionStarted = false;
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: !deletionStarted,
        deletionInProgress: deletionStarted,
        shouldSkip: deletionStarted,
      }),
    });
    const begun = requireStartedTurn(await store.beginTurn('user-1'));
    const storedBeforeRelease = harness.documents.get(
      'users/user-1/assistantConversations/active',
    );
    deletionStarted = true;

    await expect(store.releaseTurn('user-1', begun))
      .rejects.toMatchObject({ code: 'user_deleted' });
    expect(harness.documents.get(
      'users/user-1/assistantConversations/active',
    )).toBe(storedBeforeRelease);
    expect(storedBeforeRelease?.pendingTurn).toMatchObject({ id: begun.turnId });
  });

  it('does not return a saved conversation after account deletion starts', async () => {
    const harness = createFirestoreHarness();
    let deletionStarted = false;
    let sequence = 0;
    const store = createAssistantConversationStore({
      db: () => harness.db as never,
      now: () => new Date('2026-08-03T12:00:00.000Z'),
      createId: () => `id-${++sequence}`,
      getDeletionGuard: async () => ({
        userExists: !deletionStarted,
        deletionInProgress: deletionStarted,
        shouldSkip: deletionStarted,
      }),
    });
    await store.resetConversation('user-1');
    deletionStarted = true;

    await expect(store.getActiveConversation('user-1')).resolves.toBeNull();
  });
});
