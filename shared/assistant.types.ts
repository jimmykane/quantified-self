import type { TimelineNoteCategory, TimelineNoteColor } from './timeline-notes';
import type { ManualHealthMetricId, ManualVo2Context, ManualVo2Method, ManualHealthMeasurementFields } from './manual-health';

export const ASSISTANT_CONVERSATION_VERSION = 1 as const;
export const ASSISTANT_MAX_MESSAGE_CHARS = 1_000;
export const ASSISTANT_MAX_RESPONSE_CHARS = 4_000;
export const ASSISTANT_MAX_STORED_MESSAGES = 12;
export const ASSISTANT_MAX_EVIDENCE_ITEMS = 6;
export const ASSISTANT_MAX_VISUALS_PER_MESSAGE = 2;
export const ASSISTANT_MAX_CHART_SERIES = 4;
export const ASSISTANT_MAX_CHART_POINTS_PER_SERIES = 300;
export const ASSISTANT_MAX_MAP_MARKERS = 50;
export const ASSISTANT_MAX_MAP_PATH_POINTS = 500;
export const ASSISTANT_MAX_VISUAL_BYTES_PER_MESSAGE = 64 * 1024;
export const ASSISTANT_MAX_CONVERSATION_BYTES = 512 * 1024;
const ASSISTANT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,120}$/;

export const ASSISTANT_LOCATION_ACCESS_VALUES = [
  'coordinate_free',
  'precise_activity',
] as const;

export type AssistantLocationAccess = typeof ASSISTANT_LOCATION_ACCESS_VALUES[number];

export function isAssistantLocationAccess(
  value: unknown,
): value is AssistantLocationAccess {
  return typeof value === 'string'
    && ASSISTANT_LOCATION_ACCESS_VALUES.includes(value as AssistantLocationAccess);
}

export function isValidAssistantRequestId(value: unknown): value is string {
  return typeof value === 'string' && ASSISTANT_REQUEST_ID_PATTERN.test(value);
}

export type AssistantQuotaPeriodKind =
  | 'subscription'
  | 'grace_hold'
  | 'calendar_month'
  | 'no_billing_period';

export type AssistantQuotaResetMode =
  | 'date'
  | 'next_successful_payment';

export type AssistantQuotaBlockedReason =
  | 'requires_pro'
  | 'limit_reached'
  | null;

export interface AssistantQuotaStatus {
  role: 'free' | 'basic' | 'pro';
  limit: number;
  successfulRequestCount: number;
  activeRequestCount: number;
  remainingCount: number;
  periodStart: string | null;
  periodEnd: string | null;
  periodKind: AssistantQuotaPeriodKind;
  resetMode: AssistantQuotaResetMode;
  isEligible: boolean;
  blockedReason: AssistantQuotaBlockedReason;
}

export type AssistantQuotaStatusRequest = Record<string, never>;

export type AssistantQuotaStatusResponse = AssistantQuotaStatus;

export interface AssistantEvidenceFact {
  label: string;
  value: string;
}

export interface AssistantEvidenceLink {
  label: string;
  url: string;
}

export interface AssistantEvidence {
  toolName: string;
  title: string;
  summary: string;
  facts: AssistantEvidenceFact[];
  links: AssistantEvidenceLink[];
}

export type AssistantChartType = 'line' | 'bar';
export type AssistantChartXAxisType = 'time' | 'linear' | 'category';

export interface AssistantChartPoint {
  x: string | number;
  y: number | null;
}

export interface AssistantChartSeries {
  label: string;
  unit: string | null;
  /** Canonical Sports Lib type used only for deterministic, unit-aware display. */
  dataType?: string | null;
  points: AssistantChartPoint[];
}

export interface AssistantChartVisual {
  kind: 'chart';
  title: string;
  chartType: AssistantChartType;
  xAxis: {
    type: AssistantChartXAxisType;
    label: string;
    unit: string | null;
    /** Canonical Sports Lib type used only for deterministic, unit-aware display. */
    dataType?: string | null;
    timeZone: string | null;
  };
  series: AssistantChartSeries[];
}

export type AssistantMapMarkerKind =
  | 'start'
  | 'end'
  | 'jump'
  | 'nearby'
  | 'search';

export interface AssistantMapPosition {
  latitudeDegrees: number;
  longitudeDegrees: number;
}

export interface AssistantMapMarker extends AssistantMapPosition {
  kind: AssistantMapMarkerKind;
  label: string;
}

export interface AssistantMapVisual {
  kind: 'map';
  title: string;
  style: 'user_preference' | 'satellite';
  markers: AssistantMapMarker[];
  path: AssistantMapPosition[];
}

export type AssistantVisual = AssistantChartVisual | AssistantMapVisual;

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  evidence?: AssistantEvidence[];
  visuals?: AssistantVisual[];
}

export interface AssistantConversation {
  version: typeof ASSISTANT_CONVERSATION_VERSION;
  conversationId: string;
  messages: AssistantMessage[];
  expiresAt: string;
}

export interface AssistantChatRequest {
  /** Missing on older clients means disabled. Enabling requires a fresh server-owned chat. */
  timelineNotesEnabled?: boolean;
  activityTagChangesEnabled?: boolean;
  timelineNoteChangesEnabled?: boolean;
  measurementChangesEnabled?: boolean;
  trainingThresholdsEnabled?: boolean;
  reflectionChangesEnabled?: boolean;
  trainingPlansEnabled?: boolean;
  trainingPlanChangesEnabled?: boolean;
  trainingDeliveryEnabled?: boolean;
  requestId: string;
  message: string;
  timeZone: string;
  locationAccess: AssistantLocationAccess;
  conversationId?: string;
}

export interface CancelAssistantChatRequest {
  requestId: string;
  conversationId?: string;
}

export interface CancelAssistantChatResponse {
  status: 'stopped' | 'completed' | 'superseded';
}

export type AssistantContentProposalKind =
  | 'apply_training_threshold_change'
  | 'save_workout_reflection'
  | 'delete_workout_reflection'
  | 'create_manual_measurement'
  | 'update_manual_measurement'
  | 'delete_manual_measurement'
  | 'update_event_tags'
  | 'create_timeline_note'
  | 'update_timeline_note'
  | 'delete_timeline_note';

export interface AssistantTimelineNoteFields {
  category: TimelineNoteCategory;
  title: string;
  details: string | null;
  startDate: string;
  endDate: string | null;
  timeZone: string;
  showOnCharts: boolean;
  color: TimelineNoteColor;
}

export type AssistantContentProposalArguments =
  | { proposalRef: string }
  | { activityRef: string; target: 'recording' | 'activity'; expectedRevision: number; mutationId: string; note: string | null }
  | { activityRef: string; target: 'recording' | 'activity'; expectedRevision: number; mutationId: string }
  | ({ mutationId: string; metricId: ManualHealthMetricId; observedAt: string } & AssistantManualMeasurementInput)
  | ({ measurementRef: string; expectedRevision: number; observedAt?: string } & AssistantManualMeasurementInput)
  | { measurementRef: string; expectedRevision: number }
  | {
      activityRef: string;
      expectedTags: string[];
      tags: string[];
    }
  | ({ mutationId: string } & AssistantTimelineNoteFields)
  | ({ noteRef: string; expectedRevision: number } & AssistantTimelineNoteFields)
  | { noteRef: string; expectedRevision: number };

export interface AssistantManualMeasurementInput {
  value: number;
  unit: 'kg' | 'lb' | 'percent' | 'mmHg' | 'ml_per_kg_per_min';
  diastolicValue?: number;
  pulseValue?: number | null;
  vo2Context?: ManualVo2Context;
  vo2Method?: ManualVo2Method;
}

export interface AssistantContentProposalPreview {
  thresholdReview?: import('./training-thresholds').TrainingThresholdReview;
  reflectionReview?: { before: { note: string | null } | null };
  measurementReview?: { before: ManualHealthMeasurementFields | null; after: ManualHealthMeasurementFields | null };
  proposalRef: string;
  kind: AssistantContentProposalKind;
  expiresAtMs: number;
  summary: string;
  requiresConfirmation: true;
  arguments: AssistantContentProposalArguments;
}

export interface AssistantTrainingProposalPreview {
  goalReview?: import('./training-goal-review').TrainingGoalReview;
  workoutReviews?: import('./assistant-workout-review').AssistantWorkoutReview[];
  phaseReview?: import('./training-plans').TrainingPlanPhaseReviewV1;
  restDayReview?: import('./training-plans').TrainingPlanRestDayReviewV1;
  calendarRestDayReview?: import('./training-rest-days').TrainingCalendarRestDayReview;
  proposalRef: string;
  permissionMode: 'schedule' | 'delivery' | 'combined';
  expiresAtMs: number;
  scheduleRevision: number;
  summary: string;
  requiresConfirmation: true;
  changes: Array<{ index: number; kind: string; summary: string }>;
  providerPreviews: Array<{
    index: number;
    provider: 'garmin' | 'coros' | 'wahoo' | 'suunto';
    targetType: 'plan' | 'workout';
    action: 'enable' | 'send' | 'resume' | 'stop' | 'retry' | 'check' | 'approve' | 'replace';
    availability: 'ready' | 'unavailable' | 'reconnect_required' | 'connection_repair' | 'pro_required';
    timeZone: string | null;
    eligibleCount: number;
    warningCount: number;
    summary: string;
  }>;
}

export interface AssistantChatResponse {
  timelineNotesEnabled?: boolean;
  activityTagChangesEnabled?: boolean;
  timelineNoteChangesEnabled?: boolean;
  measurementChangesEnabled?: boolean;
  trainingThresholdsEnabled?: boolean;
  reflectionChangesEnabled?: boolean;
  trainingPlansEnabled?: boolean;
  trainingPlanChangesEnabled?: boolean;
  trainingDeliveryEnabled?: boolean;
  pendingTrainingProposal?: AssistantTrainingProposalPreview;
  pendingContentProposal?: AssistantContentProposalPreview;
  conversation: AssistantConversation;
  quota: AssistantQuotaStatus;
  pendingRequestId: string | null;
}

export type GetAssistantConversationRequest = Record<string, never>;

export interface GetAssistantConversationResponse {
  timelineNotesEnabled?: boolean;
  activityTagChangesEnabled?: boolean;
  timelineNoteChangesEnabled?: boolean;
  measurementChangesEnabled?: boolean;
  trainingThresholdsEnabled?: boolean;
  reflectionChangesEnabled?: boolean;
  trainingPlansEnabled?: boolean;
  trainingPlanChangesEnabled?: boolean;
  trainingDeliveryEnabled?: boolean;
  pendingTrainingProposal?: AssistantTrainingProposalPreview;
  pendingContentProposal?: AssistantContentProposalPreview;
  conversation: AssistantConversation | null;
  pendingRequestId: string | null;
  locationAccess: AssistantLocationAccess;
}

export interface ResetAssistantConversationRequest {
  /** Expected active generation; null asserts there is no unexpired conversation. Missing is legacy, notes-off only. */
  conversationId?: string | null;
  timelineNotesEnabled?: boolean;
  activityTagChangesEnabled?: boolean;
  timelineNoteChangesEnabled?: boolean;
  measurementChangesEnabled?: boolean;
  trainingThresholdsEnabled?: boolean;
  reflectionChangesEnabled?: boolean;
  trainingPlansEnabled?: boolean;
  trainingPlanChangesEnabled?: boolean;
  trainingDeliveryEnabled?: boolean;
  locationAccess: AssistantLocationAccess;
}

export interface ResetAssistantConversationResponse {
  timelineNotesEnabled?: boolean;
  activityTagChangesEnabled?: boolean;
  timelineNoteChangesEnabled?: boolean;
  measurementChangesEnabled?: boolean;
  trainingThresholdsEnabled?: boolean;
  reflectionChangesEnabled?: boolean;
  trainingPlansEnabled?: boolean;
  trainingPlanChangesEnabled?: boolean;
  trainingDeliveryEnabled?: boolean;
  conversation: AssistantConversation;
}

export interface ApplyAssistantTrainingProposalRequest {
  proposalRef: string;
  permissionMode: 'schedule' | 'delivery' | 'combined';
  conversationId: string;
  confirm: boolean;
}

export interface ApplyAssistantTrainingProposalResponse {
  status: 'applied' | 'partially_applied' | 'dismissed';
  scheduleRevision: number;
  changes: Array<{ index: number; kind: string; status: 'applied' | 'already_applied' | 'failed'; message: string }>;
  providers: Array<{ index: number; provider: 'garmin' | 'coros' | 'wahoo' | 'suunto'; status: 'queued' | 'applied' | 'already_applied' | 'blocked' | 'failed'; message: string }>;
}

export interface ApplyAssistantContentProposalRequest {
  proposalRef: string;
  conversationId: string;
  confirm: boolean;
}

export interface ApplyAssistantContentProposalResponse {
  status: 'applied' | 'dismissed';
  kind: AssistantContentProposalKind;
  message: string;
}
