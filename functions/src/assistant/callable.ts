import { handleTemplateTool, isPlanEnrollmentProposal } from '../mcp/plan-templates.service';
import { applyTrainingGoalChange, isTrainingGoalProposal } from '../mcp/training-goals.service';
import { randomUUID } from 'node:crypto';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import {
  ASSISTANT_MAX_MESSAGE_CHARS,
  isAssistantLocationAccess,
  isValidAssistantRequestId,
  type AssistantChatRequest,
  type AssistantChatResponse,
  type AssistantLocationAccess,
  type AssistantMessage,
  type ApplyAssistantContentProposalRequest,
  type ApplyAssistantContentProposalResponse,
  type AssistantQuotaStatusResponse,
  type ApplyAssistantTrainingProposalRequest,
  type ApplyAssistantTrainingProposalResponse,
  type CancelAssistantChatRequest,
  type CancelAssistantChatResponse,
  type GetAssistantConversationResponse,
  type ResetAssistantConversationRequest,
  type ResetAssistantConversationResponse,
} from '../../../shared/assistant.types';
import { isValidIanaTimeZone } from '../../../shared/event-stat-aggregation';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../utils';
import {
  finalizeAssistantQuotaReservation,
  getAssistantQuotaStatus as getAssistantQuotaStatusForUser,
  releaseAssistantQuotaReservation,
  reserveAssistantQuotaForRequest,
  type AssistantQuotaReservation,
  type AssistantUserRoleContext,
} from './quota';
import {
  AssistantConversationStoreError,
  assistantConversationStore,
  createAssistantRequestFingerprint,
  type AssistantConversationStore,
  type AssistantRequestState,
  type BegunAssistantTurn,
  type ReplayedAssistantTurn,
} from './conversation-store';
import {
  assistantRuntime,
  getAssistantRuntimeErrorReason,
  getAssistantRuntimeErrorToolName,
  getAssistantRuntimeToolFailureDiagnostic,
  type AssistantRuntimeResult,
} from './runtime';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { applyTrainingChanges } from '../mcp/training-plans-write.service';
import { applySavedWorkoutChange, isWorkoutLibraryProposalRef } from '../mcp/workout-library-write.service';
import { MCP_OAUTH_SCOPES } from '../mcp/oauth.service';
import { McpDataError } from '../mcp/data.service';
import { createMcpDataService } from '../mcp/data.service';
import { AssistantTrainingMetricsPreparingError } from './mcp-session';

interface AssistantCallableContext {
  auth?: {
    uid: string;
    token?: Record<string, unknown>;
  } | null;
  app?: unknown;
  rawRequest?: {
    get: (name: string) => string | undefined;
  };
}

const ASSISTANT_PRODUCTION_APP_BASE_URL = 'https://quantified-self.io';
const ASSISTANT_GROUNDED_ANSWER_ATTEMPT_LIMIT = 2;
const ASSISTANT_HOSTED_APP_ORIGINS = new Set([
  ASSISTANT_PRODUCTION_APP_BASE_URL,
  'https://beta.quantified-self.io',
]);

export interface AssistantCallableDependencies {
  assertLegalAccess: (uid: string) => Promise<void>;
  getQuotaStatus: typeof getAssistantQuotaStatusForUser;
  reserveQuota: typeof reserveAssistantQuotaForRequest;
  finalizeQuota: typeof finalizeAssistantQuotaReservation;
  releaseQuota: typeof releaseAssistantQuotaReservation;
  conversationStore: AssistantConversationStore;
  answer: (input: {
    uid: string;
    appBaseUrl: string;
    prompt: string;
    timeZone: string;
    locationAccess: AssistantLocationAccess;
    timelineNotesEnabled?: boolean;
    activityTagChangesEnabled?: boolean;
    timelineNoteChangesEnabled?: boolean;
    measurementChangesEnabled?: boolean;
    reflectionChangesEnabled?: boolean;
    trainingThresholdsEnabled?: boolean;
    trainingPlansEnabled?: boolean;
    trainingPlanChangesEnabled?: boolean;
    trainingDeliveryEnabled?: boolean;
    conversationId?: string;
    assertTrainingPlansAccess?: () => Promise<void>;
    assertTrainingWriteAccess?: () => Promise<void>;
    assertTimelineNotesAccess?: () => Promise<void>;
    assertContentWriteAccess?: (kind: 'activity_tags' | 'timeline_notes' | 'measurements' | 'reflections' | 'thresholds') => Promise<void>;
    history: AssistantMessage[];
    onBillableAttempt: () => Promise<void>;
    abortSignal: AbortSignal;
  }) => Promise<AssistantRuntimeResult>;
  createId: () => string;
  now: () => Date;
}

import { assertAssistantLegalAccess } from './access';
export { assertAssistantLegalAccess } from './access';

const defaultDependencies: AssistantCallableDependencies = {
  assertLegalAccess: assertAssistantLegalAccess,
  getQuotaStatus: getAssistantQuotaStatusForUser,
  reserveQuota: reserveAssistantQuotaForRequest,
  finalizeQuota: finalizeAssistantQuotaReservation,
  releaseQuota: releaseAssistantQuotaReservation,
  conversationStore: assistantConversationStore,
  answer: input => assistantRuntime.answer(input),
  createId: () => randomUUID(),
  now: () => new Date(),
};

function requireAuthenticatedUid(context: AssistantCallableContext | undefined): string {
  if (!context?.auth?.uid) {
    throw new HttpsError(
      'unauthenticated',
      'The function must be called while authenticated.',
    );
  }
  enforceAppCheck(context);
  return context.auth.uid;
}

function shouldUseCallableTokenForQuotaRoleContext(): boolean {
  // Hosted calls always resolve roles from Firestore. Explicit Functions emulator
  // mode may use local Auth claims so local accounts can exercise each plan.
  return process.env.FUNCTIONS_EMULATOR === 'true' && process.env.QS_BILLING_LOCAL !== 'true';
}

function parseGracePeriodUntilClaim(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsedValue = Number(value);
    return Number.isFinite(parsedValue) ? parsedValue : undefined;
  }
  return undefined;
}

function buildQuotaRoleContextFromCallableAuth(
  auth: AssistantCallableContext['auth'],
): AssistantUserRoleContext | null {
  const role = auth?.token?.stripeRole;
  if (typeof role !== 'string' || !role.trim()) {
    return null;
  }
  const gracePeriodUntil = parseGracePeriodUntilClaim(auth?.token?.gracePeriodUntil);
  return gracePeriodUntil === undefined
    ? { role }
    : { role, gracePeriodUntil };
}

function resolveCallableQuotaRoleContext(
  context: AssistantCallableContext | undefined,
): AssistantUserRoleContext | null {
  return shouldUseCallableTokenForQuotaRoleContext()
    ? buildQuotaRoleContextFromCallableAuth(context?.auth)
    : null;
}

export function resolveAssistantAppBaseUrl(
  context: AssistantCallableContext | undefined,
): string {
  const originHeader = `${context?.rawRequest?.get('origin') || ''}`.trim();
  if (!originHeader || originHeader.length > 200) {
    return ASSISTANT_PRODUCTION_APP_BASE_URL;
  }
  try {
    const parsed = new URL(originHeader);
    if (originHeader !== parsed.origin) {
      return ASSISTANT_PRODUCTION_APP_BASE_URL;
    }
    if (ASSISTANT_HOSTED_APP_ORIGINS.has(parsed.origin)) {
      return parsed.origin;
    }
    if (
      process.env.FUNCTIONS_EMULATOR === 'true'
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && parsed.port
    ) {
      return parsed.origin;
    }
  } catch {
    // Fall back to production for missing or malformed client origins.
  }
  return ASSISTANT_PRODUCTION_APP_BASE_URL;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function parseAssistantLocationAccess(value: unknown): AssistantLocationAccess {
  if (value === undefined) {
    return 'coordinate_free';
  }
  if (!isAssistantLocationAccess(value)) {
    throw new HttpsError(
      'invalid-argument',
      'locationAccess must be coordinate_free or precise_activity.',
    );
  }
  return value;
}

function parseOptionalDataAccess(value: unknown, name: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new HttpsError('invalid-argument', `${name} must be a boolean.`);
  return value;
}

function parseAssistantChatRequest(value: unknown): AssistantChatRequest {
  const data = asRecord(value);
  if (!isValidAssistantRequestId(data.requestId)) {
    throw new HttpsError(
      'invalid-argument',
      'requestId must be an opaque identifier containing 16 to 120 letters, numbers, hyphens, or underscores.',
    );
  }
  if (typeof data.message !== 'string') {
    throw new HttpsError('invalid-argument', 'message is required.');
  }
  const message = data.message.trim();
  if (!message || message.length > ASSISTANT_MAX_MESSAGE_CHARS) {
    throw new HttpsError(
      'invalid-argument',
      `message must contain 1 to ${ASSISTANT_MAX_MESSAGE_CHARS} characters.`,
    );
  }
  if (typeof data.timeZone !== 'string') {
    throw new HttpsError('invalid-argument', 'timeZone is required.');
  }
  const timeZone = data.timeZone.trim();
  if (!timeZone || timeZone.length > 80) {
    throw new HttpsError(
      'invalid-argument',
      'timeZone must be a valid IANA time zone of at most 80 characters.',
    );
  }
  if (!isValidIanaTimeZone(timeZone)) {
    throw new HttpsError(
      'invalid-argument',
      'timeZone must be a valid IANA time zone of at most 80 characters.',
    );
  }
  const conversationId = typeof data.conversationId === 'string'
    ? data.conversationId.trim()
    : data.conversationId;
  if (conversationId !== undefined
    && (typeof conversationId !== 'string'
      || conversationId.length < 1
      || conversationId.length > 120)) {
    throw new HttpsError(
      'invalid-argument',
      'conversationId must contain 1 to 120 characters.',
    );
  }
  const trainingPlansEnabled = parseOptionalDataAccess(data.trainingPlansEnabled, 'trainingPlansEnabled');
  const trainingPlanChangesEnabled = parseOptionalDataAccess(data.trainingPlanChangesEnabled, 'trainingPlanChangesEnabled');
  const trainingDeliveryEnabled = parseOptionalDataAccess(data.trainingDeliveryEnabled, 'trainingDeliveryEnabled');
  const activityTagChangesEnabled = parseOptionalDataAccess(data.activityTagChangesEnabled, 'activityTagChangesEnabled');
  const timelineNoteChangesEnabled = parseOptionalDataAccess(data.timelineNoteChangesEnabled, 'timelineNoteChangesEnabled');
  const measurementChangesEnabled = parseOptionalDataAccess(data.measurementChangesEnabled, 'measurementChangesEnabled');
  const reflectionChangesEnabled = parseOptionalDataAccess(data.reflectionChangesEnabled, 'reflectionChangesEnabled');
  const trainingThresholdsEnabled = parseOptionalDataAccess(data.trainingThresholdsEnabled, 'trainingThresholdsEnabled');
  const timelineNotesEnabled = parseOptionalDataAccess(data.timelineNotesEnabled, 'timelineNotesEnabled');
  if ((trainingPlanChangesEnabled || trainingDeliveryEnabled) && !trainingPlansEnabled) {
    throw new HttpsError('invalid-argument', 'Training plans read access is required before enabling Training changes.');
  }
  if (timelineNoteChangesEnabled && !timelineNotesEnabled) {
    throw new HttpsError('invalid-argument', 'Timeline notes read access is required before enabling note changes.');
  }
  return {
    requestId: data.requestId,
    message,
    timeZone,
    locationAccess: parseAssistantLocationAccess(data.locationAccess),
    timelineNotesEnabled,
    activityTagChangesEnabled,
    timelineNoteChangesEnabled,
    measurementChangesEnabled,
    reflectionChangesEnabled,
    trainingThresholdsEnabled,
    trainingPlansEnabled,
    trainingPlanChangesEnabled,
    trainingDeliveryEnabled,
    ...(conversationId
      ? { conversationId }
      : {}),
  };
}

function mapConversationStoreError(error: AssistantConversationStoreError): HttpsError {
  if (error.code === 'user_deleted') {
    return new HttpsError('permission-denied', 'The Assistant is unavailable for this account.');
  }
  if (error.code === 'turn_in_progress') {
    return new HttpsError('aborted', error.message, { reason: error.code });
  }
  if (error.code === 'request_id_conflict') {
    return new HttpsError('invalid-argument', error.message);
  }
  if (error.code === 'turn_cancelled') {
    return new HttpsError('cancelled', error.message);
  }
  if (error.code === 'cancellation_limit') {
    return new HttpsError('resource-exhausted', error.message);
  }
  return new HttpsError(
    'aborted',
    'The conversation changed. Reload it and try again.',
    { reason: error.code },
  );
}

function mapAssistantError(error: unknown): HttpsError {
  if (error instanceof HttpsError) {
    return error;
  }
  if (error instanceof AssistantConversationStoreError) {
    return mapConversationStoreError(error);
  }
  return new HttpsError(
    'unavailable',
    'The Assistant could not answer right now. Please try again.',
  );
}

function assertRequestFingerprintMatchesInput(
  requestState: Pick<ReplayedAssistantTurn, 'requestFingerprint'>,
  input: AssistantChatRequest,
): void {
  if (requestState.requestFingerprint !== createAssistantRequestFingerprint(
    input.requestId,
    input.message,
    input.locationAccess,
    input.timelineNotesEnabled,
    input.trainingPlansEnabled,
    input.trainingPlanChangesEnabled,
    input.trainingDeliveryEnabled,
    input.activityTagChangesEnabled,
    input.timelineNoteChangesEnabled,
    input.measurementChangesEnabled,
    input.reflectionChangesEnabled,
    input.trainingThresholdsEnabled,
  )) {
    throw new HttpsError(
      'invalid-argument',
      'requestId was already used for a different Assistant message.',
    );
  }
}

function isRetryableGroundedAnswerError(error: unknown): boolean {
  if (error instanceof AssistantTrainingMetricsPreparingError) {
    return false;
  }
  if (error instanceof AssistantConversationStoreError) {
    return false;
  }
  if (!(error instanceof HttpsError)) {
    const genkitStatus = getGenkitErrorStatus(error);
    if (genkitStatus) {
      return genkitStatus === 'UNAVAILABLE'
        || genkitStatus === 'DEADLINE_EXCEEDED'
        || genkitStatus === 'RESOURCE_EXHAUSTED'
        || genkitStatus === 'ABORTED'
        || genkitStatus === 'INTERNAL';
    }
    return true;
  }
  return error.code === 'unavailable'
    || error.code === 'deadline-exceeded'
    || error.code === 'internal';
}

function getGenkitErrorStatus(error: unknown): string | null {
  if (!(error instanceof Error)
    || error.name !== 'GenkitError'
    || typeof (error as Error & { status?: unknown }).status !== 'string') {
    return null;
  }
  return (error as Error & { status: string }).status;
}

async function answerWithGroundedRetry(
  answer: AssistantCallableDependencies['answer'],
  input: Parameters<AssistantCallableDependencies['answer']>[0],
  canRetry: () => boolean,
): Promise<AssistantRuntimeResult> {
  for (
    let attempt = 1;
    attempt <= ASSISTANT_GROUNDED_ANSWER_ATTEMPT_LIMIT;
    attempt += 1
  ) {
    try {
      return await answer(input);
    } catch (error) {
      input.abortSignal.throwIfAborted();
      if (attempt >= ASSISTANT_GROUNDED_ANSWER_ATTEMPT_LIMIT
        || !canRetry()
        || !isRetryableGroundedAnswerError(error)) {
        throw error;
      }
      logger.warn('[Assistant] Retrying grounded response generation.', {
        attempt: attempt + 1,
        errorName: error instanceof Error ? error.name : 'unknown',
        errorReason: getAssistantRuntimeErrorReason(error) ?? 'unknown',
        errorStatus: getGenkitErrorStatus(error) ?? 'unknown',
        toolName: getAssistantRuntimeErrorToolName(error) ?? 'unknown',
        ...getAssistantRuntimeToolFailureDiagnostic(error),
      });
    }
  }
  throw new Error('The Assistant grounded response attempt limit was invalid.');
}

async function buildExistingRequestResponse(
  uid: string,
  input: AssistantChatRequest,
  requestState: AssistantRequestState,
  quotaRoleContext: AssistantUserRoleContext | null,
  dependencies: AssistantCallableDependencies,
): Promise<AssistantChatResponse> {
  assertRequestFingerprintMatchesInput(requestState, input);
  const quota = quotaRoleContext
    ? await dependencies.getQuotaStatus(uid, quotaRoleContext)
    : await dependencies.getQuotaStatus(uid);
  return {
    conversation: requestState.conversation,
    ...(input.timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
    ...(input.activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
    ...(input.timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
    ...(input.measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
    ...(input.reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
    ...(input.trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
    ...(input.trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
    ...(input.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
    ...(input.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
    ...(requestState.pendingTrainingProposal
      ? { pendingTrainingProposal: requestState.pendingTrainingProposal }
      : {}),
    ...(requestState.pendingContentProposal
      ? { pendingContentProposal: requestState.pendingContentProposal }
      : {}),
    quota,
    pendingRequestId: requestState.kind === 'pending'
      ? input.requestId
      : null,
  };
}

export async function runAssistantChat(
  value: unknown,
  context: AssistantCallableContext | undefined,
  dependencies: AssistantCallableDependencies = defaultDependencies,
): Promise<AssistantChatResponse> {
  const uid = requireAuthenticatedUid(context);
  const input = parseAssistantChatRequest(value);

  let reservation: AssistantQuotaReservation | null = null;
  let begunTurn: BegunAssistantTurn | null = null;
  const controller = new AbortController();
  let turnObserver: ReturnType<AssistantConversationStore['observeTurn']> | undefined;
  let finalizedQuota: AssistantQuotaStatusResponse | null = null;
  let billableAttemptStarted = false;
  let finalizeQuotaPromise: Promise<AssistantQuotaStatusResponse> | null = null;
  const markBillableAttempt = async (): Promise<void> => {
    await turnObserver?.assertActive();
    if (!reservation && !finalizedQuota) {
      throw new Error('Assistant quota reservation was unavailable at the billable-work boundary.');
    }
    billableAttemptStarted = true;
  };
  const finalizeQuotaForBillableAttempt = async (): Promise<void> => {
    if (finalizedQuota) {
      return;
    }
    if (!reservation) {
      throw new Error('Assistant quota reservation was unavailable at the billable-work boundary.');
    }
    if (!finalizeQuotaPromise) {
      const activeReservation = reservation;
      finalizeQuotaPromise = dependencies.finalizeQuota(activeReservation).then(quota => {
        finalizedQuota = quota;
        reservation = null;
        return quota;
      });
    }
    await finalizeQuotaPromise;
  };
  try {
    await dependencies.assertLegalAccess(uid);
    const quotaRoleContext = resolveCallableQuotaRoleContext(context);
    const requestFingerprint = createAssistantRequestFingerprint(
      input.requestId,
      input.message,
      input.locationAccess,
      input.timelineNotesEnabled,
      input.trainingPlansEnabled,
      input.trainingPlanChangesEnabled,
      input.trainingDeliveryEnabled,
      input.activityTagChangesEnabled,
      input.timelineNoteChangesEnabled,
      input.measurementChangesEnabled,
      input.reflectionChangesEnabled,
      input.trainingThresholdsEnabled,
    );
    const existingRequest = await dependencies.conversationStore.findRequestState(
      uid,
      input.conversationId,
      input.requestId,
      requestFingerprint,
    );
    if (existingRequest) {
      const existingResponse = await buildExistingRequestResponse(
        uid,
        input,
        existingRequest,
        quotaRoleContext,
        dependencies,
      );
      return existingResponse;
    }
    try {
      reservation = quotaRoleContext
        ? await dependencies.reserveQuota(uid, quotaRoleContext)
        : await dependencies.reserveQuota(uid);
    } catch (error) {
      if (error instanceof HttpsError && error.code === 'resource-exhausted') {
        const requestStateWhileReserving = await dependencies.conversationStore.findRequestState(
          uid,
          input.conversationId,
          input.requestId,
          requestFingerprint,
        );
        if (requestStateWhileReserving) {
          const existingResponse = await buildExistingRequestResponse(
            uid,
            input,
            requestStateWhileReserving,
            quotaRoleContext,
            dependencies,
          );
          return existingResponse;
        }
      }
      throw error;
    }
    const turnStart = await dependencies.conversationStore.beginTurn(
      uid,
      input.conversationId,
      input.requestId,
      requestFingerprint,
      input.locationAccess,
      input.timelineNotesEnabled,
      input.trainingPlansEnabled,
      input.trainingPlanChangesEnabled,
      input.trainingDeliveryEnabled,
      input.activityTagChangesEnabled,
      input.timelineNoteChangesEnabled,
      input.measurementChangesEnabled,
      input.reflectionChangesEnabled,
      input.trainingThresholdsEnabled,
    );
    if (turnStart.kind === 'replayed') {
      assertRequestFingerprintMatchesInput(turnStart, input);
      const quota = await dependencies.releaseQuota(reservation);
      reservation = null;
      return {
        conversation: turnStart.conversation,
        ...(input.timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
        ...(input.activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
        ...(input.timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
        ...(input.measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
        ...(input.reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
        ...(input.trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
        ...(input.trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
        ...(input.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
        ...(input.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
        ...(turnStart.pendingTrainingProposal
          ? { pendingTrainingProposal: turnStart.pendingTrainingProposal }
          : {}),
        ...(turnStart.pendingContentProposal
          ? { pendingContentProposal: turnStart.pendingContentProposal }
          : {}),
        quota,
        pendingRequestId: null,
      };
    }
    if (turnStart.kind === 'pending') {
      assertRequestFingerprintMatchesInput(turnStart, input);
      const quota = await dependencies.releaseQuota(reservation);
      reservation = null;
      return {
        conversation: turnStart.conversation,
        ...(input.timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
        ...(input.activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
        ...(input.timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
        ...(input.measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
        ...(input.reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
        ...(input.trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
        ...(input.trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
        ...(input.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
        ...(input.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
        ...(turnStart.pendingTrainingProposal
          ? { pendingTrainingProposal: turnStart.pendingTrainingProposal }
          : {}),
        ...(turnStart.pendingContentProposal
          ? { pendingContentProposal: turnStart.pendingContentProposal }
          : {}),
        quota,
        pendingRequestId: input.requestId,
      };
    }
    begunTurn = turnStart;
    turnObserver = dependencies.conversationStore.observeTurn(uid, begunTurn, controller);
    const notesConversationId = begunTurn.conversationId;
    const timelineNotesEnabled = begunTurn.timelineNotesEnabled === true;
    const activityTagChangesEnabled = begunTurn.activityTagChangesEnabled === true;
    const timelineNoteChangesEnabled = begunTurn.timelineNoteChangesEnabled === true;
    const measurementChangesEnabled = begunTurn.measurementChangesEnabled === true;
    const reflectionChangesEnabled = begunTurn.reflectionChangesEnabled === true;
    const trainingThresholdsEnabled = begunTurn.trainingThresholdsEnabled === true;
    const trainingPlansEnabled = begunTurn.trainingPlansEnabled === true;
    const trainingPlanChangesEnabled = begunTurn.trainingPlanChangesEnabled === true;
    const trainingDeliveryEnabled = begunTurn.trainingDeliveryEnabled === true;
    if (trainingPlansEnabled !== (input.trainingPlansEnabled === true)) {
      throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
    }
    if (timelineNotesEnabled !== (input.timelineNotesEnabled === true)) {
      throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
    }
    if (activityTagChangesEnabled !== (input.activityTagChangesEnabled === true)
      || timelineNoteChangesEnabled !== (input.timelineNoteChangesEnabled === true)
      || measurementChangesEnabled !== (input.measurementChangesEnabled === true)
      || trainingThresholdsEnabled !== (input.trainingThresholdsEnabled === true)
      || reflectionChangesEnabled !== (input.reflectionChangesEnabled === true)) {
      throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
    }
    if (trainingPlanChangesEnabled !== (input.trainingPlanChangesEnabled === true)
      || trainingDeliveryEnabled !== (input.trainingDeliveryEnabled === true)) {
      throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
    }
    await turnObserver.assertActive();
    const result = await answerWithGroundedRetry(dependencies.answer, {
      uid,
      appBaseUrl: resolveAssistantAppBaseUrl(context),
      prompt: input.message,
      timeZone: input.timeZone,
      locationAccess: input.locationAccess,
      timelineNotesEnabled,
      activityTagChangesEnabled,
      timelineNoteChangesEnabled,
      measurementChangesEnabled,
      reflectionChangesEnabled,
      trainingThresholdsEnabled,
      trainingPlansEnabled,
      trainingPlanChangesEnabled,
      trainingDeliveryEnabled,
      conversationId: notesConversationId,
      ...(trainingPlansEnabled ? { assertTrainingPlansAccess: async () => {
        const current = await dependencies.conversationStore.getActiveConversationState(uid);
        if (current.conversation?.conversationId !== notesConversationId || current.trainingPlansEnabled !== true) {
          throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
        }
      } } : {}),
      ...((trainingPlanChangesEnabled || trainingDeliveryEnabled) ? { assertTrainingWriteAccess: async () => {
        const current = await dependencies.conversationStore.getActiveConversationState(uid);
        if (current.conversation?.conversationId !== notesConversationId
          || current.trainingPlansEnabled !== true
          || (current.trainingPlanChangesEnabled === true) !== trainingPlanChangesEnabled
          || (current.trainingDeliveryEnabled === true) !== trainingDeliveryEnabled) {
          throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
        }
      } } : {}),
      ...(timelineNotesEnabled ? { assertTimelineNotesAccess: async () => {
        const current = await dependencies.conversationStore.getActiveConversationState(uid);
        if (current.conversation?.conversationId !== notesConversationId || current.timelineNotesEnabled !== true) {
          throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
        }
      } } : {}),
      ...((activityTagChangesEnabled || timelineNoteChangesEnabled || measurementChangesEnabled || reflectionChangesEnabled || trainingThresholdsEnabled) ? { assertContentWriteAccess: async (
        kind: 'activity_tags' | 'timeline_notes' | 'measurements' | 'reflections' | 'thresholds',
      ) => {
        const current = await dependencies.conversationStore.getActiveConversationState(uid);
        const permitted = kind === 'activity_tags'
          ? current.activityTagChangesEnabled === true
          : kind === 'reflections' ? current.reflectionChangesEnabled === true
          : kind === 'thresholds' ? current.trainingThresholdsEnabled === true
          : kind === 'measurements' ? current.measurementChangesEnabled === true
          : current.timelineNotesEnabled === true && current.timelineNoteChangesEnabled === true;
        if (current.conversation?.conversationId !== notesConversationId || !permitted) {
          throw new AssistantConversationStoreError('conversation_changed', 'The Assistant data-access setting changed.');
        }
      } } : {}),
      history: begunTurn.history,
      onBillableAttempt: markBillableAttempt,
      abortSignal: controller.signal,
    }, () => finalizeQuotaPromise === null || finalizedQuota !== null);
    await turnObserver.assertActive();
    // Finalize before committing the answer. The reservation holds capacity
    // throughout grounded work, but a pending Training build can still be
    // released without a compensating refund transaction.
    await finalizeQuotaForBillableAttempt();
    if (!finalizedQuota) {
      throw new Error('Assistant quota was not finalized for a completed answer.');
    }
    const createdAt = dependencies.now().toISOString();
    const userMessage: AssistantMessage = {
      id: input.requestId,
      role: 'user',
      text: input.message,
      createdAt,
    };
    const assistantMessage: AssistantMessage = {
      id: dependencies.createId(),
      role: 'assistant',
      text: result.answer,
      createdAt,
      evidence: result.evidence,
      ...(result.visuals?.length ? { visuals: result.visuals } : {}),
    };
    const completedTurn = await dependencies.conversationStore.completeTurn(
      uid,
      begunTurn,
      userMessage,
      assistantMessage,
      result.pendingTrainingProposal,
      result.pendingContentProposal,
    );
    begunTurn = null;
    return {
      conversation: completedTurn.conversation,
      quota: finalizedQuota,
      ...(timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
      ...(activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
      ...(timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
      ...(measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
      ...(reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
      ...(trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
      ...(trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
      ...(trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
      ...(trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
      ...(result.pendingTrainingProposal ? { pendingTrainingProposal: result.pendingTrainingProposal } : {}),
      ...(completedTurn.pendingContentProposal
        ? { pendingContentProposal: completedTurn.pendingContentProposal }
        : {}),
      pendingRequestId: null,
    };
  } catch (error) {
    let failure: unknown = controller.signal.aborted ? controller.signal.reason : error;
    if (!(error instanceof AssistantTrainingMetricsPreparingError)
      && billableAttemptStarted
      && reservation
      && finalizeQuotaPromise === null) {
      try {
        await finalizeQuotaForBillableAttempt();
      } catch (quotaError) {
        failure = quotaError;
      }
    }
    if (begunTurn) {
      try {
        await dependencies.conversationStore.releaseTurn(uid, begunTurn);
      } catch (releaseError) {
        logger.warn('[Assistant] Failed to release an incomplete conversation turn.', {
          errorName: releaseError instanceof Error ? releaseError.name : 'unknown',
        });
      }
    }
    if (reservation) {
      try {
        await dependencies.releaseQuota(reservation);
      } catch (releaseError) {
        logger.warn('[Assistant] Failed to release an unused quota reservation.', {
          errorName: releaseError instanceof Error ? releaseError.name : 'unknown',
        });
      }
    }
    if (failure instanceof AssistantConversationStoreError && failure.code === 'turn_lost') {
      try {
        if (await dependencies.conversationStore.isTurnCancelled(uid, input.requestId)) {
          failure = new AssistantConversationStoreError('turn_cancelled', 'The Assistant response was stopped.');
        }
      } catch {
        // The lost-lease error remains authoritative if cancellation lookup fails.
      }
    }
    if (failure instanceof AssistantTrainingMetricsPreparingError) {
      throw new HttpsError('unavailable', 'Training metrics are still preparing. Try again shortly.', {
        reason: 'training_metrics_preparing',
        retryAfterSeconds: failure.retryAfterSeconds,
      });
    }
    const mappedError = mapAssistantError(failure);
    if (mappedError.code === 'unavailable') {
      logger.error('[Assistant] Grounded response generation failed.', {
        errorName: failure instanceof Error ? failure.name : 'unknown',
        errorReason: getAssistantRuntimeErrorReason(failure) ?? 'unknown',
        errorStatus: getGenkitErrorStatus(failure) ?? 'unknown',
        toolName: getAssistantRuntimeErrorToolName(failure) ?? 'unknown',
        ...getAssistantRuntimeToolFailureDiagnostic(failure),
      });
    }
    throw mappedError;
  } finally {
    turnObserver?.dispose();
  }
}

export async function runCancelAssistantChat(
  value: unknown,
  context: AssistantCallableContext | undefined,
  conversationStore: AssistantConversationStore = assistantConversationStore,
): Promise<CancelAssistantChatResponse> {
  const uid = requireAuthenticatedUid(context);
  const { requestId, conversationId } = asRecord(value) as Partial<CancelAssistantChatRequest>;
  if (!isValidAssistantRequestId(requestId)) {
    throw new HttpsError('invalid-argument', 'A valid Assistant requestId is required.');
  }
  if (conversationId !== undefined
    && (typeof conversationId !== 'string' || !conversationId.trim() || conversationId.length > 120)) {
    throw new HttpsError('invalid-argument', 'conversationId must contain 1 to 120 characters.');
  }
  try {
    return await conversationStore.cancelTurn(uid, {
      requestId,
      ...(conversationId ? { conversationId: conversationId.trim() } : {}),
    });
  } catch (error) {
    throw mapAssistantError(error);
  }
}

export async function runGetAssistantQuotaStatus(
  context: AssistantCallableContext | undefined,
  getQuotaStatus: typeof getAssistantQuotaStatusForUser = getAssistantQuotaStatusForUser,
): Promise<AssistantQuotaStatusResponse> {
  const uid = requireAuthenticatedUid(context);
  const quotaRoleContext = resolveCallableQuotaRoleContext(context);
  return quotaRoleContext
    ? getQuotaStatus(uid, quotaRoleContext)
    : getQuotaStatus(uid);
}

export async function runGetAssistantConversation(
  context: AssistantCallableContext | undefined,
  conversationStore: AssistantConversationStore = assistantConversationStore,
): Promise<GetAssistantConversationResponse> {
  const uid = requireAuthenticatedUid(context);
  try {
    return await conversationStore.getActiveConversationState(uid);
  } catch (error) {
    throw mapAssistantError(error);
  }
}

export async function runResetAssistantConversation(
  value: unknown,
  context: AssistantCallableContext | undefined,
  conversationStore: AssistantConversationStore = assistantConversationStore,
): Promise<ResetAssistantConversationResponse> {
  const uid = requireAuthenticatedUid(context);
  const data = asRecord(value) as Partial<ResetAssistantConversationRequest>;
  const locationAccess = parseAssistantLocationAccess(data.locationAccess);
  const timelineNotesEnabled = parseOptionalDataAccess(data.timelineNotesEnabled, 'timelineNotesEnabled');
  const activityTagChangesEnabled = parseOptionalDataAccess(data.activityTagChangesEnabled, 'activityTagChangesEnabled');
  const timelineNoteChangesEnabled = parseOptionalDataAccess(data.timelineNoteChangesEnabled, 'timelineNoteChangesEnabled');
  const measurementChangesEnabled = parseOptionalDataAccess(data.measurementChangesEnabled, 'measurementChangesEnabled');
  const reflectionChangesEnabled = parseOptionalDataAccess(data.reflectionChangesEnabled, 'reflectionChangesEnabled');
  const trainingThresholdsEnabled = parseOptionalDataAccess(data.trainingThresholdsEnabled, 'trainingThresholdsEnabled');
  const trainingPlansEnabled = parseOptionalDataAccess(data.trainingPlansEnabled, 'trainingPlansEnabled');
  const trainingPlanChangesEnabled = parseOptionalDataAccess(data.trainingPlanChangesEnabled, 'trainingPlanChangesEnabled');
  const trainingDeliveryEnabled = parseOptionalDataAccess(data.trainingDeliveryEnabled, 'trainingDeliveryEnabled');
  if ((trainingPlanChangesEnabled || trainingDeliveryEnabled) && !trainingPlansEnabled) {
    throw new HttpsError('invalid-argument', 'Training plans read access is required before enabling Training changes.');
  }
  if (timelineNoteChangesEnabled && !timelineNotesEnabled) {
    throw new HttpsError('invalid-argument', 'Timeline notes read access is required before enabling note changes.');
  }
  const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : data.conversationId;
  if ((conversationId !== undefined && conversationId !== null
    && (typeof conversationId !== 'string' || !conversationId || conversationId.length > 120))
    || ((timelineNotesEnabled || activityTagChangesEnabled || timelineNoteChangesEnabled || measurementChangesEnabled || reflectionChangesEnabled || trainingThresholdsEnabled || trainingPlansEnabled
      || trainingPlanChangesEnabled || trainingDeliveryEnabled) && conversationId === undefined)) {
    throw new HttpsError('invalid-argument', 'Provide the current conversationId or null before enabling optional data access.');
  }
  try {
    return {
      conversation: await conversationStore.resetConversation(uid, locationAccess, timelineNotesEnabled, conversationId,
        trainingPlansEnabled, trainingPlanChangesEnabled, trainingDeliveryEnabled,
        activityTagChangesEnabled, timelineNoteChangesEnabled, measurementChangesEnabled, reflectionChangesEnabled, trainingThresholdsEnabled),
      ...(timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
      ...(activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
      ...(timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
      ...(measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
      ...(reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
      ...(trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
      ...(trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
      ...(trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
      ...(trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
    };
  } catch (error) {
    throw mapAssistantError(error);
  }
}

export async function runApplyAssistantTrainingProposal(
  value: unknown,
  context: AssistantCallableContext | undefined,
  conversationStore: AssistantConversationStore = assistantConversationStore,
  applyProposal: typeof applyTrainingChanges = applyTrainingChanges,
  applyLibraryProposal: typeof applySavedWorkoutChange = applySavedWorkoutChange,
): Promise<ApplyAssistantTrainingProposalResponse> {
  const uid = requireAuthenticatedUid(context);
  const data = asRecord(value) as Partial<ApplyAssistantTrainingProposalRequest>;
  const proposalRef = typeof data.proposalRef === 'string' ? data.proposalRef.trim() : '';
  const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : '';
  const permissionMode = data.permissionMode;
  const confirm = data.confirm;
  if (!proposalRef || proposalRef.length > 2048 || !conversationId || conversationId.length > 120
    || !['schedule', 'delivery', 'combined'].includes(`${permissionMode}`) || typeof confirm !== 'boolean') {
    throw new HttpsError('invalid-argument', 'A valid current Training proposal is required.');
  }
  const current = await conversationStore.getActiveConversationState(uid);
  const needsSchedule = permissionMode === 'schedule' || permissionMode === 'combined';
  const needsDelivery = permissionMode === 'delivery' || permissionMode === 'combined';
  if (current.conversation?.conversationId !== conversationId
    || current.pendingTrainingProposal?.proposalRef !== proposalRef
    || current.pendingTrainingProposal?.permissionMode !== permissionMode
    || current.trainingPlansEnabled !== true
    || (needsSchedule && current.trainingPlanChangesEnabled !== true)
    || (needsDelivery && current.trainingDeliveryEnabled !== true)) {
    throw new HttpsError('aborted', 'The Assistant data-access setting changed. Review the proposal again.');
  }
  if (!confirm) {
    const result: ApplyAssistantTrainingProposalResponse = { status: 'dismissed', scheduleRevision: current.pendingTrainingProposal.scheduleRevision,
      changes: [], providers: [] };
    await conversationStore.clearTrainingProposal(uid, conversationId, proposalRef, result);
    return result;
  }
  const retainResult = async (result: ApplyAssistantTrainingProposalResponse) => {
    try {
      await conversationStore.clearTrainingProposal(uid, conversationId, proposalRef, result);
    } catch (error) {
      // A committed, idempotent authored change is still accepted if the chat
      // was replaced meanwhile or its confirmation cleanup needs a retry.
      logger.warn('[Assistant] Applied Training proposal could not be cleared.', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
    return result;
  };
  try {
    const writeInput = {
      uid,
      connectionId: `first-party-assistant-v1:${conversationId}`,
      scopes: [
        MCP_OAUTH_SCOPES.TrainingPlansRead,
        ...(needsSchedule ? [MCP_OAUTH_SCOPES.TrainingPlansWrite] : []),
        ...(needsDelivery ? [MCP_OAUTH_SCOPES.TrainingDeliveryWrite] : []),
      ] as string[],
      arguments: { proposalRef, permissionMode },
    };
    if (isPlanEnrollmentProposal(writeInput, proposalRef)) {
      if (permissionMode !== 'schedule') throw new HttpsError('invalid-argument','Enrollment needs plan change permission.');
      const { assistantPrivateTemplateAccess } = await import('../training-plans/plan-templates');
      if (await assistantPrivateTemplateAccess(uid,conversationId)) writeInput.scopes.push(MCP_OAUTH_SCOPES.PrivatePlanTemplatesRead);
      const result = await handleTemplateTool('apply_training_plan_enrollment', { ...writeInput, arguments: { proposalRef } });
      if (!('planRef' in result)) throw new HttpsError('internal','Invalid enrollment result.');
      return retainResult({ status: 'applied', scheduleRevision: result.scheduleRevision,
        changes: [{ index: 0, kind: 'enroll-plan', status: 'applied', message: 'Added the reviewed paused plan.' }], providers: [] });
    }
    if (isTrainingGoalProposal(writeInput, proposalRef)) {
      if (permissionMode !== 'schedule') throw new HttpsError('invalid-argument', 'Goal changes require Training change permission.');
      await applyTrainingGoalChange({ ...writeInput, arguments: { proposalRef } });
      return retainResult({ status: 'applied', scheduleRevision: current.pendingTrainingProposal.scheduleRevision,
        changes: [{ index: 0, kind: 'set-training-goal', status: 'applied', message: 'Calendar goal saved.' }], providers: [] });
    }
    if (isWorkoutLibraryProposalRef(writeInput, proposalRef)) {
      if (permissionMode !== 'schedule') {
        throw new HttpsError('invalid-argument', 'Saved-workout changes require plan write permission.');
      }
      const result = await applyLibraryProposal({ ...writeInput,
        arguments: { proposalRef, permissionMode: 'schedule' } });
      return retainResult({ status: result.status, scheduleRevision: result.scheduleRevision,
        changes: [{ index: 0, kind: result.kind, status: 'applied',
          message: result.kind === 'place'
            ? `${result.workoutRefs.length} workout${result.workoutRefs.length === 1 ? '' : 's'} added to the schedule.`
            : 'Saved workout library updated.' }], providers: [] });
    }
    const result = await applyProposal(writeInput);
    return retainResult({
      status: result.status,
      scheduleRevision: result.scheduleRevision,
      changes: result.changes,
      providers: result.providers,
    });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error instanceof McpDataError) throw new HttpsError('failed-precondition', error.message);
    throw new HttpsError('internal', 'The Training proposal could not be applied safely.');
  }
}

export async function runApplyAssistantContentProposal(
  value: unknown,
  context: AssistantCallableContext | undefined,
  conversationStore: AssistantConversationStore = assistantConversationStore,
  dataService: ReturnType<typeof createMcpDataService> = createMcpDataService(),
): Promise<ApplyAssistantContentProposalResponse> {
  const uid = requireAuthenticatedUid(context);
  const data = asRecord(value) as Partial<ApplyAssistantContentProposalRequest>;
  const proposalRef = typeof data.proposalRef === 'string' ? data.proposalRef.trim() : '';
  const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : '';
  if (!proposalRef || proposalRef.length > 120 || !conversationId || conversationId.length > 120
    || typeof data.confirm !== 'boolean') {
    throw new HttpsError('invalid-argument', 'A valid current content proposal is required.');
  }
  let current;
  try {
    current = await conversationStore.getActiveConversationState(uid);
  } catch (error) {
    throw mapAssistantError(error);
  }
  const proposal = current.pendingContentProposal;
  const needsReflections = proposal?.kind === 'save_workout_reflection' || proposal?.kind === 'delete_workout_reflection';
  const needsTags = proposal?.kind === 'update_event_tags';
  const needsThresholds = proposal?.kind === 'apply_training_threshold_change';
  const needsMeasurements = proposal?.kind === 'create_manual_measurement'
    || proposal?.kind === 'update_manual_measurement' || proposal?.kind === 'delete_manual_measurement';
  const needsNotes = proposal?.kind === 'create_timeline_note'
    || proposal?.kind === 'update_timeline_note'
    || proposal?.kind === 'delete_timeline_note';
  if (current.conversation?.conversationId !== conversationId
    || !proposal || proposal.proposalRef !== proposalRef
    || (needsReflections && (current.reflectionChangesEnabled !== true || !proposal.reflectionReview))
    || (needsTags && current.activityTagChangesEnabled !== true)
    || (needsThresholds && (current.trainingThresholdsEnabled !== true || !proposal.thresholdReview))
    || (needsMeasurements && current.measurementChangesEnabled !== true)
    || (needsMeasurements && !proposal.measurementReview)
    || (needsNotes && (current.timelineNotesEnabled !== true || current.timelineNoteChangesEnabled !== true))) {
    throw new HttpsError('aborted', 'The Assistant data-access setting changed. Review the change again.');
  }
  if (!data.confirm) {
    try {
      await conversationStore.clearContentProposal(uid, conversationId, proposalRef);
    } catch (error) {
      throw mapAssistantError(error);
    }
    return { status: 'dismissed', kind: proposal.kind, message: 'Nothing was changed.' };
  }
  const writeInput = {
    uid,
    connectionId: `first-party-assistant-v1:${conversationId}`,
    assistantConversationId: conversationId,
    assistantProposalRef: proposalRef,
    scopes: needsReflections
      ? [MCP_OAUTH_SCOPES.ActivityDetailsRead, MCP_OAUTH_SCOPES.WorkoutReflectionsRead, MCP_OAUTH_SCOPES.WorkoutReflectionsWrite]
      : needsTags
      ? [MCP_OAUTH_SCOPES.ActivityDetailsRead, MCP_OAUTH_SCOPES.EventsWrite]
      : needsThresholds ? [MCP_OAUTH_SCOPES.TrainingThresholdsRead, MCP_OAUTH_SCOPES.TrainingThresholdsWrite]
      : needsMeasurements ? [MCP_OAUTH_SCOPES.MeasurementsWrite]
      : [MCP_OAUTH_SCOPES.TimelineNotesRead, MCP_OAUTH_SCOPES.TimelineNotesWrite],
    arguments: proposal.arguments,
  };
  let eventTagsChanged: boolean | null = null;
  try {
    switch (proposal.kind) {
      case 'apply_training_threshold_change':
        await dataService.trainingThresholds(proposal.kind, writeInput);
        break;
      case 'save_workout_reflection':
      case 'delete_workout_reflection':
        await dataService.workoutReflection(proposal.kind, writeInput);
        break;
      case 'create_manual_measurement':
      case 'update_manual_measurement':
      case 'delete_manual_measurement':
        await dataService.manualMeasurement(proposal.kind, writeInput);
        break;
      case 'update_event_tags': {
        const result = await dataService.updateEventTags(writeInput);
        eventTagsChanged = result.changed;
        break;
      }
      case 'create_timeline_note':
        await dataService.createTimelineNote(writeInput);
        break;
      case 'update_timeline_note':
        await dataService.updateTimelineNote(writeInput);
        break;
      case 'delete_timeline_note':
        await dataService.deleteTimelineNote(writeInput);
        break;
    }
    try {
      await conversationStore.clearContentProposal(uid, conversationId, proposalRef);
    } catch (error) {
      // The content mutation is already accepted and is idempotent. Do not report
      // it as failed merely because a newer proposal won the conversation race
      // or the best-effort cleanup must be retried after a refresh.
      logger.warn('[Assistant] Applied content proposal could not be cleared.', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
    return {
      status: 'applied',
      kind: proposal.kind,
      message: proposal.kind === 'update_event_tags'
        ? eventTagsChanged
          ? 'Event tags updated.'
          : 'Event tags already matched the requested list.'
        : needsThresholds ? 'Training thresholds saved for future workouts. Existing workouts are unchanged.'
        : needsReflections ? proposal.kind === 'delete_workout_reflection' ? 'Reflection permanently deleted.' : 'Reflection saved.'
        : needsMeasurements ? proposal.kind === 'delete_manual_measurement' ? 'Manual measurement deleted.'
          : proposal.kind === 'create_manual_measurement' ? 'Manual measurement logged.' : 'Manual measurement updated.'
        : proposal.kind === 'delete_timeline_note'
          ? 'Timeline note deleted.'
          : proposal.kind === 'create_timeline_note'
            ? 'Timeline note created.'
            : 'Timeline note updated.',
    };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error instanceof McpDataError) throw new HttpsError('failed-precondition', error.message);
    throw new HttpsError('internal', 'The content proposal could not be applied safely.');
  }
}

export const ASSISTANT_CALLABLE_OPTIONS = {
  region: FUNCTIONS_MANIFEST.assistantChat.region,
  secrets: FUNCTION_SECRET_BINDINGS.assistantChat,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '2GiB' as const,
  timeoutSeconds: 180,
  concurrency: 10,
  maxInstances: 10,
};

export const assistantChat = onCall(
  ASSISTANT_CALLABLE_OPTIONS,
  request => runAssistantChat(request.data, request),
);

export const CANCEL_ASSISTANT_CHAT_OPTIONS = {
  region: FUNCTIONS_MANIFEST.cancelAssistantChat.region,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '512MiB' as const,
  timeoutSeconds: 15,
};

export const cancelAssistantChat = onCall(
  CANCEL_ASSISTANT_CHAT_OPTIONS,
  request => runCancelAssistantChat(request.data, request),
);

export const getAssistantQuotaStatus = onCall({
  region: FUNCTIONS_MANIFEST.getAssistantQuotaStatus.region,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '512MiB',
}, request => runGetAssistantQuotaStatus(request));

export const getAssistantConversation = onCall({
  region: FUNCTIONS_MANIFEST.getAssistantConversation.region,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '512MiB',
}, request => runGetAssistantConversation(request));

export const RESET_ASSISTANT_CONVERSATION_OPTIONS = {
  region: FUNCTIONS_MANIFEST.resetAssistantConversation.region,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '512MiB' as const,
};

export const resetAssistantConversation = onCall(
  RESET_ASSISTANT_CONVERSATION_OPTIONS,
  request => runResetAssistantConversation(request.data, request),
);

export const APPLY_ASSISTANT_TRAINING_PROPOSAL_OPTIONS = {
  region: FUNCTIONS_MANIFEST.applyAssistantTrainingProposal.region,
  secrets: FUNCTION_SECRET_BINDINGS.applyAssistantTrainingProposal,
  cors: ALLOWED_CORS_ORIGINS,
  enforceAppCheck: true,
  memory: '512MiB' as const,
};

export const applyAssistantTrainingProposal = onCall(
  APPLY_ASSISTANT_TRAINING_PROPOSAL_OPTIONS,
  request => ('permissionMode' in asRecord(request.data)
    ? runApplyAssistantTrainingProposal(request.data, request)
    : runApplyAssistantContentProposal(request.data, request)),
);
