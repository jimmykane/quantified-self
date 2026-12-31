import { Component, inject, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { ActivityTypes, AppThemes, EventImporterJSON, FileType, Privacy, Stream, XAxisTypes, type User } from '@sports-alliance/sports-lib';
import { BehaviorSubject, of } from 'rxjs';
import { MaterialModule } from '../../modules/material.module';
import { provideRouter, RouterLink, RouterOutlet, RouteReuseStrategy } from '@angular/router';
import { ComparisonRouteReuseStrategy } from '../../resolvers/comparison-route-reuse.strategy';
import { BENCHMARK_ANALYSIS_PATH, BENCHMARK_REPORT_PATH } from '../../helpers/benchmark-report-route.helper';
import { handleAndroidBackOverlay } from '../../helpers/android-webview.helper';
import { BenchmarkWorkspaceComponent } from './benchmark-workspace.component';
import { AppEventSummaryTabsLocalStorageService } from '../../services/storage/app.event-summary-tabs.local.storage.service';
import { AppEventReprocessService } from '../../services/app.event-reprocess.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppEventSharingService } from '../../services/app.event-sharing.service';
import { CalendarDayDetailsNavigationService } from '../../services/calendar-day-details-navigation.service';
import { AppFileService } from '../../services/app.file.service';
import { AppOriginalFileDownloadService } from '../../services/app.original-file-download.service';
import { EventModule } from '../../modules/event.module';
import { EventTagService } from '../../services/event-tag.service';
import { BenchmarkModule } from '../../modules/benchmark.module';
import { BenchmarkAnalysisService } from '../../services/benchmark-analysis.service';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppDeviceColorPreferenceService } from '../../services/color/app-device-color-preference.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppEventService } from '../../services/app.event.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppActivityCursorService } from '../../services/activity-cursor/app-activity-cursor.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { LoggerService } from '../../services/logger.service';
import { Clipboard } from '@angular/cdk/clipboard';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { analyzeBenchmarkGroup } from '@shared/benchmark-group-evidence';
import { benchmarkSourceManifest } from '@shared/benchmark-evidence-snapshot';
import { sha256Hex } from '../../helpers/file-content-hash.helper';
import { BENCHMARK_TERMINAL_RECEIPT_REASON, benchmarkInterpretationSchema, benchmarkSavedAnalysisSchema, type BenchmarkAnalysisRequest } from '@shared/benchmark-analysis';
import { BenchmarkSourceChangedError, getBenchmarkPairKey, type AppEventInterface, type BenchmarkResult } from '@shared/app-event.interface';
import type { BenchmarkSavedAnalysis } from '@shared/benchmark-analysis';

const startMs = 1_800_000_000_000;
const duration = 360;
const names = ['Device Alpha', 'Device Bravo', 'Device Charlie', 'Device Delta'];
const colors = ['#2979b8', '#27805f', '#cb7937', '#8e62aa'];

const recordings = names.map((_, device) => {
  const indices = Array.from({ length: duration + 1 }, (_, i) => i);

  return { startMs, endMs: startMs + duration * 1000, indexAt: (time: number) => Math.round((time - startMs) / 1000),
    streams: { 'Heart Rate': indices.map(i => 140 + 10 * Math.sin(i / 17) + device * 0.4),
      Power: indices.map(i => 220 + 30 * Math.sin(i / 17) + device * 2),
      Altitude: indices.map(i => 100 + 10 * Math.sin(i / 17) + device),
      Latitude: indices.map(i => 45 + i * 0.00001 + (device === 2 && i >= 240 && i < 300 ? 0.004 : 0)),
      Longitude: indices.map(i => 15 + i * 0.00001 + device * 0.000003) },
    totals: { Distance: 1080 + device * 10 }, quality: [] };
});
// SAFETY: Sports Lib imports the synthetic JSON into complete event and activity models.

const event: AppEventInterface = EventImporterJSON.getEventFromJSON({
  name: 'New Event', startDate: startMs, endDate: startMs + duration * 1000, srcFileType: FileType.FIT,
  description: null, privacy: Privacy.Private, isMerge: true, stats: { Distance: 1080, Duration: duration }, activities: names.map((name, index) => ({ name: index === 0 ? 'New Event' : name, startDate: startMs,
    endDate: startMs + duration * 1000, type: ActivityTypes.Running, powerMeter: true, trainer: false, creator: { name, devices: [] }, stats: { Distance: 1080 + index * 10, Duration: duration }, laps: [], events: [], intensityZones: [], streams: Object.entries(recordings[index].streams).map(([type, data]) => ({ type, data })) })),
} as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID('synthetic-comparison');

event.mergeType = 'benchmark';

event.toolSource = 'tools/compare';

event.benchmarkSourceRevision = Number(sessionStorage.getItem('benchmark-fixture-source-revision') || '0');

function fixtureOriginalFile() {
  return { path: 'synthetic-source.fit', startDate: new Date(startMs), generation: sessionStorage.getItem('benchmark-fixture-source-generation') || '1' };
}

event.originalFiles = [fixtureOriginalFile()];

async function fixtureSourceDigest(): Promise<string> {
  const digest = await sha256Hex([benchmarkSourceManifest({ originalFiles: [fixtureOriginalFile()] })]);

  if (!digest) throw new Error('Fixture source verification unavailable.');

  return digest;
}

event.getActivities().forEach((activity, i) => {
  activity.setID(`device-${i + 1}`);
  activity.addStream(new Stream(XAxisTypes.Time, Array.from({ length: duration + 1 }, (_, index) => startMs + index * 1000)));
});
// SAFETY: this fixture supplies the UID and unit settings consumed by the benchmark flow only.

const user = { uid: 'synthetic-owner', settings: { unitSettings: getDefaultUserUnitSettings() } } as User;
const storedPairs = sessionStorage.getItem('benchmark-fixture-pairs');

// SAFETY: this fixture exclusively writes its own generated benchmark results to the browser session.
const previousPairs = storedPairs ? JSON.parse(storedPairs) as Record<string, BenchmarkResult> : {};

for (const result of Object.values(previousPairs)) result.timestamp = new Date(result.timestamp);

event.benchmarkResults = previousPairs;

let generated = Number(sessionStorage.getItem('benchmark-fixture-requests') || '0');
let modelGenerations = Number(sessionStorage.getItem('benchmark-fixture-model-generations') || '0');
let preparedRevision: number | undefined;
let successfulGenerations = Number(sessionStorage.getItem('benchmark-fixture-credits') || '0');

const terminalReceipts = new Set<string>();
let saved: BenchmarkSavedAnalysis | null = benchmarkSavedAnalysisSchema.safeParse(JSON.parse(sessionStorage.getItem('benchmark-fixture-analysis') || 'null')).data ?? null;
const savedStatus$ = new BehaviorSubject(!!saved);

document.body.dataset['generations'] = String(generated);

document.body.dataset['modelGenerations'] = String(modelGenerations);

type FixtureOutcome = 'ok' | 'error' | 'lost-response' | 'terminal';

async function waitForFixture(stage: string): Promise<FixtureOutcome> {
  document.body.dataset['analysisStage'] = stage;

  const outcome = await new Promise<FixtureOutcome>(resolve => {
    document.addEventListener('benchmark-fixture-continue', event => {
      const detail = event instanceof CustomEvent ? event.detail : null;

      resolve(detail === 'error' || detail === 'lost-response' || detail === 'terminal' ? detail : 'ok');
    }, { once: true });
  });

  delete document.body.dataset['analysisStage'];

  if (outcome === 'error') throw new Error('Temporary comparison failure.');

  return outcome;
}

async function fixtureSavedReportCurrent(report: BenchmarkSavedAnalysis | null): Promise<boolean> {
  return !!report && !!saved && saved.requestId === report.requestId && saved.signature === report.signature
    && !event.benchmarkSourceWritePending && document.body.dataset['benchmarkEvidenceSourceChanged'] !== 'true'
    && report.sourceRevision === (event.benchmarkSourceRevision ?? 0) && report.sourceDigest === await fixtureSourceDigest();
}

const service = {
  ownerChanges: () => of(true), isOwner: () => true,
  observeSavedAnalysis: () => savedStatus$.asObservable(),
  load: async () => {
    await waitForFixture('load');

    const sourceRevision = event.benchmarkSourceRevision ?? 0;
    const pending = event.benchmarkSourceWritePending === true;

    const currentPrepared = preparedRevision === sourceRevision
      || sessionStorage.getItem('benchmark-fixture-prepared-generation') === fixtureOriginalFile().generation;

    const sourceUnchanged = document.body.dataset['benchmarkEvidenceSourceChanged'] !== 'true';
    const savedReportCurrent = await fixtureSavedReportCurrent(saved);
    const hasEvidence = currentPrepared || preparedRevision !== undefined || !!saved;
    const currentEvidence = sourceUnchanged && (currentPrepared || savedReportCurrent);

    return { result: saved, sourceRevision, pending, savedReportCurrent, status: pending ? 'write_pending' : !hasEvidence ? 'needs_preparation' : currentEvidence ? 'current' : 'historical' };
  },
  isSavedReportCurrent: async (_user: User, _eventId: string, report: BenchmarkSavedAnalysis) => {
    document.body.dataset['reportCopyChecks'] = String(Number(document.body.dataset['reportCopyChecks'] || '0') + 1);

    return fixtureSavedReportCurrent(report);
  },
  saveEvidence: async () => {
    await waitForFixture('free-prepare');
    preparedRevision = event.benchmarkSourceRevision ?? 0;
    delete document.body.dataset['benchmarkEvidenceSourceChanged'];

    return { status: 'current', sourceRevision: preparedRevision,
      savedReportCurrent: await fixtureSavedReportCurrent(saved) };
  },
  prepare: async (_user: User, input: Omit<BenchmarkAnalysisRequest, 'sourceRevision' | 'sourceDigest' | 'evidence'>) => {
    await waitForFixture('prepare');
    const selected = input.activityIds.map(id => recordings[Number(id.split('-')[1]) - 1]);

    return { request: { ...input, sourceRevision: event.benchmarkSourceRevision ?? 0, sourceDigest: await fixtureSourceDigest(), evidence: analyzeBenchmarkGroup(selected, input.reference, input.autoAlignTime) }, recordings: selected };
  },
  recordings: async (_user: User, _eventId: string, ids: string[], expectedRevision?: number, expectedDigest?: string) => {
    await waitForFixture('chart');
    const sourceDigest = await fixtureSourceDigest();

    if (expectedDigest !== sourceDigest || expectedRevision !== (event.benchmarkSourceRevision ?? 0)) throw new BenchmarkSourceChangedError();

    return {
      activities: event.getActivities().filter(activity => ids.includes(activity.getID())),
      recordings: ids.map(id => recordings[Number(id.split('-')[1]) - 1]), sourceRevision: event.benchmarkSourceRevision ?? 0, sourceDigest,
    };
  },
  generate: async (_user: User, request: BenchmarkAnalysisRequest) => {
    generated++;
    document.body.dataset['generations'] = String(generated);
    sessionStorage.setItem('benchmark-fixture-requests', String(generated));
    document.body.dataset['benchmarkRequestId'] = request.requestId;
    const outcome = await waitForFixture('generate');

    if (saved?.requestId === request.requestId) return saved;

    if (terminalReceipts.has(request.requestId)) {
      throw Object.assign(new Error('This request cannot be replayed. Generate again for a new analysis.'), {
        code: 'functions/failed-precondition', details: { reason: BENCHMARK_TERMINAL_RECEIPT_REASON },
      });
    }

    modelGenerations++;
    document.body.dataset['modelGenerations'] = String(modelGenerations);
    sessionStorage.setItem('benchmark-fixture-model-generations', String(modelGenerations));

    if (outcome === 'terminal') {
      terminalReceipts.add(request.requestId);
      throw Object.assign(new Error('AI analysis could not finish.'), { code: 'functions/unavailable' });
    }

    const window = request.evidence.findings.find(item => item.type === 'GNSS separation' && item.fact === 'window');
    const ordered = window ? [window, ...request.evidence.findings.filter(item => item !== window)] : request.evidence.findings;

    saved = { version: 1, requestId: request.requestId, signature: 'a'.repeat(64), sourceRevision: request.sourceRevision, sourceDigest: request.sourceDigest, eventCreatedAt: startMs,
      activityIds: request.activityIds, reference: request.reference, autoAlignTime: request.autoAlignTime, language: request.language,
      generatedAtMs: startMs, evidence: request.evidence, interpretation: benchmarkInterpretationSchema.parse({
        summary: 'Three recordings stay close while D3 diverges during a sustained interval. Compare sensor agreement and the recorded distance totals.',
        metrics: request.evidence.metrics.map(metric => ({ type: metric.type, evidenceIds: [request.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare the recorded values and available evidence.' })),
        findings: ordered.map(item => ({ id: item.id, interpretation: 'Inspect the measured differences and relevant coverage.' })),
      }) };
    successfulGenerations++;
    sessionStorage.setItem('benchmark-fixture-credits', String(successfulGenerations));
    savedStatus$.next(true);
    sessionStorage.setItem('benchmark-fixture-analysis', JSON.stringify(saved));
    document.body.dataset['savedRequestId'] = saved.requestId;

    if (outcome === 'lost-response') {
      throw Object.assign(new Error('The saved analysis response was lost.'), { code: 'functions/unavailable' });
    }

    return saved;
  },
};

@Component({ selector: 'app-benchmark-browser-event', standalone: true, imports: [MaterialModule, BenchmarkModule, EventModule],
  template: `<main class="qs-workspace-page"><app-event-summary [event]="event" [user]="user" [isOwner]="true" [analysisOwnerUid]="user.uid" [comparisonOwnerUid]="user.uid" [selectedActivities]="event.getActivities()" [unitSettings]="units"></app-event-summary></main>` })
class BenchmarkBrowserEventComponent {
  readonly event = event;
  readonly user = user;
  readonly units = getDefaultUserUnitSettings();
}

@Component({ selector: 'app-benchmark-browser-list', standalone: true, imports: [RouterLink],
  template: `<a id="open-event" [routerLink]="eventLink">Open comparison</a>
    <button id="open-analysis" (click)="openAnalysis()">Open AI analysis</button>` })
class BenchmarkBrowserListComponent {
  private readonly flow = inject(AppBenchmarkFlowService);
  readonly eventLink = ['/user', user.uid, 'event', event.getID()];

  openAnalysis(): void { void this.flow.openAnalysis({ event, user, analysisOwnerUid: user.uid }); }
}

@Component({ selector: 'app-benchmark-browser', standalone: true, imports: [RouterOutlet], template: '<router-outlet />',
  host: { '(window:qs-android-back)': 'onAndroidBack($event)' } })
class BenchmarkBrowserComponent {
  onAndroidBack(event: Event): void { handleAndroidBackOverlay(document, event); }
}

document.querySelector('app-benchmark-browser')?.parentElement?.classList.remove('qs-workspace-page');

async function waitForShortcutActivationToExpire(): Promise<boolean> {
  if (document.body.dataset['delayReportNavigation'] !== 'true') return true;
  delete document.body.dataset['delayReportNavigation'];
  document.body.dataset['reportActivationStarted'] = String(navigator.userActivation.isActive);
  const deadline = performance.now() + 15000;

  while (navigator.userActivation.isActive && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  document.body.dataset['reportActivationFinished'] = String(navigator.userActivation.isActive);

  return true;
}

bootstrapApplication(BenchmarkBrowserComponent, { providers: [provideAnimations(), provideRouter([
  { path: '', pathMatch: 'full', redirectTo: 'user/synthetic-owner/event/synthetic-comparison' },
  { path: 'activities', component: BenchmarkBrowserListComponent },
  { path: BENCHMARK_ANALYSIS_PATH, component: BenchmarkWorkspaceComponent, data: { benchmarkView: 'analysis' }, canActivate: [waitForShortcutActivationToExpire] },
  { path: BENCHMARK_REPORT_PATH, component: BenchmarkWorkspaceComponent, data: { benchmarkView: 'report' } },
  { path: 'user/:userID/event/:eventID', component: BenchmarkBrowserEventComponent },
]), { provide: RouteReuseStrategy, useClass: ComparisonRouteReuseStrategy },
  { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
  { provide: AppAuthService, useValue: { user$: of(user), authState$: of({ uid: user.uid }) } },
  { provide: AppEventService, useValue: {
    getEventActivitiesAndAllStreams: () => of(event), getEventAndActivities: () => of(event), getEventMetaDataKeys: () => of([]),
    getEventAndActivitiesOnce: (owner: User, id: string) => {
      document.body.dataset['reportEventReads'] = String(Number(document.body.dataset['reportEventReads'] || '0') + 1);

      if (owner.uid !== user.uid || id !== event.getID()) return of(null);

      if (document.body.dataset['advanceSourceRevision'] === 'true') {
        delete document.body.dataset['advanceSourceRevision'];
        event.benchmarkSourceRevision = (event.benchmarkSourceRevision ?? 0) + 1;
        event.benchmarkSourceWritePending = false;
        sessionStorage.setItem('benchmark-fixture-source-revision', String(event.benchmarkSourceRevision));
      }

      if (new URLSearchParams(location.search).get('missing') === '1') {
        for (const activity of event.getActivities().slice(1)) event.removeActivity(activity);

        for (const result of Object.values(event.benchmarkResults ?? {})) result.requiresRegeneration = true;
      }

      return of(event);
    },
    saveBenchmarkResult: async (_user: User, _eventId: string, result: BenchmarkResult) => {
      if (document.body.dataset['pausePairSave'] === 'true') {
        delete document.body.dataset['pausePairSave'];
        await waitForFixture('pair-save');
      }

      const benchmarkResults = { ...event.benchmarkResults, [getBenchmarkPairKey(result.referenceId, result.testId)]: result };
      sessionStorage.setItem('benchmark-fixture-pairs', JSON.stringify(benchmarkResults));

      return { benchmarkResults, hasBenchmark: true, benchmarkDevices: [result.referenceName, result.testName], benchmarkLatestAt: result.timestamp };
    },
  } },
  { provide: AppEventSummaryTabsLocalStorageService, useValue: { getLastSelectedStatsTabId: () => null, setLastSelectedStatsTabId() {} } },
  { provide: AppEventReprocessService, useValue: {} },
  { provide: AppProcessingService, useValue: {} },
  { provide: AppEventSharingService, useValue: {} },
  { provide: CalendarDayDetailsNavigationService, useValue: {} },
  { provide: AppFileService, useValue: {} },
  { provide: AppOriginalFileDownloadService, useValue: {} },
  { provide: EventTagService, useValue: { getTags: () => [], normalizeTags: () => [] } },
  { provide: AppAnalyticsService, useValue: { logEvent() {}, logOwnedResultView() {
    document.body.dataset['reportViews'] = String(Number(document.body.dataset['reportViews'] || '0') + 1);

    return true;
  } } },
  { provide: AppActivityCursorService, useValue: { setCursor() {} } },
  { provide: AppUserSettingsQueryService, useValue: { unitSettings: signal(getDefaultUserUnitSettings()), chartSettings: signal({}), summariesSettings: signal({}) } },
  { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: signal({}) } },
  { provide: AppEventColorService, useValue: { getActivityColor: (_activities: unknown[], activity: { getID(): string }) => colors[Number(activity.getID().split('-')[1]) - 1], getColorForActivityTypeByActivityTypeGroup: () => colors[0], getDifferenceColor: () => colors[0] } },
  { provide: BenchmarkAnalysisService, useValue: service },
  { provide: AssistantQuotaService, useValue: { loadQuotaStatus: async () => ({ remainingCount: 20 - successfulGenerations }) } },
  { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
  { provide: AppHapticsService, useValue: { selection() {}, success() {}, error() {} } },

  { provide: Clipboard, useValue: { copy: (text: string) => {
    document.body.dataset['copied'] = text;

    return true;
  } } },
  { provide: LoggerService, useValue: console },
] }).catch(error => console.error(error));
