import { Location, isPlatformBrowser } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, PLATFORM_ID, computed, effect, inject, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationCancel, NavigationEnd, NavigationError, Router, RouterLink } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { BehaviorSubject, catchError, combineLatest, distinctUntilChanged, map, of, startWith, switchMap } from 'rxjs';
import { z } from 'zod';
import { type AppEventInterface, getBenchmarkPairKey } from '@shared/app-event.interface';
import { isBenchmarkAnalysisEvent } from '@shared/event-classification';
import { type User } from '@sports-alliance/sports-lib';
import { AppAuthService } from '../../authentication/app.auth.service';
import { benchmarkReportCommands } from '../../helpers/benchmark-report-route.helper';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { BenchmarkModule } from '../../modules/benchmark.module';
import { MaterialModule } from '../../modules/material.module';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppEventService } from '../../services/app.event.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { resolveEventDisplayName } from '../../helpers/event-display-name.helper';
import { DetailLoadStatusComponent } from '../loading/detail-load-status.component';
import { CompactSelectComponent } from '../shared/compact-select/compact-select.component';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { BenchmarkAnalysisComponent } from './benchmark-analysis.component';
import type { BenchmarkReportData } from './benchmark-bottom-sheet.component';

type ReadyComparison = { kind: 'ready'; user: User; event: AppEventInterface };

type WorkspaceState = { kind: 'loading' | 'unavailable' | 'error' } | ReadyComparison;

const LOADING: WorkspaceState = { kind: 'loading' };

const reportHistorySchema = z.object({
  benchmarkReturn: z.object({ ownerID: z.string(), eventID: z.string(), depth: z.number().int().positive() }),
});

const navigationInfoSchema = z.object({
  benchmarkReviewTagSuggestions: z.array(z.string()).optional(),
  measureOwnedComparison: z.boolean().optional(),
});

@Component({
  selector: 'app-benchmark-workspace',
  standalone: true,
  imports: [RouterLink, MaterialModule, BenchmarkModule, BenchmarkAnalysisComponent, CompactSelectComponent, DetailLoadStatusComponent, PageHeaderComponent],
  templateUrl: './benchmark-workspace.component.html',
  styleUrl: './benchmark-workspace.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BenchmarkWorkspaceComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly browserLocation = inject(Location);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly auth = inject(AppAuthService);
  private readonly events = inject(AppEventService);
  private readonly flow = inject(AppBenchmarkFlowService);
  private readonly analytics = inject(AppAnalyticsService);
  private readonly haptics = inject(AppHapticsService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload$ = new BehaviorSubject<void>(undefined);
  private readonly pendingReportReload = signal(false);
  readonly generatingReport = signal(false);
  private readonly location$ = this.route.paramMap.pipe(
    map(params => ({ ownerID: params.get('userID') ?? '', eventID: params.get('eventID') ?? '' })),
    distinctUntilChanged((first, second) => first.ownerID === second.ownerID && first.eventID === second.eventID),
  );
  private readonly location = toSignal(this.location$, {
    initialValue: { ownerID: this.route.snapshot.paramMap.get('userID') ?? '', eventID: this.route.snapshot.paramMap.get('eventID') ?? '' },
  });
  private readonly viewer$ = combineLatest([this.auth.authState$, this.auth.user$]).pipe(
    map(([account, profile]) => ({ uid: account?.uid ?? null, user: account?.uid === profile?.uid ? profile : null })),
    distinctUntilChanged((first, second) => first.uid === second.uid && first.user?.uid === second.user?.uid),
  );
  private readonly viewer = toSignal(this.viewer$, { initialValue: { uid: null, user: null } });
  readonly state = toSignal(combineLatest([this.location$, this.viewer$, this.reload$]).pipe(
    switchMap(([{ ownerID, eventID }, { uid, user }]) => {
      if (!ownerID || !eventID || uid !== ownerID) return of<WorkspaceState>({ kind: 'unavailable' });

      if (!user) return of(LOADING);

      return this.events.getEventAndActivitiesOnce(user, eventID).pipe(
        map((event): WorkspaceState => event ? { kind: 'ready', event, user } : { kind: 'unavailable' }),
        startWith(LOADING),
        catchError(() => of<WorkspaceState>({ kind: 'error' })),
      );
    }),
  ), { initialValue: LOADING });
  readonly ready = computed(() => {
    const state = this.state();

    return state.kind === 'ready' ? state : null;
  });
  private readonly routeData = toSignal(this.route.data, { initialValue: this.route.snapshot.data });
  readonly analysisView = computed(() => this.routeData()['benchmarkView'] === 'analysis');
  private readonly query = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly eventLink = computed(() => ['/user', this.location().ownerID, 'event', this.location().eventID]);
  private readonly eventURL = computed(() => this.router.serializeUrl(this.router.createUrlTree(this.eventLink())));
  readonly eventHref = computed(() => this.browserLocation.prepareExternalUrl(this.eventURL()));
  readonly reportLink = computed(() => benchmarkReportCommands(this.location().ownerID, this.location().eventID));
  readonly analysisLink = computed(() => benchmarkReportCommands(this.location().ownerID, this.location().eventID, true));
  readonly eventTitle = computed(() => {
    const event = this.ready()?.event;

    return event?.comparisonTitle || resolveEventDisplayName(event?.name, event?.startDate);
  });
  readonly canBenchmark = computed(() => (this.ready()?.event.getActivities().length ?? 0) >= 2);
  readonly canAnalyse = computed(() => {
    const event = this.ready()?.event;

    return !!event && isBenchmarkAnalysisEvent(event);
  });
  readonly analysisContext = linkedSignal<{
    ownerID: string; eventID: string; allowed: boolean; comparison: ReadyComparison | null; open: boolean;
  }, ReadyComparison | null>({
    source: () => ({ ...this.location(), allowed: this.viewer().uid === this.location().ownerID,
      comparison: this.canAnalyse() ? this.ready() : null, open: this.analysisView() }),
    computation: (source, previous) => {
      if (!source.allowed) return null;

      const retained = previous?.source.ownerID === source.ownerID && previous.source.eventID === source.eventID
        ? previous.value : null;

      // Keep the paid request and its recovery state alive across tabs and pair-report refreshes.
      return source.open || retained ? source.comparison ?? retained : null;
    },
  });
  readonly results = computed(() => {
    const event = this.ready()?.event;
    const results = Object.values(event?.benchmarkResults ?? {});

    return results.length ? results : event?.benchmarkResult ? [event.benchmarkResult] : [];
  });
  readonly selectedResult = computed(() => {
    const reference = this.query().get('reference');
    const test = this.query().get('test');

    if (reference !== null || test !== null) {
      return this.results().find(result => result.referenceId === reference && result.testId === test) ?? null;
    }

    return this.results()[0] ?? null;
  });
  readonly selectedPair = computed(() => {
    const result = this.selectedResult();

    return result ? getBenchmarkPairKey(result.referenceId, result.testId) : null;
  });
  readonly pairOptions = computed(() => this.results().map(result => ({
    value: getBenchmarkPairKey(result.referenceId, result.testId),
    label: `${result.referenceName} / ${result.testName}`,
  })));
  readonly pairQuery = computed(() => {
    const result = this.selectedResult();

    return result ? { reference: result.referenceId, test: result.testId } : {};
  });
  private readonly navigationInfo = navigationInfoSchema.safeParse(this.router.currentNavigation()?.extras.info).data;
  readonly reportData = computed<BenchmarkReportData | null>(() => {
    const ready = this.ready();
    const result = this.selectedResult();

    if (!ready || !result) return null;

    return {
      result, event: ready.event, persistEvent: ready.event, user: ready.user,
      unitSettings: ready.user.settings?.unitSettings ?? AppUserUtilities.getDefaultUserUnitSettings(),
      summariesSettings: ready.user.settings?.summariesSettings,
      brandText: ready.user.brandText,
      allowRerun: this.canBenchmark(),
      working: this.generatingReport(),
      reviewTagSuggestions: this.navigationInfo?.benchmarkReviewTagSuggestions,
    };
  });
  private measuredReport = '';
  private reportHistoryDepth = 0;
  private returningToEvent = false;

  constructor() {
    if (this.isBrowser) {
      this.router.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
        if (event instanceof NavigationEnd) this.updateReportHistory(event.urlAfterRedirects);
        else if (event instanceof NavigationCancel || event instanceof NavigationError) this.returningToEvent = false;
      });
    }

    effect(() => {
      if (!this.analysisView() && this.pendingReportReload()) {
        this.pendingReportReload.set(false);
        this.reload$.next();
      }
    });
    effect(() => {
      const ready = this.ready();
      const result = this.selectedResult();

      if (this.state().kind === 'loading') return;

      if (!ready || !result || result.requiresRegeneration || this.analysisView()
        || (ready.event.toolSource !== 'tools/compare' && !this.navigationInfo?.measureOwnedComparison)) {
        this.measuredReport = '';

        return;
      }

      const key = `${ready.user.uid}/${ready.event.getID()}/${this.selectedPair()}`;

      if (this.measuredReport !== key && this.analytics.logOwnedResultView(ready.user.uid, 'comparison_result_opened')) this.measuredReport = key;
    });
  }

  retry(): void { this.haptics.selection(); this.reload$.next(); }

  navigateFeedback(analysis: boolean): void {
    if (this.analysisView() !== analysis) this.haptics.selection();
  }

  private updateReportHistory(url: string): void {
    const navigation = this.router.currentNavigation();
    const { ownerID, eventID } = this.location();
    const state = z.record(z.string(), z.unknown()).safeParse(this.browserLocation.getState()).data ?? {};
    const saved = reportHistorySchema.safeParse(state).data?.benchmarkReturn;
    const savedDepth = saved?.ownerID === ownerID && saved.eventID === eventID ? saved.depth : 0;

    this.returningToEvent = false;

    if (!navigation || navigation.extras.skipLocationChange) return;

    if (navigation.trigger !== 'imperative' || (!navigation.previousNavigation && savedDepth)) {
      this.reportHistoryDepth = savedDepth;

      return;
    }

    const previous = navigation.previousNavigation?.finalUrl;
    const previousPath = previous ? this.router.serializeUrl(previous).split(/[?#]/)[0] : null;
    const parentPath = this.eventURL();
    const reportPath = this.router.serializeUrl(this.router.createUrlTree(this.reportLink()));
    const analysisPath = this.router.serializeUrl(this.router.createUrlTree(this.analysisLink()));
    const replacesEntry = navigation.extras.replaceUrl;
    const withinReport = previousPath === reportPath || previousPath === analysisPath;
    const hasReportParent = withinReport && this.reportHistoryDepth > 0;
    const hasEventParent = previousPath === parentPath && !replacesEntry;

    if (hasReportParent) {
      if (!replacesEntry) this.reportHistoryDepth++;
    } else {
      this.reportHistoryDepth = 1;
    }

    // Keep the distance to the event in each entry so Back, Forward and refresh can restore it.
    const historyState = { ...state, benchmarkReturn: { ownerID, eventID, depth: this.reportHistoryDepth } };

    if (hasEventParent || hasReportParent) {
      this.browserLocation.replaceState(url, '', historyState);

      return;
    }

    // Direct/report shortcuts need a real parent entry without loading the event on the way in.
    // Android then uses its normal WebView Back handling, including giving overlays first refusal.
    this.browserLocation.replaceState(parentPath, '', {});
    this.browserLocation.go(url, '', historyState);
  }

  returnToEvent(click: MouseEvent): void {
    if (click.button !== 0 || click.altKey || click.ctrlKey || click.metaKey || click.shiftKey) return;
    click.preventDefault();

    if (this.returningToEvent || this.router.currentNavigation()) return;

    if (this.reportHistoryDepth) {
      this.haptics.selection();
      this.returningToEvent = true;
      this.browserLocation.historyGo(-this.reportHistoryDepth);

      return;
    }

    void this.router.navigate(this.eventLink(), { replaceUrl: true });
  }

  selectPair(value: string | null): void {
    const result = this.results().find(item => getBenchmarkPairKey(item.referenceId, item.testId) === value);

    if (!result || value === this.selectedPair()) return;
    this.haptics.selection();
    void this.router.navigate(this.reportLink(), { queryParams: { reference: result.referenceId, test: result.testId } });
  }

  async chooseRecordings(): Promise<void> {
    const ready = this.ready();
    const result = this.selectedResult();

    if (!ready || !this.canBenchmark() || this.analysisView() || this.generatingReport()) return;

    const id = ready.event.getID();

    const sameEvent = () => !this.destroyRef.destroyed && this.viewer().uid === ready.user.uid
      && this.location().ownerID === ready.user.uid && this.location().eventID === id;

    const current = () => sameEvent() && !this.analysisView();

    const initialSelection = result ? [result.referenceId, result.testId].flatMap(activityID => {
      const activity = ready.event.getActivities().find(item => item.getID() === activityID);

      return activity ? [activity] : [];
    }) : undefined;

    this.haptics.selection();

    try {
      await this.flow.openBenchmarkSelectionDialog({
        event: ready.event, persistEvent: ready.event, user: ready.user, analysisOwnerUid: ready.user.uid,
        comparisonOwnerUid: ready.event.toolSource === 'tools/compare' ? ready.user.uid : undefined,
        initialSelection, hydrateStreamsForGeneration: true, isCurrent: current,
        onGenerationStart: () => { if (sameEvent()) this.generatingReport.set(true); },
        onGenerationComplete: () => { if (sameEvent()) this.generatingReport.set(false); },
        onResult: () => {
          if (!sameEvent()) return;

          if (this.analysisView()) this.pendingReportReload.set(true);
          else this.reload$.next();
        },
      });
    } catch {
      if (current()) {
        this.haptics.error();
        this.snackBar.open('Could not open benchmark selection.', 'Close');
      }
    }
  }
}
