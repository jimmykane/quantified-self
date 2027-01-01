import type { PlanAttribution } from '@shared/training-plan-templates';
import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  collection,
  collectionData,
  doc,
  docData,
  documentId,
  getDoc,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  where,
} from 'app/firebase/firestore';
import { catchError, combineLatest, from, map, Observable, of, pairwise, retry, Subject, shareReplay, startWith, switchMap, throwError, timeout } from 'rxjs';
import {
  SCHEDULED_WORKOUTS_COLLECTION_ID,
  DELETED_WORKOUT_RECOVERY_MS,
  TRAINING_PLAN_SCHEMA_VERSION,
  TRAINING_PLAN_STATE_COLLECTION_ID,
  TRAINING_PLAN_STATE_DOCUMENT_ID,
  TRAINING_PLANS_COLLECTION_ID,
  parseScheduledWorkoutV1,
  parseTrainingPlanStateV1,
  parseTrainingPlanV1,
  type DeleteTrainingPlanRequestV1,
  type DeleteTrainingPlanResponseV1,
  type MutateTrainingScheduleRequestV1,
  type MutateTrainingScheduleResponseV1,
  type PreviewTrainingScheduleRestoreRequestV1,
  type RestoreTrainingScheduleRevisionRequestV1,
  type RestoreTrainingScheduleRevisionResponseV1,
  type ScheduledWorkoutV1,
  type TrainingPlanStateV1,
  type TrainingPlanV1,
  type TrainingScheduleHistoryRequestV1,
  type TrainingScheduleHistoryResponseV1,
  type TrainingScheduleRestorePreviewV1,
} from '@shared/training-plans';
import type { CreatedWorkoutDeliveryRequestV1, TrainingScheduleSaveRequestV1, TrainingScheduleSaveResponseV1 } from '@shared/training-workout-delivery-save';
import { AppFunctionsService } from './app.functions.service';
import {
  STRENGTH_DETAILS_COLLECTION_ID,
  STRENGTH_DETAILS_DOCUMENT_ID,
  parseStrengthWorkoutDetailsV1,
  type StrengthWorkoutDetailsV1,
} from '@shared/strength-workout';
import { BrowserCompatibilityService } from './browser.compatibility.service';
import { TrainingRestDaysService } from './training-rest-days.service';
import type { TrainingRestDayV1 } from '@shared/training-rest-days';
import {
  TRAINING_WORKOUT_COMPLETIONS_COLLECTION_ID,
  parseTrainingWorkoutCompletionV1,
  type TrainingWorkoutCompletionV1,
} from '@shared/training-workout-completion';

export interface CurrentTrainingScheduleV1 {
  state: TrainingPlanStateV1;
  plans: TrainingPlanV1[];
  workouts: ScheduledWorkoutV1[];
  /** Local read state only; never part of the persisted v1 schedule or MCP contract. */
  restoreUnavailable?: true;
  /** Calendar-only bounded-read coverage; never persisted or exposed through MCP. */
  workoutsComplete?: boolean;
  /** Complete bounded Calendar intent, including retained false revisions. Never part of plan history. */
  restDays?: TrainingRestDayV1[];
}

export interface DeletedTrainingWorkoutsPageV1 {
  workouts: ScheduledWorkoutV1[];
  nextCursor: { deletedAtMs: number; id: string } | null;
}

const DELETED_WORKOUT_PAGE_SIZE = 25;
export const TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS = 30_000;

function emptyTrainingSchedule(): CurrentTrainingScheduleV1 {
  return {
    state: {
      schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
      activePlanId: null,
      revision: 0,
      currentWorkoutCount: 0,
      updatedAtMs: 0,
    },
    plans: [],
    workouts: [],
  };
}

export function selectCalendarVisibleScheduledWorkouts(
  schedule: CurrentTrainingScheduleV1,
  startLocalDate?: string,
  endLocalDate?: string,
): ScheduledWorkoutV1[] {
  return schedule.workouts
    .filter(workout => (
      workout.lifecycle !== 'deleted'
      && (workout.planId === null || workout.planId === schedule.state.activePlanId)
      && (!startLocalDate || workout.localDate >= startLocalDate)
      && (!endLocalDate || workout.localDate <= endLocalDate)
    ))
    .sort((left, right) => left.localDate.localeCompare(right.localDate) || left.id.localeCompare(right.id));
}

@Injectable({ providedIn: 'root' })
export class TrainingPlansService {
  private readonly stateRevisionChanges = new Subject<{ uid: string; revision: number | null }>();
  readonly stateRevisionChanges$ = this.stateRevisionChanges.asObservable();
  private readonly verifiedStateRevisions = new Map<string, number | null>();
  /** Last independently verified revision only; this never starts a read or supplies mutation authority. */
  lastVerifiedStateRevision(uid: string): number | null | undefined { return this.verifiedStateRevisions.get(uid); }
  private readonly firestore = inject(Firestore);
  private readonly restDays = inject(TrainingRestDaysService);
  readonly calendarRestDayChanges$ = this.restDays.changes$;
  watchCalendarRestDay(uid: string, localDate: string): Observable<TrainingRestDayV1 | null> { return this.restDays.watchDay(uid, localDate); }
  lastCalendarRestDayRevision(uid: string, localDate: string): number | undefined { return this.restDays.lastRevision(uid, localDate); }
  setCalendarRestDay(uid: string, localDate: string, isRestDay: boolean, expectedRevision: number, current: () => boolean): Promise<TrainingRestDayV1 | null> {
    return this.restDays.setDay(uid, localDate, isRestDay, expectedRevision, current);
  }
  private readonly functions = inject(AppFunctionsService);
  private readonly browserCompatibility = inject(BrowserCompatibilityService);
  private readonly scheduleStreams = new Map<string, Observable<CurrentTrainingScheduleV1>>();
  private readonly completionStreams = new Map<string, Observable<TrainingWorkoutCompletionV1[]>>();
  private readonly activePlanStreams = new Map<string, Observable<TrainingPlanV1 | null>>();

  /** Small shared Today context: no workout collection, history or provider reads. */
  watchActivePlan(userId: string): Observable<TrainingPlanV1 | null> {
    if (!userId) return of(null);
    const existing = this.activePlanStreams.get(userId);

    if (existing) return existing;

    const availability = doc(this.firestore, 'users', userId, TRAINING_PLAN_STATE_COLLECTION_ID,
      TRAINING_PLAN_STATE_DOCUMENT_ID, 'availability', 'restore');

    const stream = docData(availability, { waitForServer: true }).pipe(
      timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
      switchMap(lock => lock !== undefined ? of(null) : this.watchVerifiedCurrentState(userId, { withholdReadFailures: true }).pipe(
        map(value => {
          if (value === undefined || value === null) return null;

          try { return parseTrainingPlanStateV1(value).activePlanId; }
          catch { return null; } // Invalid state cannot establish rest intent, but a later revision can recover.
        }),
        startWith(null),
        pairwise(),
        switchMap(([previousId, id]) => {
          if (!id) return of(null);

          const plan$ = docData(doc(this.firestore, 'users', userId, TRAINING_PLANS_COLLECTION_ID, id), { waitForServer: true }).pipe(
            timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
            map(data => {
              if (data === undefined) return null;
              const plan = parseTrainingPlanV1(data);

              if (plan.id !== id) throw new Error('The active plan identity is inconsistent.');

              // Plan and state snapshots can arrive in either order during pause/activation.
              return plan.lifecycle === 'active' ? plan : null;
            }),
            // A failed plan read withholds context, but must not end the state listener.
            catchError(() => of(null)),
          );

          // Clear a replaced plan, not unchanged rest intent on routine schedule revisions.
          return previousId === id ? plan$ : plan$.pipe(startWith(null));
        }),
      )),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.activePlanStreams.set(userId, stream);

    return stream;
  }

  watchCalendarSchedule(userId: string, startLocalDate: string, endLocalDate: string): Observable<CurrentTrainingScheduleV1> {
    if (!userId || !/^\d{4}-\d{2}-\d{2}$/.test(startLocalDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endLocalDate)
      || startLocalDate > endLocalDate) throw new Error('A valid owner and calendar range are required.');

    const availabilityRef = doc(this.firestore, 'users', userId, TRAINING_PLAN_STATE_COLLECTION_ID,
      TRAINING_PLAN_STATE_DOCUMENT_ID, 'availability', 'restore');

    const workoutsRef = collection(this.firestore, 'users', userId, SCHEDULED_WORKOUTS_COLLECTION_ID);

    const schedule$ = docData(availabilityRef, { waitForServer: true }).pipe(
      timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
      switchMap(availability => {
        if (availability !== undefined) return of({ ...emptyTrainingSchedule(), restoreUnavailable: true as const });

        return this.watchVerifiedCurrentState(userId).pipe(
          switchMap(stateValue => {
            const state = stateValue === undefined ? emptyTrainingSchedule().state : parseTrainingPlanStateV1(stateValue);

            const activePlan$ = state.activePlanId === null ? of([] as TrainingPlanV1[])
              : docData(doc(this.firestore, 'users', userId, TRAINING_PLANS_COLLECTION_ID, state.activePlanId), { waitForServer: true }).pipe(
                timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
                map(value => {
                  if (!value) throw new Error('The active plan is unavailable.');
                  const plan = parseTrainingPlanV1(value);

                  if (plan.id !== state.activePlanId) throw new Error('The active plan identity is inconsistent.');

                  return [plan];
                }),
              );

            const workouts$ = collectionData(query(workoutsRef,
              where('localDate', '>=', startLocalDate), where('localDate', '<=', endLocalDate),
              orderBy('localDate', 'asc'), orderBy(documentId(), 'asc'), limit(401)), { idField: 'id', waitForServer: true }).pipe(
                timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
              );

            return combineLatest([activePlan$, workouts$]).pipe(
              map(([plans, values]) => ({ state, plans, workouts: values.slice(0, 400).map(parseScheduledWorkoutV1),
                workoutsComplete: values.length <= 400 })),
            );
          }),
          retry({ count: 2, delay: 1000 }),
          catchError(error => from(getDoc(availabilityRef)).pipe(
            timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
            switchMap(snapshot => snapshot.exists() ? of({ ...emptyTrainingSchedule(), restoreUnavailable: true as const }) : throwError(() => error)),
          )),
        );
      }),
    );

    return combineLatest([schedule$, this.restDays.watchRange(userId, startLocalDate, endLocalDate)]).pipe(
      map(([schedule, restDays]) => ({ ...schedule, restDays })),
    );
  }

  /** Exact current workout identities, independent of their date at link time. */
  watchWorkoutCompletionsForWorkouts(userId: string, workoutIds: readonly string[]): Observable<TrainingWorkoutCompletionV1[]> {
    const ids = [...new Set(workoutIds)].sort();

    if (!userId || ids.length > 400 || ids.some(id => !id || id.includes('/'))) throw new Error('Invalid completion selection.');

    if (ids.length === 0) return of([]);
    const ref = collection(this.firestore, 'users', userId, TRAINING_WORKOUT_COMPLETIONS_COLLECTION_ID);
    const streams$: Observable<TrainingWorkoutCompletionV1[]>[] = [];

    for (let offset = 0; offset < ids.length; offset += 30) {
      streams$.push(collectionData(query(ref, where(documentId(), 'in', ids.slice(offset, offset + 30)), limit(30)),
        { idField: 'workoutId', waitForServer: true }).pipe(map(values => values.map(parseTrainingWorkoutCompletionV1))));
    }

    return combineLatest(streams$).pipe(timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }), map(batches => batches.flat()));
  }

  /** Plan metadata for selectors; does not read scheduled workouts or delivery state. */
  watchPlans(userId: string | null | undefined): Observable<TrainingPlanV1[]> {
    const uid = `${userId || ''}`.trim();

    if (!uid) return of([]);

    return collectionData(collection(this.firestore, 'users', uid, TRAINING_PLANS_COLLECTION_ID), { idField: 'id' }).pipe(
      timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
      map(values => (values as unknown[]).map(parseTrainingPlanV1)
        .sort((left, right) => left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id))),
    );
  }

  watchSchedule(userId: string | null | undefined): Observable<CurrentTrainingScheduleV1> {
    const uid = `${userId || ''}`.trim();

    if (!uid) return of(emptyTrainingSchedule());
    const existing = this.scheduleStreams.get(uid);

    if (existing) return existing;

    const userPath = ['users', uid] as const;
    const workoutsRef = collection(this.firestore, ...userPath, SCHEDULED_WORKOUTS_COLLECTION_ID);

    const availabilityRef = doc(this.firestore, ...userPath, TRAINING_PLAN_STATE_COLLECTION_ID,
      TRAINING_PLAN_STATE_DOCUMENT_ID, 'availability', 'restore');

    const schedule$ = docData(availabilityRef).pipe(
      timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
      switchMap(availability => {
        if (availability !== undefined) return of({ ...emptyTrainingSchedule(), restoreUnavailable: true as const });

        return combineLatest([
          this.watchVerifiedCurrentState(uid),
          this.watchPlans(uid),
          collectionData(query(workoutsRef, where('lifecycle', 'in', ['planned', 'skipped'])), { idField: 'id' }).pipe(
            timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
          ),
        ]).pipe(
          map(([stateValue, plans, workoutValues]) => {
            const workouts = (workoutValues as unknown[]).map(parseScheduledWorkoutV1)
              .sort((left, right) => left.localDate.localeCompare(right.localDate) || left.id.localeCompare(right.id));

            const state = stateValue === undefined ? emptyTrainingSchedule().state : parseTrainingPlanStateV1(stateValue);

            // These are independent listeners. Adjacent emissions can be
            // temporarily inconsistent even for a single atomic transaction.
            return { state, plans, workouts };
          }),
          // A workout listener may see the rule fence just before the
          // availability listener receives the lock. Let that signal cancel
          // and reattach the inner listeners instead of stranding the page.
          retry({ count: 2, delay: 1000 }),
          catchError(error => from(getDoc(availabilityRef)).pipe(
            timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
            switchMap(snapshot => snapshot.exists()
              ? of({ ...emptyTrainingSchedule(), restoreUnavailable: true as const })
              : throwError(() => error)),
          )),
        );
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.scheduleStreams.set(uid, schedule$);

    return schedule$;
  }

  /** Share state freshness and readiness bounds across full and bounded Calendar schedules. */
  private watchVerifiedCurrentState(uid: string, options: { withholdReadFailures?: boolean } = {}): Observable<unknown> {
    const stateRef = doc(this.firestore, 'users', uid, TRAINING_PLAN_STATE_COLLECTION_ID, TRAINING_PLAN_STATE_DOCUMENT_ID);

    // A server-acknowledged watch can still repeat stale state. Its emissions
    // invalidate the independently verified exact state, including absence.
    return docData(stateRef, { waitForServer: true }).pipe(
      timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
      switchMap(() => from(this.readCurrentState(uid)).pipe(
        timeout({ first: TRAINING_SCHEDULE_STATE_READ_TIMEOUT_MS }),
        // Nullable rest context can await the next SDK invalidation. Full schedules still fail/retry;
        // an unavailable verification must never be published there as a confirmed empty schedule.
        catchError(error => options.withholdReadFailures ? of(null) : throwError(() => error)),
      )),
    );
  }

  private async readCurrentState(uid: string): Promise<unknown> {
    const { getFirestore, doc, getDoc } = await import('firebase/firestore/lite');
    const firestore = getFirestore(this.firestore.app);
    const value = (await getDoc(doc(firestore, 'users', uid, TRAINING_PLAN_STATE_COLLECTION_ID, TRAINING_PLAN_STATE_DOCUMENT_ID))).data();
    let revision: number | null = null;

    try { revision = value === undefined ? 0 : parseTrainingPlanStateV1(value).revision; } catch { /* Invalid state stays unknown. */ }

    this.verifiedStateRevisions.delete(uid);
    this.verifiedStateRevisions.set(uid, revision);

    if (this.verifiedStateRevisions.size > 8) this.verifiedStateRevisions.delete(this.verifiedStateRevisions.keys().next().value!);
    this.stateRevisionChanges.next({ uid, revision });

    return value;
  }

  async getDeletedWorkoutsPage(
    userId: string,
    planId: string | null,
    cursor: DeletedTrainingWorkoutsPageV1['nextCursor'] = null,
  ): Promise<DeletedTrainingWorkoutsPageV1> {
    const uid = `${userId || ''}`.trim();

    if (!uid) throw new Error('Sign in to view deleted workouts.');
    const workoutsRef = collection(this.firestore, 'users', uid, SCHEDULED_WORKOUTS_COLLECTION_ID);

    const constraints = [
      where('planId', '==', planId),
      where('lifecycle', '==', 'deleted'),
      where('deletedAtMs', '>', Date.now() - DELETED_WORKOUT_RECOVERY_MS),
      orderBy('deletedAtMs', 'desc'),
      orderBy(documentId(), 'desc'),
      ...(cursor ? [startAfter(cursor.deletedAtMs, cursor.id)] : []),
      limit(DELETED_WORKOUT_PAGE_SIZE + 1),
    ];

    const snapshot = await getDocsFromServer(query(workoutsRef, ...constraints));
    const visible = snapshot.docs.slice(0, DELETED_WORKOUT_PAGE_SIZE);
    const workouts = visible.map(item => parseScheduledWorkoutV1(item.data()));

    if (workouts.some((workout, index) => workout.id !== visible[index].id
      || workout.planId !== planId || workout.lifecycle !== 'deleted')) {
      throw new Error('Deleted workout history is inconsistent. Reload and try again.');
    }

    return {
      workouts,
      nextCursor: snapshot.docs.length > DELETED_WORKOUT_PAGE_SIZE
        ? { deletedAtMs: workouts.at(-1)!.deletedAtMs!, id: workouts.at(-1)!.id } : null,
    };
  }

  watchCalendarWorkouts(userId: string | null | undefined): Observable<ScheduledWorkoutV1[]> {
    return this.watchSchedule(userId).pipe(map(schedule => selectCalendarVisibleScheduledWorkouts(schedule)));
  }

  watchWorkoutCompletions(userId: string | null | undefined): Observable<TrainingWorkoutCompletionV1[]> {
    const uid = `${userId || ''}`.trim();

    if (!uid) return of([]);
    const existing = this.completionStreams.get(uid);

    if (existing) return existing;
    const completionsRef = collection(this.firestore, 'users', uid, TRAINING_WORKOUT_COMPLETIONS_COLLECTION_ID);

    const completions$ = collectionData(completionsRef, { idField: 'workoutId' }).pipe(
      map(values => (values as unknown[]).map(parseTrainingWorkoutCompletionV1)
        .sort((left, right) => left.scheduledLocalDate.localeCompare(right.scheduledLocalDate)
          || left.workoutId.localeCompare(right.workoutId))),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.completionStreams.set(uid, completions$);

    return completions$;
  }

  getStrengthDetails(userId: string, workoutId: string): Promise<StrengthWorkoutDetailsV1>;
  getStrengthDetails(userId: string, workoutId: string, optional: true): Promise<StrengthWorkoutDetailsV1 | null>;
  async getStrengthDetails(userId: string, workoutId: string, optional = false): Promise<StrengthWorkoutDetailsV1 | null> {
    const snapshot = await getDoc(doc(this.firestore, 'users', userId, SCHEDULED_WORKOUTS_COLLECTION_ID,
      workoutId, STRENGTH_DETAILS_COLLECTION_ID, STRENGTH_DETAILS_DOCUMENT_ID));

    if (!snapshot.exists()) {
      if (optional) return null;
      throw new Error('The strength prescription is missing. Reload before editing this workout.');
    }

    const details = parseStrengthWorkoutDetailsV1(snapshot.data());

    if (details.workoutId !== workoutId) throw new Error('The strength prescription does not match this workout.');

    return details;
  }

  createMutationId(prefix: string): string {
    const normalizedPrefix = `${prefix || 'training'}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32) || 'training';
    const uuid = this.browserCompatibility.createRandomUUID();

    if (uuid) return `${normalizedPrefix}:${uuid}`;

    return `${normalizedPrefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }

  createEntityId(prefix: string): string {
    const normalizedPrefix = `${prefix || 'item'}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24) || 'item';

    const unique = this.browserCompatibility.createRandomUUID()
      ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

    return `${normalizedPrefix}-${unique}`.slice(0, 128);
  }

  async getPlanAttribution(planId: string, createdAtMs: number, canExecute: () => boolean) {
    const request = { action: 'attribution' as const, planId, createdAtMs };

    return (await this.functions.call<typeof request, { attribution: PlanAttribution | null }>(
      'trainingPlanTemplates', request, { canExecute },
    )).data.attribution;
  }

  async saveTemplate(planId: string, revision: number, canExecute: () => boolean): Promise<void> {
    await this.functions.call('trainingPlanTemplates', { action: 'save', planId, revision }, { canExecute });
  }

  async mutate(request: MutateTrainingScheduleRequestV1, canExecute?: () => boolean): Promise<MutateTrainingScheduleResponseV1> {
    return (await this.functions.call<MutateTrainingScheduleRequestV1, MutateTrainingScheduleResponseV1>(
      'mutateTrainingSchedule', request, ...(canExecute ? [{ canExecute }] : []),
    )).data;
  }

  /** Explicit Add & send: the server commits the workout and delivery approval together. */
  async mutateWithDelivery(request: MutateTrainingScheduleRequestV1, deliveryAfterCreate: CreatedWorkoutDeliveryRequestV1,
    canExecute: () => boolean): Promise<TrainingScheduleSaveResponseV1> {
    return (await this.functions.call<TrainingScheduleSaveRequestV1, TrainingScheduleSaveResponseV1>(
      'mutateTrainingSchedule', { ...request, deliveryAfterCreate }, { canExecute },
    )).data;
  }

  async getHistory(request: TrainingScheduleHistoryRequestV1): Promise<TrainingScheduleHistoryResponseV1> {
    return (await this.functions.call<TrainingScheduleHistoryRequestV1, TrainingScheduleHistoryResponseV1>(
      'getTrainingScheduleHistory', request,
    )).data;
  }

  async previewRestore(request: PreviewTrainingScheduleRestoreRequestV1): Promise<TrainingScheduleRestorePreviewV1> {
    return (await this.functions.call<PreviewTrainingScheduleRestoreRequestV1, TrainingScheduleRestorePreviewV1>(
      'previewTrainingScheduleRestore', request,
    )).data;
  }

  async restore(request: RestoreTrainingScheduleRevisionRequestV1): Promise<RestoreTrainingScheduleRevisionResponseV1> {
    return (await this.functions.call<RestoreTrainingScheduleRevisionRequestV1, RestoreTrainingScheduleRevisionResponseV1>(
      'restoreTrainingScheduleRevision', request,
    )).data;
  }

  async deletePlan(request: DeleteTrainingPlanRequestV1): Promise<DeleteTrainingPlanResponseV1> {
    return (await this.functions.call<DeleteTrainingPlanRequestV1, DeleteTrainingPlanResponseV1>(
      'deleteTrainingPlan', request,
    )).data;
  }
}
