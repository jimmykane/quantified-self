import { PlanGenerationService } from '../../services/plan-generation.service';
import type { PlanAssistantRequest } from '@shared/training-plan-generation';
import { TrainingGoalDetailsComponent } from '../training-goals/training-goal-details.component';
import { assistantReflectionReviewDetails } from '../../helpers/assistant-reflection-review.helper';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { TextFieldModule } from '@angular/cdk/text-field';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { Auth, type FirebaseUserType } from 'app/firebase/auth';
import {
  ASSISTANT_MAX_MESSAGE_CHARS,
  isAssistantLocationAccess,
  isValidAssistantRequestId,
  type AssistantChatRequest,
  type AssistantContentProposalKind,
  type AssistantContentProposalPreview,
  type AssistantConversation,
  type AssistantLocationAccess,
  type AssistantMessage,
  type AssistantTrainingProposalPreview,
  type AssistantVisual,
  type CancelAssistantChatResponse,
  type GetAssistantConversationResponse,
} from '@shared/assistant.types';
import type { AssistantQuotaStatus } from '@shared/assistant.types';
import { ASSISTANT_CREATE_PLAN_PROMPT } from '@shared/assistant.prompts';
import { MaterialModule } from '../../modules/material.module';
import { AssistantQuotaService, hasSameAssistantQuotaWindow, watchAssistantQuotaRenewal } from '../../services/assistant-quota.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { assistantMeasurementReviewDetails } from '../../helpers/assistant-measurement-review.helper';
import { assistantTrainingDeletionReview } from '../../helpers/assistant-training-deletion-review.helper';
import { formatAssistantCalendarDate, formatAssistantCalendarRange } from '../../helpers/assistant-message-format.helper';
import {
  AssistantError,
  AssistantService,
} from '../../services/assistant.service';
import {
  AssistantExploreBottomSheetComponent,
  type AssistantExploreBottomSheetResult,
} from './assistant-explore-bottom-sheet.component';
import { AssistantVisualChartComponent } from './assistant-visual-chart.component';
import {
  AssistantVisualDetailComponent,
  type AssistantVisualDetailData,
} from './assistant-visual-detail.component';
import { AssistantVisualMapComponent } from './assistant-visual-map.component';
import { AssistantMessageBodyComponent } from './assistant-message-body.component';
import { AssistantWorkoutReviewComponent } from './assistant-workout-review.component';

const ASSISTANT_PENDING_INITIAL_POLL_INTERVAL_MS = 2_000;
const ASSISTANT_PENDING_MAX_POLL_INTERVAL_MS = 5_000;
const ASSISTANT_PENDING_POLL_BACKOFF_FACTOR = 1.5;
const ASSISTANT_PENDING_RECOVERY_TIMEOUT_MS = (4 * 60 * 1_000) + 30_000;
const ASSISTANT_PENDING_REGISTRATION_GRACE_MS = 15_000;
const ASSISTANT_PENDING_REQUEST_STORAGE_KEY = 'quantified-self.assistant.pending-request-id';
const ASSISTANT_PENDING_REQUEST_STORAGE_VERSION = 2 as const;
const ASSISTANT_PENDING_REQUEST_FUTURE_SKEW_MS = 30_000;

interface RememberedAssistantRequestId {
  storageVersion: typeof ASSISTANT_PENDING_REQUEST_STORAGE_VERSION;
  uid: string;
  requestId: string;
  conversationId?: string;
  cancelRequestedAtMs?: number;
}

interface AssistantPendingRequest extends AssistantChatRequest, RememberedAssistantRequestId {
  submittedAtMs: number;
}

type RememberedAssistantRequest = AssistantPendingRequest | RememberedAssistantRequestId | {
  requestId: string;
};

interface AssistantContentProposalReview {
  proposal: AssistantContentProposalPreview;
  title: string;
  details: string[];
}

function contentProposalTitle(kind: AssistantContentProposalKind): string {
  if (kind === 'save_workout_reflection') return 'Review workout reflection';
  if (kind === 'delete_workout_reflection') return 'Review permanent reflection deletion';
  if (kind === 'create_manual_measurement') return 'Review new manual measurement';
  if (kind === 'update_manual_measurement') return 'Review manual measurement changes';
  if (kind === 'delete_manual_measurement') return 'Review permanent measurement deletion';
  if (kind === 'apply_training_threshold_change') return 'Review Training thresholds';
  if (kind === 'update_event_tags') return 'Review event tag change';
  if (kind === 'delete_timeline_note') return 'Review permanent note deletion';
  if (kind === 'create_timeline_note') return 'Review new Timeline note';
  return 'Review Timeline note changes';
}

const SAVED_WORKOUT_CHANGE_KINDS = new Set(['create', 'save-workout', 'copy', 'update', 'set-status', 'delete', 'place']);

function isSavedWorkoutProposal(proposal: AssistantTrainingProposalPreview): boolean {
  return proposal.changes.length > 0
    && proposal.changes.every(change => SAVED_WORKOUT_CHANGE_KINDS.has(change.kind));
}

function contentProposalDetails(proposal: AssistantContentProposalPreview): string[] {
  if (proposal.kind === 'apply_training_threshold_change') {
    const review = proposal.thresholdReview;
    if (!review) return [];
    const labels = { functionalThresholdPower: 'FTP', lactateThresholdHR: 'Threshold HR', swimThresholdSpeed: 'CSS',
      runningThresholdSpeed: 'Running threshold pace', restingHeartRate: 'Resting HR', maxHeartRate: 'Maximum HR' } as const;
    const text = (value: import('@shared/training-thresholds').TrainingThresholdValue | null | undefined) => value ? `${value.displayValue} ${value.displayUnit}` : 'Not set';
    const formula = (value: typeof review.before.hrAlgorithm) => value === 'BANISTER' ? 'Banister'
      : value === 'THRESHOLD' ? 'Threshold HR (estimate)' : 'Automatic (existing behavior)';
    return [review.familyLabel, ...Object.entries(labels).filter(([key]) =>
      key in review.before || key in review.after).map(([key, label]) => {
      const metric = key as keyof typeof labels;
      return `${label}: ${text(review.before[metric])} → ${text(review.after[metric])}`;
    }), ...('hrAlgorithm' in review.before || 'hrAlgorithm' in review.after
      ? [`HR formula: ${formula(review.before.hrAlgorithm)} → ${formula(review.after.hrAlgorithm)}`] : []),
      'Applies to future workouts only. Imported TSS and valid file calibration keep priority.'];
  }
  const args = proposal.arguments as Record<string, unknown>;
  if (proposal.kind === 'update_event_tags') {
    const before = Array.isArray(args['expectedTags']) ? args['expectedTags'].join(', ') || 'No tags' : 'No tags';
    const after = Array.isArray(args['tags']) ? args['tags'].join(', ') || 'No tags' : 'No tags';
    return [
      `Current: ${before}`,
      `New: ${after}`,
      'All workouts in the same event share these tags.',
    ];
  }
  if (proposal.kind === 'delete_timeline_note') {
    return ['The selected Timeline note and its text will be permanently deleted.'];
  }
  const dates = args['endDate'] === null
    ? `${formatAssistantCalendarDate(String(args['startDate']))} – ongoing`
    : args['startDate'] === args['endDate']
      ? formatAssistantCalendarDate(String(args['startDate']))
      : formatAssistantCalendarRange(String(args['startDate']), String(args['endDate']));
  const readableChoice = (value: unknown): string => String(value)
    .replaceAll('_', ' ')
    .replace(/^./, firstCharacter => firstCharacter.toUpperCase());
  return [
    `Title: ${args['title']}`,
    `Dates: ${dates}`,
    `Category: ${readableChoice(args['category'])}`,
    `Details: ${typeof args['details'] === 'string' && args['details'] ? args['details'] : 'None'}`,
    `Charts and calendar: ${args['showOnCharts'] ? 'Shown' : 'Hidden'}`,
    `Color: ${readableChoice(args['color'])}`,
    `Time zone: ${args['timeZone']}`,
  ];
}

@Component({
  selector: 'app-assistant-page',
  standalone: true,
  imports: [TrainingGoalDetailsComponent,
    CommonModule,
    ReactiveFormsModule,
    RouterModule,
    MaterialModule,
    TextFieldModule,
    AssistantVisualChartComponent,
    AssistantVisualMapComponent,
    AssistantMessageBodyComponent,
    AssistantWorkoutReviewComponent,
  ],
  templateUrl: './assistant-page.component.html',
  styleUrls: ['./assistant-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantPageComponent implements OnInit, OnDestroy {
  private readonly assistantService = inject(AssistantService);
  private readonly planGeneration = inject(PlanGenerationService);
  readonly planRequest = signal<PlanAssistantRequest | null>(null);
  private planRequestSession: FirebaseUserType | null = null;
  readonly planRequestBusy = computed(() => this.loadingConversation() || !!this.conversationLoadError()
    || this.sending() || this.resetting() || this.proposalActionInProgress() || !!this.pendingRequestId());
  private readonly quotaService = inject(AssistantQuotaService);
  private readonly hapticsService = inject(AppHapticsService);
  private readonly userSettings = inject(AppUserSettingsQueryService);
  readonly workoutReviewUnitSettings = computed(() => this.userSettings.unitSettings());
  readonly compactWorkoutReviews = computed(() => (this.pendingTrainingProposal()?.workoutReviews?.length ?? 0) > 3);
  private readonly bottomSheet = inject(MatBottomSheet);
  private readonly dialog = inject(MatDialog);
  private readonly breakpointObserver = inject(BreakpointObserver);
  private readonly auth = inject(Auth);
  private readonly assistantPage = viewChild<ElementRef<HTMLElement>>('assistantPage');
  private readonly conversationEnd = viewChild<ElementRef<HTMLElement>>('conversationEnd');
  private readonly retryRequest = signal<AssistantPendingRequest | null>(null);
  private readonly pendingRequestId = signal<string | null>(null);
  private readonly pendingStopRequest = signal<RememberedAssistantRequestId | null>(null);
  private sendAttempt = 0;
  private quotaSequence = 0;
  private appliedQuotaSequence = 0;
  private currentQuotaRefresh: { uid: string; queued: boolean; completion: Promise<void> } | null = null;
  private lastStoppedRequestId: string | null = null;
  private stopQuotaRefresh = 0;
  private stopQuotaTimer?: ReturnType<typeof setTimeout>;
  private pendingPollTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPollIntervalMs = ASSISTANT_PENDING_INITIAL_POLL_INTERVAL_MS;
  private pendingRecoveryDeadlineMs = 0;
  private pendingRegistrationDeadlineMs = 0;
  private pendingOwnerUid: string | null = null;
  private viewOwnerUid: string | null = null;
  private destroyed = false;

  readonly maxMessageChars = ASSISTANT_MAX_MESSAGE_CHARS;
  readonly composerPlaceholder = 'Ask about your training or create a plan…';
  readonly promptControl = new FormControl('', {
    nonNullable: true,
    validators: [
      Validators.required,
      Validators.pattern(/\S/),
      Validators.maxLength(ASSISTANT_MAX_MESSAGE_CHARS),
    ],
  });
  private readonly promptValue = toSignal(this.promptControl.valueChanges, {
    initialValue: this.promptControl.value,
  });
  readonly conversation = signal<AssistantConversation | null>(null);
  readonly locationAccess = signal<AssistantLocationAccess>('coordinate_free');
  readonly timelineNotesEnabled = signal(false);
  readonly activityTagChangesEnabled = signal(false);
  readonly timelineNoteChangesEnabled = signal(false);
  readonly measurementChangesEnabled = signal(true);
  readonly trainingThresholdsEnabled = signal(false);
  readonly reflectionChangesEnabled = signal(true);
  readonly trainingPlansEnabled = signal(false);
  readonly trainingPlanChangesEnabled = signal(false);
  readonly trainingDeliveryEnabled = signal(false);
  readonly pendingTrainingProposal = signal<AssistantTrainingProposalPreview | null>(null);
  readonly trainingDeletionReview = computed(() => assistantTrainingDeletionReview(this.pendingTrainingProposal()));
  readonly pendingGarminReplacement = computed(() =>
    this.pendingTrainingProposal()?.changes[0]?.kind === 'garmin-workout-replacement');
  readonly pendingSavedWorkoutProposal = computed(() => {
    const proposal = this.pendingTrainingProposal();
    return proposal !== null && isSavedWorkoutProposal(proposal);
  });
  readonly pendingContentProposal = signal<AssistantContentProposalPreview | null>(null);
  readonly applyingTrainingProposal = signal(false);
  readonly trainingProposalResult = signal<string | null>(null);
  readonly applyingContentProposal = signal(false);
  readonly contentProposalResult = signal<string | null>(null);
  readonly proposalActionInProgress = computed(
    () => this.applyingTrainingProposal() || this.applyingContentProposal(),
  );
  readonly contentProposalReview = computed<AssistantContentProposalReview | null>(() => {
    const proposal = this.pendingContentProposal();
    return proposal === null ? null : {
      proposal,
      title: contentProposalTitle(proposal.kind),
      details: proposal.kind.endsWith('_manual_measurement')
        ? assistantMeasurementReviewDetails(proposal, this.userSettings.unitSettings())
        : proposal.kind.endsWith('_workout_reflection') ? assistantReflectionReviewDetails(proposal)
        : contentProposalDetails(proposal),
    };
  });
  readonly preciseActivityLocationsEnabled = computed(
    () => this.locationAccess() === 'precise_activity',
  );
  readonly trainingAccessStatus = computed(() => {
    if (!this.trainingPlansEnabled()) return null;
    const changeCount = Number(this.trainingPlanChangesEnabled())
      + Number(this.trainingDeliveryEnabled());
    return changeCount === 0
      ? 'Training read on'
      : `Training read + ${changeCount} change${changeCount === 1 ? '' : 's'}`;
  });
  readonly contentAccessStatus = computed(() => {
    const labels = [
      ...(this.measurementChangesEnabled() ? ['Manual measurements'] : []),
      ...(this.trainingThresholdsEnabled() ? ['Training thresholds'] : []),
      ...(this.reflectionChangesEnabled() ? ['Private workout reflections'] : []),
      ...(this.activityTagChangesEnabled() ? ['Tag changes'] : []),
      ...(this.timelineNotesEnabled()
        ? [this.timelineNoteChangesEnabled() ? 'Notes read/change' : 'Notes read']
        : []),
    ];
    return labels.length > 0 ? labels.join(' · ') : null;
  });
  readonly pendingUserMessage = signal<AssistantMessage | null>(null);
  readonly quota = signal<AssistantQuotaStatus | null>(null);
  readonly loadingConversation = signal(true);
  readonly sending = signal(false);
  readonly stopping = signal(false);
  readonly responseStatus = signal<string | null>(null);
  readonly stopResponseAvailable = computed(() => this.sending() && !!this.pendingRequestId());
  readonly composerActionLabel = computed(() => this.stopping() ? 'Stopping response'
    : this.pendingStopRequest() ? 'Retry Stop'
    : this.stopResponseAvailable() ? 'Stop response'
    : this.sending() ? 'Sending message' : 'Send message');
  readonly resetting = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly conversationLoadError = signal<string | null>(null);
  readonly activeMapKey = signal<string | null>(null);
  readonly expandedMap = signal(false);
  readonly visualDetailOpen = signal(false);
  readonly messages = computed(() => {
    const storedMessages = this.conversation()?.messages || [];
    const pendingMessage = this.pendingUserMessage();
    return pendingMessage
      ? [...storedMessages, pendingMessage]
      : storedMessages;
  });
  readonly isEmpty = computed(() => this.messages().length === 0);
  readonly quotaBlocked = computed(() => {
    const status = this.quota();
    return status !== null
      && (!status.isEligible || status.remainingCount <= 0);
  });
  readonly quotaPreventsSend = computed(() => {
    const retryRequest = this.retryRequest();
    const currentUid = this.auth.currentUser?.uid;
    const isCurrentAccountRetry = !!retryRequest
      && !!currentUid
      && retryRequest.uid === currentUid
      && retryRequest.message === this.promptValue().trim();
    return this.quotaBlocked()
      && !isCurrentAccountRetry;
  });
  readonly quotaText = computed(() => {
    const status = this.quota();
    if (!status) {
      return this.loadingConversation()
        ? 'Loading allowance'
        : 'Allowance checked when you send';
    }
    return `${status.remainingCount} of ${status.limit} remaining`;
  });

  constructor() {
    watchAssistantQuotaRenewal(this.quota, () => this.refreshCurrentQuota(), () => this.viewOwnerUid);
  }

  private applyQuota(sequence: number, status: AssistantQuotaStatus | null): boolean {
    if (sequence < this.appliedQuotaSequence) return false;
    this.appliedQuotaSequence = sequence;
    this.quota.set(status);

    return true;
  }

  private async refreshQuota(current: () => boolean): Promise<number | null> {
    const sequence = ++this.quotaSequence;
    const status = await this.quotaService.loadQuotaStatus().catch(() => null);

    return current() && this.applyQuota(sequence, status) ? sequence : null;
  }

  private refreshCurrentQuota(): Promise<void> {
    const uid = this.viewOwnerUid;

    if (!uid || !this.canApplyAccountResult(uid)) return Promise.resolve();
    const pending = this.currentQuotaRefresh;

    if (pending?.uid === uid) {
      // Coalesce callers arriving during a read into one subsequent read.
      // Its snapshot must also cover the event that arrived during the first read.
      pending.queued = true;

      return pending.completion;
    }

    const refresh = { uid, queued: true, completion: Promise.resolve() };
    this.currentQuotaRefresh = refresh;
    const current = () => this.currentQuotaRefresh === refresh && this.canApplyAccountResult(uid);
    refresh.completion = (async () => {
      try {
        while (refresh.queued && current()) {
          refresh.queued = false;
          await this.refreshQuota(current);
        }
      } finally {
        if (this.currentQuotaRefresh === refresh) this.currentQuotaRefresh = null;
      }
    })();

    return refresh.completion;
  }

  async ngOnInit(): Promise<void> {
    await this.loadConversation();
  }

  async retryConversationLoad(): Promise<void> {
    if (this.loadingConversation()) {
      return;
    }
    await this.loadConversation();
  }

  private async loadConversation(): Promise<void> {
    this.loadingConversation.set(true);
    this.conversationLoadError.set(null);
    const initializingUid = this.auth.currentUser?.uid;
    if (this.viewOwnerUid !== (initializingUid ?? null)) this.clearAccountView();
    this.viewOwnerUid = initializingUid ?? null;
    const rememberedRequest = this.readRememberedPendingRequest();
    let requestToResume: AssistantPendingRequest | null = null;
    let requestToStop: RememberedAssistantRequestId | null = null;
    const rememberedStop = rememberedRequest && 'cancelRequestedAtMs' in rememberedRequest
      && rememberedRequest.cancelRequestedAtMs !== undefined ? rememberedRequest : null;

    const quotaSequence = ++this.quotaSequence;

    const [conversationResult, quotaResult] = await Promise.allSettled([
      this.assistantService.getConversationState(),
      this.quotaService.loadQuotaStatus(),
    ]);
    if (this.destroyed || this.viewOwnerUid !== (initializingUid ?? null)) return;
    if (!initializingUid || this.auth.currentUser?.uid !== initializingUid) {
      this.clearRememberedPendingRequest(rememberedRequest?.requestId);
      this.clearAccountView();
      this.loadingConversation.set(false);
      return;
    }
    if (conversationResult.status === 'fulfilled') {
      const state = conversationResult.value;
      this.conversation.set(state.conversation);
      this.locationAccess.set(state.locationAccess ?? 'coordinate_free');
      this.timelineNotesEnabled.set(state.timelineNotesEnabled === true);
      this.trainingThresholdsEnabled.set(state.trainingThresholdsEnabled === true);
      this.activityTagChangesEnabled.set(state.activityTagChangesEnabled === true);
      this.timelineNoteChangesEnabled.set(state.timelineNoteChangesEnabled === true);
      this.measurementChangesEnabled.set(state.conversation ? state.measurementChangesEnabled === true
        : rememberedRequest ? 'measurementChangesEnabled' in rememberedRequest && rememberedRequest.measurementChangesEnabled === true : true);
      this.reflectionChangesEnabled.set(state.conversation ? state.reflectionChangesEnabled === true
        : rememberedRequest ? 'reflectionChangesEnabled' in rememberedRequest && rememberedRequest.reflectionChangesEnabled === true : true);
      this.trainingPlansEnabled.set(state.trainingPlansEnabled === true);
      this.trainingPlanChangesEnabled.set(state.trainingPlanChangesEnabled === true);
      this.trainingDeliveryEnabled.set(state.trainingDeliveryEnabled === true);
      this.pendingTrainingProposal.set(state.pendingTrainingProposal ?? null);
      this.pendingContentProposal.set(state.pendingContentProposal ?? null);
      if (rememberedRequest
        && this.hasCompletedRequest(state.conversation, rememberedRequest.requestId)) {
        this.clearRememberedPendingRequest(rememberedRequest.requestId);
      } else if (rememberedStop) {
        if (state.pendingRequestId === rememberedStop.requestId
          || Date.now() - (rememberedStop.cancelRequestedAtMs ?? 0) <= ASSISTANT_PENDING_RECOVERY_TIMEOUT_MS) {
          if (this.isResumablePendingRequest(rememberedStop)) this.restorePendingUserMessage(rememberedStop);
          requestToStop = rememberedStop;
        } else {
          this.clearRememberedPendingRequest(rememberedStop.requestId);
          if (this.isResumablePendingRequest(rememberedStop)) {
            this.promptControl.setValue(rememberedStop.message);
          }
          if (state.pendingRequestId) this.startPendingResponseRecovery(state.pendingRequestId);
        }
      } else if (state.pendingRequestId) {
        if (rememberedRequest?.requestId === state.pendingRequestId
          && this.isResumablePendingRequest(rememberedRequest)) {
          this.restorePendingUserMessage(rememberedRequest);
        } else if (rememberedRequest
          && this.isResumablePendingRequest(rememberedRequest)) {
          this.promptControl.setValue(rememberedRequest.message);
          this.clearRememberedPendingRequest(rememberedRequest.requestId);
        }
        this.startPendingResponseRecovery(state.pendingRequestId);
      } else if (rememberedRequest
        && this.isResumablePendingRequest(rememberedRequest)) {
        if (this.canResumePendingRequest(rememberedRequest, state.conversation)) {
          requestToResume = rememberedRequest;
        } else {
          this.restoreExpiredPendingRequest(rememberedRequest);
        }
      } else if (rememberedRequest) {
        this.startPendingResponseRecovery(rememberedRequest.requestId, true);
      } else {
        this.clearRememberedPendingRequest();
      }
    } else if (rememberedStop) {
      this.conversationLoadError.set(this.assistantService.getErrorMessage(conversationResult.reason));
    } else if (rememberedRequest
      && this.isRetryablePendingStateError(conversationResult.reason)) {
      if (this.isResumablePendingRequest(rememberedRequest)
        && this.isFreshPendingRequest(rememberedRequest)) {
        // A remembered request is not authority for the conversation's permissions.
        // Keep it intact until the server confirms the generation and access state.
        this.conversationLoadError.set(this.assistantService.getErrorMessage(conversationResult.reason));
      } else if (this.isResumablePendingRequest(rememberedRequest)) {
        this.restoreExpiredPendingRequest(rememberedRequest);
      } else {
        this.startPendingResponseRecovery(rememberedRequest.requestId, true);
      }
    } else {
      this.clearRememberedPendingRequest(rememberedRequest?.requestId);
      this.errorMessage.set(null);
      this.conversationLoadError.set(
        this.assistantService.getErrorMessage(conversationResult.reason),
      );
    }
    if (quotaResult.status === 'fulfilled') {
      this.applyQuota(quotaSequence, quotaResult.value);
    }
    this.loadingConversation.set(false);
    if (!this.planRequest() && !this.conversationLoadError()) {
      this.planRequest.set(this.planGeneration.take(initializingUid));
      this.planRequestSession = this.planRequest() ? this.auth.currentUser : null;
    }
    if (requestToResume) {
      this.retryRequest.set(requestToResume);
      this.promptControl.setValue(requestToResume.message);
      void this.sendMessage();
    }
    if (requestToStop) {
      this.pendingStopRequest.set(requestToStop);
      this.pendingRequestId.set(requestToStop.requestId);
      this.sending.set(true);
      void this.stopResponse(false);
    }
    if (!this.isEmpty()) {
      this.scrollToConversationEnd();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.cancelPendingResponsePoll();
    this.cancelStopQuotaRefresh();
  }

  useStarterPrompt(prompt: string): void {
    this.promptControl.setValue(prompt);
    this.promptControl.markAsDirty();
  }

  async startPlanChat(): Promise<void> {
    const request = this.planRequest(), session = this.planRequestSession;
    if (!request || this.planRequestBusy() || !this.canApplyAccountResult(session?.uid ?? null)) return;
    if (this.auth.currentUser !== session) { this.planRequest.set(null); return; }
    const replaced = await this.replaceConversation('coordinate_free', false, request.timelineNotesEnabled,
      true, true, false, false, false, false, false, false);
    if (replaced && !this.destroyed && this.auth.currentUser === session && this.planRequest() === request) {
      this.useStarterPrompt(request.prompt);
      this.planRequest.set(null);
      this.planRequestSession = null;
    }
  }

  dismissPlanRequest(): void {
    if (!this.planRequest() || this.resetting()) return;
    this.hapticsService.selection();
    this.planRequest.set(null);
    this.planRequestSession = null;
  }

  startPlan(): void {
    if (this.promptControl.value === ASSISTANT_CREATE_PLAN_PROMPT) return;
    this.useStarterPrompt(ASSISTANT_CREATE_PLAN_PROMPT);
    this.hapticsService.selection();
  }

  openExploreSheet(): void {
    if (this.loadingConversation()
      || this.conversationLoadError()
      || this.sending()
      || this.resetting()
      || this.proposalActionInProgress()) {
      return;
    }
    const openingUid = this.viewOwnerUid;
    if (!this.canApplyAccountResult(openingUid)) return;
    const openingConversationId = this.conversation()?.conversationId ?? null;
    this.bottomSheet.open(AssistantExploreBottomSheetComponent, {
      data: { conversationId: openingConversationId, locationAccess: this.locationAccess(), timelineNotesEnabled: this.timelineNotesEnabled(),
        activityTagChangesEnabled: this.activityTagChangesEnabled(),
        timelineNoteChangesEnabled: this.timelineNoteChangesEnabled(),
        measurementChangesEnabled: this.measurementChangesEnabled(),
        trainingThresholdsEnabled: this.trainingThresholdsEnabled(),
        reflectionChangesEnabled: this.reflectionChangesEnabled(),
        trainingPlansEnabled: this.trainingPlansEnabled(), trainingPlanChangesEnabled: this.trainingPlanChangesEnabled(),
        trainingDeliveryEnabled: this.trainingDeliveryEnabled() },
    })
      .afterDismissed()
      .subscribe((result: AssistantExploreBottomSheetResult | undefined) => {
        if (!this.canApplyAccountResult(openingUid)) return;
        if ((this.conversation()?.conversationId ?? null) !== openingConversationId) return;
        if (result?.kind === 'prompt') {
          this.useStarterPrompt(result.prompt);
        } else if (result?.kind === 'location_access') {
          void this.changeLocationAccess(result.locationAccess);
        } else if (result?.kind === 'training_plans') {
          if (result.enabled !== this.trainingPlansEnabled()) {
            void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(), result.enabled,
              result.enabled && this.trainingPlanChangesEnabled(), result.enabled && this.trainingDeliveryEnabled(),
              this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled());
          }
        } else if (result?.kind === 'training_plan_changes') {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            result.enabled || this.trainingPlansEnabled(), result.enabled, this.trainingDeliveryEnabled(),
            this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled());
        } else if (result?.kind === 'training_delivery') {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            result.enabled || this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), result.enabled,
            this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled());
        } else if (result?.kind === 'timeline_notes') {
          if (result.enabled !== this.timelineNotesEnabled()) {
            void this.replaceConversation(this.locationAccess(), true, result.enabled, this.trainingPlansEnabled(),
              this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(), this.activityTagChangesEnabled(),
              result.enabled && this.timelineNoteChangesEnabled());
          }
        } else if (result?.kind === 'activity_tag_changes') {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(),
            result.enabled, this.timelineNoteChangesEnabled());
        } else if (result?.kind === 'timeline_note_changes') {
          void this.replaceConversation(this.locationAccess(), true, result.enabled || this.timelineNotesEnabled(),
            this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(),
            this.activityTagChangesEnabled(), result.enabled);
        } else if (result?.kind === 'reflection_changes' && result.enabled !== this.reflectionChangesEnabled()) {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(),
            this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled(), this.measurementChangesEnabled(), result.enabled);
        } else if (result?.kind === 'training_thresholds') {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(),
            this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled(), this.measurementChangesEnabled(), this.reflectionChangesEnabled(), result.enabled);
        } else if (result?.kind === 'measurement_changes') {
          void this.replaceConversation(this.locationAccess(), true, this.timelineNotesEnabled(),
            this.trainingPlansEnabled(), this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(),
            this.activityTagChangesEnabled(), this.timelineNoteChangesEnabled(), result.enabled);
        }
      });
  }

  showInlineMap(mapKey: string): void {
    this.activeMapKey.set(mapKey);
  }

  openVisual(visual: AssistantVisual): void {
    if (this.visualDetailOpen()) {
      return;
    }
    const data: AssistantVisualDetailData = { visual };
    this.visualDetailOpen.set(true);
    if (visual.kind === 'map') {
      this.expandedMap.set(true);
    }
    let closed;
    try {
      closed = this.breakpointObserver.isMatched('(max-width: 720px)')
        ? this.bottomSheet.open(AssistantVisualDetailComponent, {
            data,
            ariaLabel: visual.title,
          }).afterDismissed()
        : this.dialog.open(AssistantVisualDetailComponent, {
            data,
            ariaLabel: visual.title,
            maxWidth: 'calc(100vw - 32px)',
          }).afterClosed();
    } catch (error) {
      this.visualDetailOpen.set(false);
      if (visual.kind === 'map') {
        this.expandedMap.set(false);
      }
      throw error;
    }
    closed.subscribe(() => {
      this.visualDetailOpen.set(false);
      if (visual.kind === 'map') {
        this.expandedMap.set(false);
      }
    });
  }

  async sendMessage(): Promise<void> {
    if (this.loadingConversation()
      || this.conversationLoadError()
      || this.sending()
      || this.resetting()
      || this.proposalActionInProgress()
      || this.quotaPreventsSend()
      || this.promptControl.invalid) {
      this.promptControl.markAsTouched();
      return;
    }
    const text = this.promptControl.value.trim();
    if (!text) {
      return;
    }
    const currentUid = this.viewOwnerUid ?? '';
    if (!this.canApplyAccountResult(currentUid)) return;
    const sendAttempt = ++this.sendAttempt;
    const quotaSequence = ++this.quotaSequence;
    const current = () => this.sendAttempt === sendAttempt && this.canApplyAccountResult(currentUid);
    this.cancelStopQuotaRefresh();
    this.lastStoppedRequestId = null;
    this.hapticsService.selection();
    this.errorMessage.set(null);
    this.responseStatus.set(null);
    this.sending.set(true);
    const activeConversation = this.conversation();
    const hadConversationMessages = this.messages().length > 0;
    const retryRequest = this.retryRequest();
    const request: AssistantPendingRequest = retryRequest?.message === text
      && retryRequest.uid === currentUid
      && (retryRequest.timelineNotesEnabled === true) === this.timelineNotesEnabled()
      && (retryRequest.activityTagChangesEnabled === true) === this.activityTagChangesEnabled()
      && (retryRequest.timelineNoteChangesEnabled === true) === this.timelineNoteChangesEnabled()
      && (retryRequest.measurementChangesEnabled === true) === this.measurementChangesEnabled()
      && (retryRequest.trainingThresholdsEnabled === true) === this.trainingThresholdsEnabled()
      && (retryRequest.reflectionChangesEnabled === true) === this.reflectionChangesEnabled()
      && (retryRequest.trainingPlansEnabled === true) === this.trainingPlansEnabled()
      && (retryRequest.trainingPlanChangesEnabled === true) === this.trainingPlanChangesEnabled()
      && (retryRequest.trainingDeliveryEnabled === true) === this.trainingDeliveryEnabled()
      && retryRequest.locationAccess === this.locationAccess()
      ? {
        ...retryRequest,
        ...(activeConversation?.conversationId
          ? { conversationId: activeConversation.conversationId }
          : {}),
      }
      : {
        storageVersion: ASSISTANT_PENDING_REQUEST_STORAGE_VERSION,
        uid: currentUid,
        message: text,
        requestId: globalThis.crypto.randomUUID(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        locationAccess: this.locationAccess(),
        ...(this.timelineNotesEnabled() ? { timelineNotesEnabled: true } : {}),
        ...(this.activityTagChangesEnabled() ? { activityTagChangesEnabled: true } : {}),
        ...(this.timelineNoteChangesEnabled() ? { timelineNoteChangesEnabled: true } : {}),
        ...(this.measurementChangesEnabled() ? { measurementChangesEnabled: true } : {}),
        ...(this.trainingThresholdsEnabled() ? { trainingThresholdsEnabled: true } : {}),
        ...(this.reflectionChangesEnabled() ? { reflectionChangesEnabled: true } : {}),
        ...(this.trainingPlansEnabled() ? { trainingPlansEnabled: true } : {}),
        ...(this.trainingPlanChangesEnabled() ? { trainingPlanChangesEnabled: true } : {}),
        ...(this.trainingDeliveryEnabled() ? { trainingDeliveryEnabled: true } : {}),
        submittedAtMs: Date.now(),
        ...(activeConversation?.conversationId
          ? { conversationId: activeConversation.conversationId }
          : {}),
      };
    this.retryRequest.set(request);
    this.pendingRequestId.set(request.requestId);
    this.rememberPendingRequest(request);
    this.pendingUserMessage.set({
      id: request.requestId,
      role: 'user',
      text,
      createdAt: new Date(request.submittedAtMs).toISOString(),
    });
    this.promptControl.setValue('');
    if (hadConversationMessages) {
      this.scrollToConversationEnd();
    }
    try {
      const response = await this.assistantService.sendMessage({
        requestId: request.requestId,
        message: text,
        timeZone: request.timeZone,
        locationAccess: request.locationAccess,
        ...(request.timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
        ...(request.activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
        ...(request.timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
        ...(request.measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
        ...(request.trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
        ...(request.reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
        ...(request.trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
        ...(request.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
        ...(request.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
        ...(request.conversationId
          ? { conversationId: request.conversationId }
          : {}),
      });
      if (!current()) return;
      this.conversation.set(response.conversation);
      this.pendingTrainingProposal.set(response.pendingTrainingProposal ?? null);
      this.pendingContentProposal.set(response.pendingContentProposal ?? null);

      // A chat settles the allowance it reserved. Only a current read can
      // reconcile a response from a different entitlement or renewal window.
      const currentQuota = this.quota();

      if (currentQuota && !hasSameAssistantQuotaWindow(response.quota, currentQuota)) {
        void this.refreshCurrentQuota();
      } else if (!this.applyQuota(quotaSequence, response.quota)) {
        void this.refreshCurrentQuota();
      }

      if (response.pendingRequestId === request.requestId) {
        this.errorMessage.set(null);
        this.startPendingResponseRecovery(request.requestId);
      } else {
        this.retryRequest.set(null);
        this.pendingRequestId.set(null);
        this.clearRememberedPendingRequest(request.requestId);
        this.hapticsService.success();
      }
    } catch (error) {
      if (!current()) return;
      if (error instanceof AssistantError && error.code === 'TURN_CANCELLED') {
        this.finishStoppedResponse(request.requestId, 'stopped');
        await this.refreshQuotaAfterStop(currentUid);
        return;
      }
      let refreshedConversation: AssistantConversation | null | undefined;
      let refreshedPendingRequestId: string | null | undefined;
      try {
        const refreshedState = await this.assistantService.getConversationState();
        if (!current()) return;
        refreshedConversation = refreshedState.conversation;
        refreshedPendingRequestId = refreshedState.pendingRequestId;
        this.locationAccess.set(refreshedState.locationAccess ?? 'coordinate_free');
        this.timelineNotesEnabled.set(refreshedState.timelineNotesEnabled === true);
        this.activityTagChangesEnabled.set(refreshedState.activityTagChangesEnabled === true);
        this.timelineNoteChangesEnabled.set(refreshedState.timelineNoteChangesEnabled === true);
        this.trainingThresholdsEnabled.set(refreshedState.trainingThresholdsEnabled === true);
        this.measurementChangesEnabled.set(refreshedState.conversation ? refreshedState.measurementChangesEnabled === true : true);
        this.reflectionChangesEnabled.set(refreshedState.conversation ? refreshedState.reflectionChangesEnabled === true
          : request.reflectionChangesEnabled === true);
        this.trainingPlansEnabled.set(refreshedState.trainingPlansEnabled === true);
        this.trainingPlanChangesEnabled.set(refreshedState.trainingPlanChangesEnabled === true);
        this.trainingDeliveryEnabled.set(refreshedState.trainingDeliveryEnabled === true);
        this.pendingTrainingProposal.set(refreshedState.pendingTrainingProposal ?? null);
        this.pendingContentProposal.set(refreshedState.pendingContentProposal ?? null);
      } catch {
        // Preserve the original send failure when reconciliation is unavailable.
      }
      if (!current()) return;
      if (refreshedConversation && this.isCompletedTurnRecovery(
        activeConversation,
        refreshedConversation,
        request.requestId,
        text,
      )) {
        this.conversation.set(refreshedConversation);
        this.errorMessage.set(null);
        this.retryRequest.set(null);
        this.pendingRequestId.set(null);
        this.clearRememberedPendingRequest(request.requestId);
        this.hapticsService.success();
      } else if (refreshedPendingRequestId === request.requestId) {
        if (refreshedConversation !== undefined) {
          this.conversation.set(refreshedConversation);
        }
        this.errorMessage.set(null);
        this.startPendingResponseRecovery(request.requestId);
      } else {
        this.pendingRequestId.set(null);
        if (refreshedConversation !== undefined) {
          this.clearRememberedPendingRequest(request.requestId);
        }
        if (activeConversation !== null
          && refreshedConversation !== undefined
          && refreshedConversation?.conversationId
            !== activeConversation.conversationId) {
          this.retryRequest.set(null);
        }
        if (refreshedConversation !== undefined) {
          this.conversation.set(refreshedConversation);
        }
        this.errorMessage.set(this.assistantService.getErrorMessage(error));
        this.promptControl.setValue(text);
        if (error instanceof AssistantError
          && error.code === 'CONVERSATION_CHANGED'
          && refreshedConversation !== undefined) {
          this.errorMessage.set(
            'The conversation changed in another tab. It has been refreshed; try again.',
          );
        }
        this.hapticsService.error();
      }

      await this.refreshQuota(current);
    } finally {
      if (current() && this.pendingRequestId() !== request.requestId) {
        this.pendingUserMessage.set(null);
        this.sending.set(false);
        if (this.isEmpty()) {
          this.scrollToPageStart();
        } else {
          this.scrollToConversationEnd();
        }
      } else if (this.sendAttempt !== sendAttempt && this.lastStoppedRequestId === request.requestId
        && this.canApplyAccountResult(currentUid)) {
        await this.refreshQuotaAfterStop(currentUid);
      }
    }
  }

  async stopResponse(withFeedback = true): Promise<void> {
    const requestId = this.pendingRequestId();
    const uid = this.viewOwnerUid;
    if (!requestId || !uid || !this.stopResponseAvailable() || this.stopping() || !this.canApplyAccountResult(uid)) return;
    const stored = this.readRememberedPendingRequest();
    const previousStop = this.pendingStopRequest();
    const conversationId = previousStop?.conversationId ?? this.conversation()?.conversationId;
    const stopRequest: RememberedAssistantRequestId = previousStop ?? {
      ...(stored?.requestId === requestId ? stored : {}),
      storageVersion: ASSISTANT_PENDING_REQUEST_STORAGE_VERSION,
      uid,
      requestId,
      ...(conversationId ? { conversationId } : {}),
      cancelRequestedAtMs: Date.now(),
    };
    const sendAttempt = ++this.sendAttempt;
    const current = () => this.sendAttempt === sendAttempt && this.pendingRequestId() === requestId
      && this.canApplyAccountResult(uid);
    this.cancelStopQuotaRefresh();
    this.rememberPendingRequest(stopRequest);
    this.pendingStopRequest.set(stopRequest);
    this.cancelPendingResponsePoll();
    this.errorMessage.set(null);
    this.responseStatus.set('Stopping response…');
    this.stopping.set(true);
    if (withFeedback) this.hapticsService.selection();

    try {
      const result = await this.assistantService.cancelMessage({
        requestId,
        ...(stopRequest.conversationId ? { conversationId: stopRequest.conversationId } : {}),
      });
      if (!current()) return;
      if (result.status !== 'stopped') {
        const state = await this.assistantService.getConversationState();
        if (!current()) return;
        this.applyRecoveredConversationState(state);
        this.finishStoppedResponse(requestId, result.status, state.pendingRequestId);
      } else {
        this.finishStoppedResponse(requestId, 'stopped');
        if (withFeedback) this.hapticsService.success();
      }
      await this.refreshQuotaAfterStop(uid);
    } catch {
      if (!current()) return;
      this.responseStatus.set(null);
      this.errorMessage.set('The stop could not be confirmed. Choose Retry Stop.');
      this.startPendingResponseRecovery(requestId, true);
      if (withFeedback) this.hapticsService.error();
    } finally {
      if (this.sendAttempt === sendAttempt && this.canApplyAccountResult(uid)) this.stopping.set(false);
    }
  }

  private cancelStopQuotaRefresh(): void {
    this.stopQuotaRefresh++;
    clearTimeout(this.stopQuotaTimer);
  }

  private async refreshQuotaAfterStop(
    uid: string,
    deadline = Date.now() + ASSISTANT_PENDING_RECOVERY_TIMEOUT_MS,
  ): Promise<void> {
    this.cancelStopQuotaRefresh();
    const refresh = this.stopQuotaRefresh;
    const sendAttempt = this.sendAttempt;
    const current = () => refresh === this.stopQuotaRefresh && sendAttempt === this.sendAttempt && this.canApplyAccountResult(uid);

    const sequence = await this.refreshQuota(current);

    if (sequence === null || sequence !== this.appliedQuotaSequence || !current()) return;
    const quota = this.quota();

    if (quota?.isEligible && quota.remainingCount === 0 && quota.activeRequestCount > 0) {
      if (Date.now() >= deadline) {
        this.quota.set(null);
        return;
      }
      this.stopQuotaTimer = setTimeout(() => {
        void this.refreshQuotaAfterStop(uid, deadline);
      }, ASSISTANT_PENDING_MAX_POLL_INTERVAL_MS);
    }
  }

  private finishStoppedResponse(
    requestId: string,
    status: CancelAssistantChatResponse['status'] | 'unconfirmed',
    nextRequestId?: string | null,
  ): void {
    const pendingText = this.pendingUserMessage()?.text;
    this.lastStoppedRequestId = status === 'stopped' ? requestId : null;
    this.cancelPendingResponsePoll();
    this.pendingStopRequest.set(null);
    this.clearRememberedPendingRequest(requestId);
    this.retryRequest.set(null);
    this.pendingRequestId.set(null);
    this.pendingUserMessage.set(null);
    this.sending.set(false);
    this.stopping.set(false);
    this.errorMessage.set(null);
    const messages = {
      stopped: 'Response stopped.',
      completed: 'The response already finished.',
      superseded: 'The conversation changed.',
      unconfirmed: 'The stop could not be confirmed.',
    };
    this.responseStatus.set(messages[status]);
    if (status !== 'completed' && pendingText && !this.promptControl.value) this.promptControl.setValue(pendingText);
    if (status === 'completed') this.scrollToConversationEnd();
    if (nextRequestId && nextRequestId !== requestId) this.startPendingResponseRecovery(nextRequestId);
  }

  async resetConversation(): Promise<void> {
    await this.replaceConversation('coordinate_free', false, false, false, false, false, false, false, true, true, false);
  }

  async applyPendingTrainingProposal(): Promise<void> {
    const proposal = this.pendingTrainingProposal();
    const conversationId = this.conversation()?.conversationId;
    if (!proposal || !conversationId || this.proposalActionInProgress()) return;
    this.applyingTrainingProposal.set(true);
    this.errorMessage.set(null);
    try {
      const result = await this.assistantService.applyTrainingProposal({
        proposalRef: proposal.proposalRef,
        permissionMode: proposal.permissionMode,
        conversationId,
        confirm: true,
      });
      this.pendingTrainingProposal.set(null);
      if (proposal.changes[0]?.kind === 'garmin-workout-replacement') {
        const provider = result.providers.length === 1 && result.providers[0].index === 0
          && result.providers[0].provider === 'garmin' ? result.providers[0] : null;
        const accepted = result.status === 'applied' && !result.changes.length && provider
          && ['applied', 'already_applied', 'queued'].includes(provider.status);
        this.trainingProposalResult.set(provider?.message
          ?? 'No Garmin replacement result was returned. Read the current sync status before trying again.');
        if (accepted) this.hapticsService.success(); else this.hapticsService.error();
        return;
      }
      if (assistantTrainingDeletionReview(proposal)) {
        this.trainingProposalResult.set(result.changes.map(change => change.message).join(' ')
          || 'No deletion result was returned. Check the current Training schedule before trying again.');
        if (!result.changes.length || result.changes.some(change => change.status === 'failed')) {
          this.hapticsService.error();
        } else {
          this.hapticsService.success();
        }
        return;
      }
      if (result.status === 'applied') {
        this.trainingProposalResult.set(proposal.goalReview ? 'Goal saved.' : isSavedWorkoutProposal(proposal)
          ? (result.changes[0]?.message ?? 'Saved workout change applied.')
          : 'Training changes applied. Provider updates or checks are queued where applicable.');
      } else {
        const affectedProviders = [...new Set(result.providers
          .filter(item => item.status === 'blocked' || item.status === 'failed')
          .map(item => item.provider[0].toUpperCase() + item.provider.slice(1)))];
        const providerDetail = affectedProviders.length
          ? ` ${affectedProviders.join(', ')} sync needs attention.`
          : '';
        this.trainingProposalResult.set(`Some Training changes were applied.${providerDetail} Ask the Assistant to read the current status before trying again.`);
      }
      this.hapticsService.success();
    } catch (error) {
      this.errorMessage.set(this.assistantService.getErrorMessage(error));
      this.hapticsService.error();
    } finally {
      this.applyingTrainingProposal.set(false);
    }
  }

  async dismissPendingTrainingProposal(): Promise<void> {
    if (this.proposalActionInProgress()) return;
    const proposal = this.pendingTrainingProposal();
    const conversationId = this.conversation()?.conversationId;
    if (!proposal || !conversationId) return;
    this.applyingTrainingProposal.set(true);
    try {
      await this.assistantService.applyTrainingProposal({ proposalRef: proposal.proposalRef,
        permissionMode: proposal.permissionMode, conversationId, confirm: false });
      this.pendingTrainingProposal.set(null);
      this.trainingProposalResult.set('Training proposal dismissed. Nothing was changed.');
      this.hapticsService.selection();
    } catch (error) {
      this.errorMessage.set(this.assistantService.getErrorMessage(error));
      this.hapticsService.error();
    } finally {
      this.applyingTrainingProposal.set(false);
    }
  }

  async applyPendingContentProposal(): Promise<void> {
    const proposal = this.pendingContentProposal();
    const conversationId = this.conversation()?.conversationId;
    if (!proposal || !conversationId || this.proposalActionInProgress()) return;
    this.applyingContentProposal.set(true);
    this.errorMessage.set(null);
    try {
      const result = await this.assistantService.applyContentProposal({
        proposalRef: proposal.proposalRef,
        conversationId,
        confirm: true,
      });
      this.pendingContentProposal.set(null);
      this.contentProposalResult.set(result.message);
      this.hapticsService.success();
    } catch (error) {
      this.errorMessage.set(this.assistantService.getErrorMessage(error));
      this.hapticsService.error();
    } finally {
      this.applyingContentProposal.set(false);
    }
  }

  async dismissPendingContentProposal(): Promise<void> {
    const proposal = this.pendingContentProposal();
    const conversationId = this.conversation()?.conversationId;
    if (!proposal || !conversationId || this.proposalActionInProgress()) return;
    this.applyingContentProposal.set(true);
    try {
      await this.assistantService.applyContentProposal({
        proposalRef: proposal.proposalRef,
        conversationId,
        confirm: false,
      });
      this.pendingContentProposal.set(null);
      this.contentProposalResult.set('Proposed content change dismissed. Nothing was changed.');
      this.hapticsService.selection();
    } catch (error) {
      this.errorMessage.set(this.assistantService.getErrorMessage(error));
      this.hapticsService.error();
    } finally {
      this.applyingContentProposal.set(false);
    }
  }

  private async changeLocationAccess(
    locationAccess: AssistantLocationAccess,
  ): Promise<void> {
    if (locationAccess === this.locationAccess()) {
      return;
    }
    await this.replaceConversation(locationAccess, true, this.timelineNotesEnabled(), this.trainingPlansEnabled(),
      this.trainingPlanChangesEnabled(), this.trainingDeliveryEnabled(), this.activityTagChangesEnabled(),
      this.timelineNoteChangesEnabled());
  }

  private async replaceConversation(
    locationAccess: AssistantLocationAccess,
    preservePrompt: boolean,
    timelineNotesEnabled = false,
    trainingPlansEnabled = false,
    trainingPlanChangesEnabled = false,
    trainingDeliveryEnabled = false,
    activityTagChangesEnabled = false,
    timelineNoteChangesEnabled = false,
    measurementChangesEnabled = this.measurementChangesEnabled(),
    reflectionChangesEnabled = this.reflectionChangesEnabled(),
    trainingThresholdsEnabled = this.trainingThresholdsEnabled(),
  ): Promise<boolean> {
    if (this.loadingConversation()
      || this.conversationLoadError()
      || this.resetting()
      || this.sending()
      || this.proposalActionInProgress()) {
      return false;
    }
    const prompt = preservePrompt ? this.promptControl.value : '';
    const currentUid = this.viewOwnerUid ?? '';
    const session = this.auth.currentUser;
    const current = () => this.auth.currentUser === session && this.canApplyAccountResult(currentUid);
    if (!current()) return false;
    this.hapticsService.selection();
    this.resetting.set(true);
    this.errorMessage.set(null);
    this.responseStatus.set(null);
    this.lastStoppedRequestId = null;
    try {
      const conversation = await this.assistantService.resetConversation(
        locationAccess, timelineNotesEnabled, this.conversation()?.conversationId ?? null, trainingPlansEnabled,
        trainingPlanChangesEnabled, trainingDeliveryEnabled, activityTagChangesEnabled, timelineNoteChangesEnabled, measurementChangesEnabled, reflectionChangesEnabled, trainingThresholdsEnabled,
      );
      if (!current()) return false;
      this.conversation.set(conversation);
      this.locationAccess.set(locationAccess);
      this.timelineNotesEnabled.set(timelineNotesEnabled);
      this.activityTagChangesEnabled.set(activityTagChangesEnabled);
      this.timelineNoteChangesEnabled.set(timelineNoteChangesEnabled);
      this.measurementChangesEnabled.set(measurementChangesEnabled);
      this.reflectionChangesEnabled.set(reflectionChangesEnabled);
      this.trainingThresholdsEnabled.set(trainingThresholdsEnabled);
      this.trainingPlansEnabled.set(trainingPlansEnabled);
      this.trainingPlanChangesEnabled.set(trainingPlanChangesEnabled);
      this.trainingDeliveryEnabled.set(trainingDeliveryEnabled);
      this.pendingTrainingProposal.set(null);
      this.pendingContentProposal.set(null);
      this.hapticsService.success();
      this.cancelPendingResponsePoll();
      this.pendingRequestId.set(null);
      this.clearRememberedPendingRequest();
      this.retryRequest.set(null);
      this.activeMapKey.set(null);
      this.expandedMap.set(false);
      this.promptControl.setValue(prompt);
      this.scrollToPageStart();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (error instanceof AssistantError && error.code === 'CONVERSATION_CHANGED') {
        try {
          const state = await this.assistantService.getConversationState();
          if (!current()) return false;
          this.conversation.set(state.conversation);
          this.locationAccess.set(state.locationAccess ?? 'coordinate_free');
          this.timelineNotesEnabled.set(state.timelineNotesEnabled === true);
      this.trainingThresholdsEnabled.set(state.trainingThresholdsEnabled === true);
          this.activityTagChangesEnabled.set(state.activityTagChangesEnabled === true);
          this.timelineNoteChangesEnabled.set(state.timelineNoteChangesEnabled === true);
          this.measurementChangesEnabled.set(state.conversation ? state.measurementChangesEnabled === true : true);
          this.reflectionChangesEnabled.set(state.conversation ? state.reflectionChangesEnabled === true : true);
          this.trainingPlansEnabled.set(state.trainingPlansEnabled === true);
          this.trainingPlanChangesEnabled.set(state.trainingPlanChangesEnabled === true);
          this.trainingDeliveryEnabled.set(state.trainingDeliveryEnabled === true);
          this.pendingTrainingProposal.set(state.pendingTrainingProposal ?? null);
          this.pendingContentProposal.set(state.pendingContentProposal ?? null);
          this.retryRequest.set(null);
          if (state.pendingRequestId) this.startPendingResponseRecovery(state.pendingRequestId);
        } catch (refreshError) {
          if (!current()) return false;
          this.conversationLoadError.set(this.assistantService.getErrorMessage(refreshError));
        }
      }
      this.errorMessage.set(this.assistantService.getConversationUpdateErrorMessage(error));
      this.hapticsService.error();
      return false;
    } finally {
      if (this.canApplyAccountResult(currentUid)) this.resetting.set(false);
    }
  }

  handleComposerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) {
      return;
    }
    event.preventDefault();
    void this.sendMessage();
  }

  handleComposerSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void this.sendMessage();
  }

  private scrollToConversationEnd(): void {
    setTimeout(() => {
      const element = this.conversationEnd()?.nativeElement;
      if (!element || typeof element.scrollIntoView !== 'function') {
        return;
      }
      element.scrollIntoView({
        behavior: 'smooth',
        block: 'end',
      });
    });
  }

  private scrollToPageStart(): void {
    setTimeout(() => {
      const element = this.assistantPage()?.nativeElement;
      if (!element || typeof element.scrollIntoView !== 'function') {
        return;
      }
      element.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  }

  private startPendingResponseRecovery(
    requestId: string,
    awaitingServerRegistration = false,
  ): void {
    this.cancelPendingResponsePoll();
    this.rememberPendingRequestIdIfMissing(requestId);
    this.pendingRequestId.set(requestId);
    this.pendingOwnerUid = this.auth.currentUser?.uid ?? null;
    this.pendingPollIntervalMs = ASSISTANT_PENDING_INITIAL_POLL_INTERVAL_MS;
    this.pendingRecoveryDeadlineMs = Date.now() + ASSISTANT_PENDING_RECOVERY_TIMEOUT_MS;
    this.pendingRegistrationDeadlineMs = awaitingServerRegistration
      ? Date.now() + ASSISTANT_PENDING_REGISTRATION_GRACE_MS
      : 0;
    this.sending.set(true);
    this.schedulePendingResponsePoll(requestId);
  }

  private async pollPendingResponse(requestId: string): Promise<void> {
    const currentUid = this.pendingOwnerUid;
    const sendAttempt = this.sendAttempt;
    const recoveringStop = this.pendingStopRequest()?.requestId === requestId;
    const current = () => this.sendAttempt === sendAttempt && this.pendingRequestId() === requestId && !this.stopping()
      && this.canApplyAccountResult(currentUid);
    if (!currentUid || !current()) return;
    try {
      const state = await this.assistantService.getConversationState();
      if (!current()) return;
      this.applyRecoveredConversationState(state);
      if (this.hasCompletedRequest(state.conversation, requestId)) {
        if (recoveringStop) {
          this.finishStoppedResponse(requestId, 'completed', state.pendingRequestId);
          await this.refreshQuotaAfterStop(currentUid);
          return;
        }
        this.retryRequest.set(null);
        this.errorMessage.set(null);
        this.hapticsService.success();
        await this.finishPendingResponseRecovery(requestId);
        return;
      }
      if (state.pendingRequestId === requestId) {
        this.pendingRegistrationDeadlineMs = 0;
      } else if (state.pendingRequestId !== null
        || Date.now() >= this.pendingRegistrationDeadlineMs) {
        if (recoveringStop) {
          this.finishStoppedResponse(requestId, 'unconfirmed', state.pendingRequestId);
          await this.refreshQuotaAfterStop(currentUid);
          return;
        }
        this.errorMessage.set(
          this.pendingUserMessage()
            ? 'The Assistant could not answer this question. It is ready below to send again.'
            : 'The Assistant could not complete the previous question. Please send it again.',
        );
        this.hapticsService.error();
        await this.finishPendingResponseRecovery(requestId);
        return;
      }
    } catch (error) {
      if (!current()) return;
      if (!this.isRetryablePendingStateError(error)) {
        if (recoveringStop) {
          this.finishStoppedResponse(requestId, 'unconfirmed');
          this.errorMessage.set(this.assistantService.getErrorMessage(error));
          await this.refreshQuotaAfterStop(currentUid);
          return;
        }
        this.errorMessage.set(this.assistantService.getErrorMessage(error));
        this.hapticsService.error();
        await this.finishPendingResponseRecovery(requestId);
        return;
      }
      // A transient status-read failure is retried within the bounded turn lease.
    }
    if (!current()) return;
    if (Date.now() >= this.pendingRecoveryDeadlineMs) {
      if (recoveringStop) {
        this.finishStoppedResponse(requestId, 'unconfirmed');
        await this.refreshQuotaAfterStop(currentUid);
        return;
      }
      this.errorMessage.set(
        'The Assistant response is taking too long. Please try again.',
      );
      this.hapticsService.error();
      await this.finishPendingResponseRecovery(requestId);
      return;
    }
    this.schedulePendingResponsePoll(requestId);
  }

  private applyRecoveredConversationState(state: GetAssistantConversationResponse): void {
    this.conversation.set(state.conversation);
    this.locationAccess.set(state.locationAccess ?? 'coordinate_free');
    this.timelineNotesEnabled.set(state.timelineNotesEnabled === true);
    this.trainingThresholdsEnabled.set(state.trainingThresholdsEnabled === true);
    this.activityTagChangesEnabled.set(state.activityTagChangesEnabled === true);
    this.timelineNoteChangesEnabled.set(state.timelineNoteChangesEnabled === true);
    this.measurementChangesEnabled.set(state.conversation ? state.measurementChangesEnabled === true : true);
    if (state.conversation) this.reflectionChangesEnabled.set(state.reflectionChangesEnabled === true);
    this.trainingPlansEnabled.set(state.trainingPlansEnabled === true);
    this.trainingPlanChangesEnabled.set(state.trainingPlanChangesEnabled === true);
    this.trainingDeliveryEnabled.set(state.trainingDeliveryEnabled === true);
    this.pendingTrainingProposal.set(state.pendingTrainingProposal ?? null);
    this.pendingContentProposal.set(state.pendingContentProposal ?? null);
  }

  private async finishPendingResponseRecovery(requestId: string): Promise<void> {
    if (this.pendingRequestId() !== requestId) {
      return;
    }
    const currentUid = this.pendingOwnerUid;
    const sendAttempt = this.sendAttempt;
    const current = () => this.sendAttempt === sendAttempt && this.canApplyAccountResult(currentUid);
    if (!this.canApplyAccountResult(currentUid)) return;
    const pendingText = this.pendingUserMessage()?.text;
    this.cancelPendingResponsePoll();
    this.pendingRequestId.set(null);
    this.clearRememberedPendingRequest(requestId);
    this.pendingUserMessage.set(null);
    this.sending.set(false);
    if (this.errorMessage() && pendingText) {
      this.promptControl.setValue(pendingText);
    }

    await this.refreshQuota(current);

    if (!current()) return;

    if (this.isEmpty()) {
      this.scrollToPageStart();
    } else {
      this.scrollToConversationEnd();
    }
  }

  private cancelPendingResponsePoll(): void {
    if (this.pendingPollTimer !== null) {
      clearTimeout(this.pendingPollTimer);
      this.pendingPollTimer = null;
    }
  }

  private canApplyAccountResult(uid: string | null): boolean {
    if (this.destroyed) return false;
    // A later account load owns the view; an older completion must not clear it.
    if (this.viewOwnerUid !== uid) return false;
    if (uid && this.auth.currentUser?.uid === uid) return true;
    this.clearAccountView();
    return false;
  }

  private clearAccountView(): void {
    this.currentQuotaRefresh = null;
    this.cancelStopQuotaRefresh();
    this.planRequest.set(null);
    this.planRequestSession = null;
    this.cancelPendingResponsePoll();
    const requestId = this.pendingRequestId() ?? this.retryRequest()?.requestId;
    if (requestId) this.clearRememberedPendingRequest(requestId);
    this.conversation.set(null);
    this.locationAccess.set('coordinate_free');
    this.timelineNotesEnabled.set(false);
    this.activityTagChangesEnabled.set(false);
    this.timelineNoteChangesEnabled.set(false);
    this.measurementChangesEnabled.set(false);
    this.trainingThresholdsEnabled.set(false);
    this.reflectionChangesEnabled.set(false);
    this.trainingPlansEnabled.set(false);
    this.trainingPlanChangesEnabled.set(false);
    this.trainingDeliveryEnabled.set(false);
    this.pendingTrainingProposal.set(null);
    this.pendingContentProposal.set(null);
    this.trainingProposalResult.set(null);
    this.contentProposalResult.set(null);
    this.applyQuota(++this.quotaSequence, null);
    this.retryRequest.set(null);
    this.pendingRequestId.set(null);
    this.pendingStopRequest.set(null);
    this.lastStoppedRequestId = null;
    this.pendingOwnerUid = null;
    this.pendingUserMessage.set(null);
    this.promptControl.setValue('');
    this.activeMapKey.set(null);
    this.expandedMap.set(false);
    this.errorMessage.set(null);
    this.responseStatus.set(null);
    this.conversationLoadError.set(null);
    this.sending.set(false);
    this.stopping.set(false);
    this.resetting.set(false);
  }

  private schedulePendingResponsePoll(requestId: string): void {
    const delayMs = this.pendingPollIntervalMs;
    this.pendingPollIntervalMs = Math.min(
      Math.round(delayMs * ASSISTANT_PENDING_POLL_BACKOFF_FACTOR),
      ASSISTANT_PENDING_MAX_POLL_INTERVAL_MS,
    );
    this.pendingPollTimer = setTimeout(() => {
      void this.pollPendingResponse(requestId);
    }, delayMs);
  }

  private isRetryablePendingStateError(error: unknown): boolean {
    return !(error instanceof AssistantError) || error.code === 'UNAVAILABLE';
  }

  private rememberPendingRequest(request: RememberedAssistantRequestId): void {
    if (!request.uid) {
      return;
    }
    try {
      globalThis.sessionStorage?.setItem(
        ASSISTANT_PENDING_REQUEST_STORAGE_KEY,
        JSON.stringify(request),
      );
    } catch {
      // Server state still provides recovery when browser storage is unavailable.
    }
  }

  private rememberPendingRequestIdIfMissing(requestId: string): void {
    const rememberedRequest = this.readRememberedPendingRequest();
    if (rememberedRequest?.requestId === requestId) {
      return;
    }
    const uid = this.auth.currentUser?.uid;
    try {
      globalThis.sessionStorage?.setItem(
        ASSISTANT_PENDING_REQUEST_STORAGE_KEY,
        uid
          ? JSON.stringify({
            storageVersion: ASSISTANT_PENDING_REQUEST_STORAGE_VERSION,
            uid,
            requestId,
          } satisfies RememberedAssistantRequestId)
          : requestId,
      );
    } catch {
      // Server state still provides recovery when browser storage is unavailable.
    }
  }

  private readRememberedPendingRequest(): RememberedAssistantRequest | null {
    try {
      const storedRequest = globalThis.sessionStorage?.getItem(
        ASSISTANT_PENDING_REQUEST_STORAGE_KEY,
      );
      if (isValidAssistantRequestId(storedRequest)) {
        return { requestId: storedRequest };
      }
      if (!storedRequest) {
        return null;
      }
      const parsed = JSON.parse(storedRequest) as unknown;
      if (!parsed || typeof parsed !== 'object') {
        this.clearRememberedPendingRequest();
        return null;
      }
      const data = parsed as Partial<AssistantPendingRequest>;
      const currentUid = this.auth.currentUser?.uid;
      if (data.storageVersion !== ASSISTANT_PENDING_REQUEST_STORAGE_VERSION
        || typeof data.uid !== 'string'
        || !data.uid
        || data.uid.length > 128
        || !currentUid
        || data.uid !== currentUid
        || !isValidAssistantRequestId(data.requestId)) {
        this.clearRememberedPendingRequest();
        return null;
      }
      const rememberedRequestId: RememberedAssistantRequestId = {
        storageVersion: ASSISTANT_PENDING_REQUEST_STORAGE_VERSION,
        uid: data.uid,
        requestId: data.requestId,
      };
      const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : data.conversationId;
      if (conversationId !== undefined
        && (typeof conversationId !== 'string' || !conversationId || conversationId.length > 120)) {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (conversationId) rememberedRequestId.conversationId = conversationId;
      if (data.cancelRequestedAtMs !== undefined) {
        if (!Number.isSafeInteger(data.cancelRequestedAtMs) || data.cancelRequestedAtMs <= 0
          || data.cancelRequestedAtMs > Date.now() + ASSISTANT_PENDING_REQUEST_FUTURE_SKEW_MS) {
          this.clearRememberedPendingRequest();
          return null;
        }
        rememberedRequestId.cancelRequestedAtMs = data.cancelRequestedAtMs;
      }
      if (!('message' in data)) {
        return rememberedRequestId;
      }
      const message = typeof data.message === 'string'
        ? data.message.trim()
        : '';
      const timeZone = typeof data.timeZone === 'string'
        ? data.timeZone.trim()
        : '';
      const locationAccess = isAssistantLocationAccess(data.locationAccess)
        ? data.locationAccess
        : 'coordinate_free';
      if (data.trainingPlansEnabled !== undefined && typeof data.trainingPlansEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.trainingPlanChangesEnabled !== undefined && typeof data.trainingPlanChangesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.trainingDeliveryEnabled !== undefined && typeof data.trainingDeliveryEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if ((data.trainingPlanChangesEnabled === true || data.trainingDeliveryEnabled === true)
        && data.trainingPlansEnabled !== true) {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.timelineNotesEnabled !== undefined && typeof data.timelineNotesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.activityTagChangesEnabled !== undefined && typeof data.activityTagChangesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.timelineNoteChangesEnabled !== undefined && typeof data.timelineNoteChangesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.reflectionChangesEnabled !== undefined && typeof data.reflectionChangesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest(); return null;
      }
      if (data.trainingThresholdsEnabled !== undefined && typeof data.trainingThresholdsEnabled !== 'boolean') {
        this.clearRememberedPendingRequest(); return null;
      }
      if (data.measurementChangesEnabled !== undefined && typeof data.measurementChangesEnabled !== 'boolean') {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (data.timelineNoteChangesEnabled === true && data.timelineNotesEnabled !== true) {
        this.clearRememberedPendingRequest();
        return null;
      }
      if (!message
        || message.length > ASSISTANT_MAX_MESSAGE_CHARS
        || !this.isValidTimeZone(timeZone)
        || !Number.isFinite(data.submittedAtMs)
        || Number(data.submittedAtMs) <= 0) {
        this.clearRememberedPendingRequest();
        return null;
      }
      return {
        ...rememberedRequestId,
        message,
        timeZone,
        locationAccess,
        ...(data.timelineNotesEnabled ? { timelineNotesEnabled: true } : {}),
        ...(data.activityTagChangesEnabled ? { activityTagChangesEnabled: true } : {}),
        ...(data.timelineNoteChangesEnabled ? { timelineNoteChangesEnabled: true } : {}),
        ...(data.measurementChangesEnabled ? { measurementChangesEnabled: true } : {}),
        ...(data.trainingThresholdsEnabled ? { trainingThresholdsEnabled: true } : {}),
        ...(data.reflectionChangesEnabled ? { reflectionChangesEnabled: true } : {}),
        ...(data.trainingPlansEnabled ? { trainingPlansEnabled: true } : {}),
        ...(data.trainingPlanChangesEnabled ? { trainingPlanChangesEnabled: true } : {}),
        ...(data.trainingDeliveryEnabled ? { trainingDeliveryEnabled: true } : {}),
        submittedAtMs: Number(data.submittedAtMs),
      };
    } catch {
      // Treat unavailable browser storage as no locally pending request.
      this.clearRememberedPendingRequest();
    }
    return null;
  }

  private clearRememberedPendingRequest(expectedRequestId?: string): void {
    try {
      if (expectedRequestId) {
        const rememberedRequest = this.readRememberedPendingRequest();
        if (rememberedRequest?.requestId !== expectedRequestId) {
          return;
        }
      }
      globalThis.sessionStorage?.removeItem(ASSISTANT_PENDING_REQUEST_STORAGE_KEY);
    } catch {
      // Browser privacy settings can make tab-scoped storage unavailable.
    }
  }

  private isResumablePendingRequest(
    request: RememberedAssistantRequest,
  ): request is AssistantPendingRequest {
    return 'message' in request;
  }

  private isFreshPendingRequest(request: AssistantPendingRequest): boolean {
    const ageMs = Date.now() - request.submittedAtMs;
    return ageMs >= -ASSISTANT_PENDING_REQUEST_FUTURE_SKEW_MS
      && ageMs <= ASSISTANT_PENDING_RECOVERY_TIMEOUT_MS;
  }

  private canResumePendingRequest(
    request: AssistantPendingRequest,
    conversation: AssistantConversation | null,
  ): boolean {
    if (!this.isFreshPendingRequest(request)) {
      return false;
    }
    if ((request.timelineNotesEnabled === true) !== this.timelineNotesEnabled()
      || (request.activityTagChangesEnabled === true) !== this.activityTagChangesEnabled()
      || (request.timelineNoteChangesEnabled === true) !== this.timelineNoteChangesEnabled()
      || (request.measurementChangesEnabled === true) !== this.measurementChangesEnabled()
      || (request.trainingThresholdsEnabled === true) !== this.trainingThresholdsEnabled()
      || (request.reflectionChangesEnabled === true) !== this.reflectionChangesEnabled()
      || (request.trainingPlansEnabled === true) !== this.trainingPlansEnabled()
      || (request.trainingPlanChangesEnabled === true) !== this.trainingPlanChangesEnabled()
      || (request.trainingDeliveryEnabled === true) !== this.trainingDeliveryEnabled()
      || request.locationAccess !== this.locationAccess()) return false;
    if (request.conversationId) {
      return request.conversationId === conversation?.conversationId;
    }
    return conversation === null || conversation.messages.length === 0;
  }

  private restorePendingUserMessage(request: AssistantPendingRequest): void {
    this.retryRequest.set(request);
    this.pendingUserMessage.set({
      id: request.requestId,
      role: 'user',
      text: request.message,
      createdAt: new Date(request.submittedAtMs).toISOString(),
    });
  }

  private restoreExpiredPendingRequest(request: AssistantPendingRequest): void {
    this.clearRememberedPendingRequest(request.requestId);
    this.retryRequest.set(null);
    this.pendingUserMessage.set(null);
    this.promptControl.setValue(request.message);
    this.errorMessage.set(
      'Your previous question could not be resumed. It is ready for you to send again.',
    );
  }

  private isValidTimeZone(timeZone: string): boolean {
    if (!timeZone || timeZone.length > 80) {
      return false;
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
      return true;
    } catch {
      return false;
    }
  }

  private hasCompletedRequest(
    conversation: AssistantConversation | null,
    requestId: string,
  ): boolean {
    if (!conversation) {
      return false;
    }
    const userMessageIndex = conversation.messages.findIndex(
      message => message.role === 'user' && message.id === requestId,
    );
    return userMessageIndex >= 0
      && conversation.messages[userMessageIndex + 1]?.role === 'assistant';
  }

  private isCompletedTurnRecovery(
    previousConversation: AssistantConversation | null,
    refreshedConversation: AssistantConversation,
    requestId: string,
    sentText: string,
  ): boolean {
    if (previousConversation
      && refreshedConversation.conversationId !== previousConversation.conversationId) {
      return false;
    }
    const previousMessages = previousConversation?.messages ?? [];
    const previousMessageIds = new Set(previousMessages.map(message => message.id));
    const userMessageIndex = refreshedConversation.messages.findIndex(
      message => message.id === requestId,
    );
    const userMessage = refreshedConversation.messages[userMessageIndex];
    const assistantMessage = refreshedConversation.messages[userMessageIndex + 1];
    return userMessageIndex >= 0
      && userMessage?.role === 'user'
      && userMessage.id === requestId
      && userMessage.text === sentText
      && !previousMessageIds.has(userMessage.id)
      && assistantMessage?.role === 'assistant'
      && !previousMessageIds.has(assistantMessage.id);
  }
}
