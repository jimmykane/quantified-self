import { Injectable, inject } from '@angular/core';
import { z } from 'zod';
import { Auth, authState } from 'app/firebase/auth';
import { Firestore, doc, getDocFromServer } from 'app/firebase/firestore';
import { type ActivityInterface, type User } from '@sports-alliance/sports-lib';
import { catchError, distinctUntilChanged, firstValueFrom, map, of, switchMap } from 'rxjs';
import {
  benchmarkSavedAnalysisSchema, benchmarkRequestSchema, validateBenchmarkRequest, validateBenchmarkInterpretation,
  type BenchmarkAnalysisRequest, type BenchmarkSavedAnalysis,
} from '@shared/benchmark-analysis';
import { benchmarkEvidenceReadinessSchema, benchmarkSourceManifest, prepareBenchmarkEvidence, safeBenchmarkDeviceLabel, type BenchmarkEvidenceInput, type BenchmarkEvidenceReadiness } from '@shared/benchmark-evidence-snapshot';
import { BenchmarkSourceChangedError, type AppEventInterface } from '@shared/app-event.interface';
import { analyzeBenchmarkGroup, toBenchmarkRecording, type BenchmarkRecording } from '@shared/benchmark-group-evidence';
import { AppEventService } from './app.event.service';
import { sha256Hex } from '../helpers/file-content-hash.helper';
import { AppFunctionsService } from './app.functions.service';

@Injectable({ providedIn: 'root' })
export class BenchmarkAnalysisService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private readonly events = inject(AppEventService);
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

  async load(user: User, eventId: string): Promise<Omit<BenchmarkEvidenceReadiness, 'status'> & { status: BenchmarkEvidenceReadiness['status'] | 'unavailable' }> {
    this.requireOwner(user.uid);

    try {
      const response = await this.functions.call<{ readinessFor: string }, BenchmarkEvidenceReadiness>('prepareBenchmarkEvidence', { readinessFor: eventId },
        { canExecute: () => this.isOwner(user.uid) });

      this.requireOwner(user.uid);

      return benchmarkEvidenceReadinessSchema.parse(response.data);
    } catch { this.requireOwner(user.uid); }

    // Keep the paid report available during a staggered Functions/Hosting rollout, without asserting MCP freshness.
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

    const sourceRevision = z.number().int().nonnegative().parse(source['benchmarkSourceRevision'] ?? 0);

    return { result, sourceRevision, pending: source['benchmarkSourceWritePending'] === true, status: 'unavailable', savedReportCurrent: false };
  }

  async isSavedReportCurrent(user: User, eventId: string, report: BenchmarkSavedAnalysis): Promise<boolean> {
    const state = await this.load(user, eventId);
    const saved = state.result;

    return state.savedReportCurrent === true && !!report.sourceDigest && !!saved
      && saved.requestId === report.requestId && saved.signature === report.signature
      && saved.eventCreatedAt === report.eventCreatedAt && saved.sourceRevision === report.sourceRevision
      && saved.sourceDigest === report.sourceDigest;
  }

  private requestFromSaved(eventId: string, saved: BenchmarkSavedAnalysis): BenchmarkAnalysisRequest {
    return { eventId, requestId: saved.requestId, activityIds: saved.activityIds, sourceRevision: saved.sourceRevision, sourceDigest: saved.sourceDigest,
      reference: saved.reference, autoAlignTime: saved.autoAlignTime, language: saved.language, evidence: saved.evidence };
  }

  async recordings(user: User, eventId: string, activityIds: string[], expectedRevision?: number, expectedDigest?: string): Promise<{
    activities: ActivityInterface[]; recordings: BenchmarkRecording[]; sourceRevision: number; sourceDigest: string | null;
  }> {
    this.requireOwner(user.uid);
    const result: AppEventInterface | null = await firstValueFrom(this.events.getEventActivitiesAndAllStreams(user, eventId));
    this.requireOwner(user.uid);

    if (!result || result.benchmarkSourceWritePending || (expectedRevision !== undefined && (result.benchmarkSourceRevision ?? 0) !== expectedRevision)) {
      throw new BenchmarkSourceChangedError();
    }

    const sourceDigest = await sha256Hex([benchmarkSourceManifest(result)]);
    this.requireOwner(user.uid);

    if (expectedDigest !== undefined && sourceDigest !== expectedDigest) throw new BenchmarkSourceChangedError();

    const all = result.getActivities();
    const activities = activityIds.map(id => all.find(activity => activity.getID() === id));

    if (activities.some(activity => !activity)) throw new Error('Some selected recordings are unavailable.');
    const selected = activities.filter((activity): activity is ActivityInterface => !!activity);
    const recordings = selected.map(toBenchmarkRecording);

    return { activities: selected, recordings, sourceRevision: result.benchmarkSourceRevision ?? 0, sourceDigest };
  }

  async prepare(user: User, options: Omit<BenchmarkAnalysisRequest, 'sourceRevision' | 'sourceDigest' | 'evidence'>): Promise<{ request: BenchmarkAnalysisRequest; recordings: BenchmarkRecording[] }> {
    const { recordings, sourceRevision, sourceDigest } = await this.recordings(user, options.eventId, options.activityIds);

    if (!sourceDigest) throw new Error('Secure source verification is unavailable.');
    const evidence = analyzeBenchmarkGroup(recordings, options.reference, options.autoAlignTime);

    return { request: validateBenchmarkRequest(benchmarkRequestSchema.parse({ ...options, sourceRevision, sourceDigest, evidence })), recordings };
  }

  async saveEvidence(user: User, options: Omit<BenchmarkEvidenceInput, 'sourceRevision' | 'evidence' | 'windows' | 'deviceLabels'>,
    shareDeviceLabels: boolean): Promise<Pick<BenchmarkEvidenceReadiness, 'status' | 'sourceRevision' | 'savedReportCurrent'>> {
    this.requireOwner(user.uid);
    const event = await getDocFromServer(doc(this.firestore, 'users', user.uid, 'events', options.eventId));
    const source = event.data();

    if (!source || source['benchmarkSourceWritePending'] === true) throw new Error('The comparison changed. Reload the recordings.');
    const sourceDigest = await sha256Hex([benchmarkSourceManifest(source)]);

    if (!sourceDigest) throw new Error('Secure source verification is unavailable.');
    const { activities, recordings, sourceRevision } = await this.recordings(user, options.eventId, options.activityIds, source['benchmarkSourceRevision'] ?? 0, sourceDigest);
    const deviceLabels = shareDeviceLabels ? activities.map(activity => safeBenchmarkDeviceLabel(activity.creator?.name)) : undefined;
    const input = prepareBenchmarkEvidence({ ...options, sourceRevision, deviceLabels }, recordings);

    const response = await this.functions.call<{ input: BenchmarkEvidenceInput; sourceDigest: string }, Pick<BenchmarkEvidenceReadiness, 'status' | 'sourceRevision' | 'savedReportCurrent'>>('prepareBenchmarkEvidence', { input, sourceDigest },
      { canExecute: () => this.isOwner(user.uid) });

    this.requireOwner(user.uid);

    return benchmarkEvidenceReadinessSchema.pick({ status: true, sourceRevision: true, savedReportCurrent: true }).strip().parse(response.data);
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

}
