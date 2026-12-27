import { Injectable, inject } from '@angular/core';
import { z } from 'zod';
import { Auth, authState } from 'app/firebase/auth';
import { Firestore, doc, getDocFromServer } from 'app/firebase/firestore';
import { DataDistance, DataGNSSDistance, DataHeartRate, DataRRRMSSD, type ActivityInterface, type User } from '@sports-alliance/sports-lib';
import { catchError, distinctUntilChanged, firstValueFrom, map, of, switchMap } from 'rxjs';
import {
  benchmarkSavedAnalysisSchema, benchmarkRequestSchema, validateBenchmarkRequest, validateBenchmarkInterpretation,
  type BenchmarkAnalysisRequest, type BenchmarkSavedAnalysis,
} from '@shared/benchmark-analysis';
import type { AppEventInterface } from '@shared/app-event.interface';
import { analyzeBenchmarkGroup, type BenchmarkRecording } from '@shared/benchmark-group-evidence';
import { AppEventService } from './app.event.service';
import { AppBenchmarkService } from './app.benchmark.service';
import { AppFunctionsService } from './app.functions.service';

@Injectable({ providedIn: 'root' })
export class BenchmarkAnalysisService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private readonly events = inject(AppEventService);
  private readonly benchmark = inject(AppBenchmarkService);
  private readonly functions = inject(AppFunctionsService);

  isOwner(uid: string): boolean { return !!uid && this.auth.currentUser?.uid === uid; }

  ownerChanges(uid: string) { return authState(this.auth).pipe(map(user => user?.uid === uid)); }

  observeSavedAnalysis(uid: string, eventId: string) {
    return this.ownerChanges(uid).pipe(
      distinctUntilChanged(),
      switchMap(owner => owner ? this.events.observeSavedBenchmarkAnalysis(uid, eventId).pipe(
        map(saved => this.isOwner(uid) && saved),
        catchError(() => of(false)),
      ) : of(false)),
      distinctUntilChanged(),
    );
  }

  private requireOwner(uid: string): void {
    if (!this.isOwner(uid)) throw new Error('Sign in to your comparison account.');
  }

  async load(user: User, eventId: string): Promise<{ result: BenchmarkSavedAnalysis | null; stale: boolean; pending: boolean }> {
    this.requireOwner(user.uid);
    const path = ['users', user.uid, 'events', eventId] as const;

    const [event, state] = await Promise.all([
      getDocFromServer(doc(this.firestore, ...path)),
      getDocFromServer(doc(this.firestore, ...path, 'metaData', 'benchmarkAnalysis')),
    ]);

    this.requireOwner(user.uid);

    if (!event.exists()) throw new Error('The comparison is unavailable.');
    const source = event.data();
    const raw: unknown = state.data()?.['result'];
    let result: BenchmarkSavedAnalysis | null = null;

    if (raw) {
      result = benchmarkSavedAnalysisSchema.parse(raw);
      validateBenchmarkRequest({ ...this.requestFromSaved(eventId, result) });
      validateBenchmarkInterpretation(result.interpretation, result.evidence);
    }

    const stale = !!result && (source['benchmarkSourceWritePending'] === true || (source['benchmarkSourceRevision'] ?? 0) !== result.sourceRevision);

    return { result, stale, pending: source['benchmarkSourceWritePending'] === true };
  }

  private requestFromSaved(eventId: string, saved: BenchmarkSavedAnalysis): BenchmarkAnalysisRequest {
    return { eventId, requestId: saved.requestId, activityIds: saved.activityIds, sourceRevision: saved.sourceRevision,
      reference: saved.reference, autoAlignTime: saved.autoAlignTime, language: saved.language, evidence: saved.evidence };
  }

  async recordings(user: User, eventId: string, activityIds: string[], expectedRevision?: number): Promise<{
    activities: ActivityInterface[]; recordings: BenchmarkRecording[]; sourceRevision: number;
  }> {
    this.requireOwner(user.uid);
    const result: AppEventInterface | null = await firstValueFrom(this.events.getEventActivitiesAndAllStreams(user, eventId));
    this.requireOwner(user.uid);

    if (!result || result.benchmarkSourceWritePending || (expectedRevision !== undefined && (result.benchmarkSourceRevision ?? 0) !== expectedRevision)) {
      throw new Error('The recordings changed. Reload the comparison.');
    }

    const all = result.getActivities();
    const activities = activityIds.map(id => all.find(activity => activity.getID() === id));

    if (activities.some(activity => !activity)) throw new Error('Some selected recordings are unavailable.');
    const selected = activities.filter((activity): activity is ActivityInterface => !!activity);
    const recordings = selected.map(activity => this.toRecording(activity));

    return { activities: selected, recordings, sourceRevision: result.benchmarkSourceRevision ?? 0 };
  }

  async prepare(user: User, options: Omit<BenchmarkAnalysisRequest, 'sourceRevision' | 'evidence'>): Promise<{ request: BenchmarkAnalysisRequest; recordings: BenchmarkRecording[] }> {
    const { recordings, sourceRevision } = await this.recordings(user, options.eventId, options.activityIds);
    const evidence = analyzeBenchmarkGroup(recordings, options.reference, options.autoAlignTime);

    return { request: validateBenchmarkRequest(benchmarkRequestSchema.parse({ ...options, sourceRevision, evidence })), recordings };
  }

  async generate(user: User, request: BenchmarkAnalysisRequest): Promise<BenchmarkSavedAnalysis> {
    this.requireOwner(user.uid);

    const response = await this.functions.call<BenchmarkAnalysisRequest, BenchmarkSavedAnalysis>('generateBenchmarkAnalysis', request,
      { canExecute: () => this.isOwner(user.uid) });

    this.requireOwner(user.uid);
    const result = benchmarkSavedAnalysisSchema.parse(response.data);
    validateBenchmarkInterpretation(result.interpretation, result.evidence);

    return result;
  }

  private toRecording(activity: ActivityInterface): BenchmarkRecording {
    const streams = Object.fromEntries(activity.getAllStreams().map(stream => [stream.type, activity.getStreamData(stream.type)]));

    if (streams['HeartRate'] && !streams[DataHeartRate.type]) streams[DataHeartRate.type] = streams['HeartRate'];

    const totals = Object.fromEntries([DataDistance.type, DataGNSSDistance.type, DataRRRMSSD.type].map(type => {
      const stat = activity.getStat(type);
      const value = stat && stat.getValue();

      return [type, z.number().finite().safeParse(value).data ?? null];
    }));

    const quality = this.benchmark.detectQualityIssues(activity).filter(issue => issue.timestamp && issue.duration).map(issue => ({
      type: issue.streamType === 'HeartRate' ? DataHeartRate.type : issue.streamType,
      kind: issue.type, startMs: issue.timestamp!.getTime(), duration: issue.duration!,
    }));

    return { startMs: activity.startDate.getTime(), endMs: activity.endDate.getTime(),
      indexAt: timeMs => activity.getDateIndex(new Date(timeMs)), streams, totals, quality };
  }
}
