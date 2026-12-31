import { Injectable, Injector, inject } from '@angular/core';
import { Overlay } from '@angular/cdk/overlay';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { benchmarkReportCommands } from '../helpers/benchmark-report-route.helper';
import { ActivityInterface, User } from '@sports-alliance/sports-lib';
import { AppEventInterface, BenchmarkOptions, BenchmarkResult, BenchmarkSourceChangedError, getBenchmarkPairKey } from '@shared/app-event.interface';
import { isBenchmarkAnalysisEvent } from '@shared/event-classification';
import { BENCHMARK_NO_OVERLAP_MESSAGE, BenchmarkNoOverlapError, BenchmarkNoSharedDataError, AppBenchmarkService } from './app.benchmark.service';
import { AppEventService } from './app.event.service';
import { LoggerService } from './logger.service';
import { AppAnalyticsService } from './app.analytics.service';
import { catchError, firstValueFrom, from, of, switchMap, take } from 'rxjs';
import { AppUserUtilities } from '../utils/app.user.utilities';
import { AppHapticsService } from './app.haptics.service';
import { BrowserCompatibilityService } from './browser.compatibility.service';

class BenchmarkStreamsUnavailableError extends Error {
  constructor() {
    super('Could not load the selected recordings. Reload them and try again.');
  }
}

export interface BenchmarkFlowConfig {
  event: AppEventInterface;
  persistEvent?: AppEventInterface;
  user?: User;
  result?: BenchmarkResult;
  initialSelection?: ActivityInterface[];
  onResult?: (result: BenchmarkResult) => void;
  onEventTagsSaved?: (tags: string[]) => void;
  reviewTagSuggestions?: string[];
  onGenerationStart?: () => void;
  onGenerationComplete?: (status: 'success' | 'failure', failureReason?: BenchmarkGenerationFailureReason) => void;
  hydrateStreamsForGeneration?: boolean;
  allowRerun?: boolean;
  /** Set only by a private comparison entry point with a known owner. */
  comparisonOwnerUid?: string;
  analysisOwnerUid?: string;
  isCurrent?: () => boolean;
}

export type BenchmarkGenerationFailureReason = 'no_overlap' | 'streams_unavailable' | 'no_shared_data' | 'unknown';

@Injectable({
  providedIn: 'root'
})
export class AppBenchmarkFlowService {
  private readonly haptics = inject(AppHapticsService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  constructor(
    private bottomSheet: MatBottomSheet,
    private overlay: Overlay,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
    private benchmarkService: AppBenchmarkService,
    private eventService: AppEventService,
    private logger: LoggerService,
    private analyticsService: AppAnalyticsService
  ) { }

  private resolveInitialBenchmarkSelection(
    initialSelection: ActivityInterface[] | undefined,
    fallbackActivities: ActivityInterface[],
  ): ActivityInterface[] {
    if (initialSelection?.length === 2) {
      return initialSelection;
    }

    return fallbackActivities.slice(0, 2);
  }

  async openBenchmarkReport(config: BenchmarkFlowConfig, activatedShortcut = BrowserCompatibilityService.hasTransientUserActivation()): Promise<void> {
    if (!config.result || config.isCurrent?.() === false) return;

    if (this.canOpenOwnedReport(config)) {
      await this.navigateToReport(config, false, activatedShortcut);

      return;
    }

    const [{ BenchmarkBottomSheetComponent }, activeEvent] = await Promise.all([
      import('../components/benchmark/benchmark-bottom-sheet.component'),
      this.resolveEventWithActivitiesOnly(config),
    ]);

    const nextConfig: BenchmarkFlowConfig = {
      ...config,
      event: activeEvent,
      persistEvent: config.persistEvent ?? config.event
    };

    const sheetRef = this.bottomSheet.open(BenchmarkBottomSheetComponent, {
      data: {
        result: nextConfig.result,
        event: nextConfig.event,
        persistEvent: nextConfig.persistEvent,
        user: nextConfig.user,
        onEventTagsSaved: nextConfig.onEventTagsSaved,
        reviewTagSuggestions: nextConfig.reviewTagSuggestions,
        unitSettings: nextConfig.user?.settings?.unitSettings ?? AppUserUtilities.getDefaultUserUnitSettings(),
        summariesSettings: nextConfig.user?.settings?.summariesSettings,
        brandText: (nextConfig.user as any)?.brandText ?? null,
        allowRerun: nextConfig.allowRerun !== false,
        allowAnalysis: this.canOpenAnalysis(nextConfig),
      },
      autoFocus: 'dialog',
      scrollStrategy: this.overlay.scrollStrategies.noop()
    });

    if (config.comparisonOwnerUid && config.comparisonOwnerUid === config.user?.uid && !config.result.requiresRegeneration) {
      this.analyticsService.logOwnedResultView(config.comparisonOwnerUid, 'comparison_result_opened');
    }

    sheetRef.afterDismissed().subscribe((res: { rerun?: boolean; analysis?: boolean } | undefined) => {
      if (res?.analysis && this.canOpenAnalysis(nextConfig)) {
        void this.openAnalysis(nextConfig);

        return;
      }

      if (res?.rerun && nextConfig.allowRerun !== false) {
        void this.openBenchmarkSelectionDialog(nextConfig).catch((error: unknown) => {
          this.logger.error('[AppBenchmarkFlowService] Failed to reopen benchmark selection', error);
          this.snackBar.open('Could not open benchmark selection', undefined, { duration: 3000 });
        });
      }
    });
  }

  async openBenchmarkSelectionDialog(config: BenchmarkFlowConfig): Promise<void> {
    const { BenchmarkSelectionDialogComponent } = await import(
      '../components/benchmark/benchmark-selection-dialog.component'
    );

    const seededActivities = config.event.getActivities?.() || [];
    const initialSelection = this.resolveInitialBenchmarkSelection(config.initialSelection, seededActivities);

    (document.activeElement as HTMLElement)?.blur();

    const dialogRef = this.dialog.open(BenchmarkSelectionDialogComponent, {
      width: '600px',
      data: {
        activities: seededActivities,
        initialSelection,
        isLoading: seededActivities.length === 0,
        allowAnalysis: this.canOpenAnalysis(config)
      }
    });

    let resolvedEvent: AppEventInterface = config.event;
    let closed = false;
    const afterClosed$ = dialogRef.afterClosed();
    afterClosed$.subscribe(() => {
      closed = true;
    });

    const dialogClosed = firstValueFrom(afterClosed$).then(async (result: { activities?: ActivityInterface[]; options: BenchmarkOptions; analysis?: boolean } | undefined) => {
      if (config.isCurrent?.() === false) return;

      if (result?.analysis && this.canOpenAnalysis(config)) {
        await this.openAnalysis({ ...config, event: resolvedEvent });

        return;
      }

      if (result && result.activities?.length === 2) {
        await this.generateAndOpenReport({
          ...config,
          event: resolvedEvent,
          persistEvent: config.persistEvent ?? config.event,
          ref: result.activities[0],
          test: result.activities[1],
          options: result.options
        });

        return;
      }
    });

    if (seededActivities.length === 0) {
      void this.resolveEventWithActivities(config)
        .then((activeEvent) => {
          resolvedEvent = activeEvent;

          if (closed) return;
          const activities = activeEvent.getActivities?.() || [];
          const nextSelection = this.resolveInitialBenchmarkSelection(config.initialSelection, activities);
          dialogRef.componentInstance?.setActivities(activities, nextSelection);
        })
        .catch((error) => {
          this.logger.error('[AppBenchmarkFlowService] Failed to resolve event activities for benchmark dialog', error);

          if (closed) {
            return;
          }

          dialogRef.componentInstance?.setActivities([], []);
          this.snackBar.open('Could not load activities for benchmarking', undefined, { duration: 3000 });
        });
    }

    await dialogClosed;
  }

  private canOpenOwnedReport(config: BenchmarkFlowConfig): boolean {
    return config.allowRerun !== false && !!config.user?.uid && !!config.event.getID?.()
      && (config.analysisOwnerUid === config.user.uid || config.comparisonOwnerUid === config.user.uid);
  }

  private canOpenAnalysis(config: BenchmarkFlowConfig): boolean {
    return this.canOpenOwnedReport(config) && isBenchmarkAnalysisEvent(config.event);
  }

  private async navigateToReport(config: BenchmarkFlowConfig, analysis: boolean, activatedShortcut = BrowserCompatibilityService.hasTransientUserActivation()): Promise<void> {
    const ownerID = config.user?.uid;
    const eventID = config.event.getID?.();

    if (!ownerID || !eventID || config.isCurrent?.() === false) return;

    // Carry the accepted gesture through lazy route loading instead of sampling activation at completion.
    await this.router.navigate(benchmarkReportCommands(ownerID, eventID, analysis), {
      replaceUrl: false,
      queryParams: !analysis && config.result ? { reference: config.result.referenceId, test: config.result.testId } : undefined,
      info: { benchmarkReviewTagSuggestions: config.reviewTagSuggestions, measureOwnedComparison: config.comparisonOwnerUid === ownerID, activatedShortcut },
    });
  }

  observeSavedAnalysis(uid: string, eventId: string) {
    return from(import('./benchmark-analysis.service')).pipe(
      switchMap(({ BenchmarkAnalysisService }) => this.injector.get(BenchmarkAnalysisService).observeSavedAnalysis(uid, eventId)),
      catchError(() => of(false)),
    );
  }

  async openAnalysis(config: BenchmarkFlowConfig, isCurrent: () => boolean = () => true): Promise<void> {
    if (!this.canOpenAnalysis(config) || !isCurrent()) return;

    try {
      await this.navigateToReport(config, true);
    } catch { this.snackBar.open('Could not open AI benchmark analysis.', 'Close'); }
  }

  async openBenchmarkEntry(config: BenchmarkFlowConfig): Promise<void> {
    const activeEvent = await this.resolveEventWithActivities(config);

    const nextConfig: BenchmarkFlowConfig = {
      ...config,
      event: activeEvent,
      persistEvent: config.persistEvent ?? config.event,
    };

    const activities = activeEvent.getActivities?.() || [];

    if (activities.length === 2) {
      const referenceID = activities[0].getID();
      const testID = activities[1].getID();

      if (referenceID && testID) {
        const key = getBenchmarkPairKey(referenceID, testID);
        const savedResult = activeEvent.benchmarkResults?.[key] || nextConfig.persistEvent?.benchmarkResults?.[key];

        if (savedResult) {
          nextConfig.onResult?.(savedResult);
          await this.openBenchmarkReport({ ...nextConfig, result: savedResult });

          return;
        }

        await this.generateAndOpenReport({
          ...nextConfig,
          ref: activities[0],
          test: activities[1],
          options: { autoAlignTime: true },
        });

        return;
      }
    }

    await this.openBenchmarkSelectionDialog(nextConfig);
  }

  async generateAndOpenReport(config: BenchmarkFlowConfig & {
    ref: ActivityInterface;
    test: ActivityInterface;
    options: BenchmarkOptions;
  }): Promise<void> {
    const activatedShortcut = BrowserCompatibilityService.hasTransientUserActivation();
    this.snackBar.open('Generating Benchmark...', undefined, { duration: 2000 });
    config.onGenerationStart?.();
    let generationSucceeded = false;
    let failureReason: BenchmarkGenerationFailureReason | undefined;

    try {
      const generationConfig = await this.resolveBenchmarkGenerationConfig(config);
      const expectedSourceRevision = generationConfig.event.benchmarkSourceRevision ?? 0;
      this.analyticsService.logEvent('benchmark_generate_start');

      const benchmarkResult = await this.benchmarkService.generateBenchmark(
        generationConfig.ref,
        generationConfig.test,
        generationConfig.options
      );

      const referenceID = generationConfig.ref.getID();
      const testID = generationConfig.test.getID();

      if (!referenceID || !testID) {
        throw new Error('Benchmark activities are missing IDs');
      }

      const key = getBenchmarkPairKey(referenceID, testID);

      const persistEvent = generationConfig.persistEvent ?? generationConfig.event;
      const benchmarkResults = { ...(persistEvent.benchmarkResults || {}), [key]: benchmarkResult };
      const benchmarkDevices = this.buildBenchmarkDevices(benchmarkResults);
      const benchmarkLatestAt = benchmarkResult.timestamp;
      let resultPatch = { benchmarkResults, hasBenchmark: true, benchmarkDevices, benchmarkLatestAt };
      const persistEventID = persistEvent.getID();

      if (generationConfig.user && persistEventID) {
        resultPatch = await this.eventService.saveBenchmarkResult(generationConfig.user, persistEventID, benchmarkResult,
          expectedSourceRevision);
      }

      Object.assign(persistEvent, resultPatch);
      Object.assign(generationConfig.event, resultPatch);

      this.analyticsService.logEvent('benchmark_generate_success');

      generationConfig.onResult?.(benchmarkResult);

      await this.openBenchmarkReport({ ...generationConfig, result: benchmarkResult }, activatedShortcut);
      this.snackBar.open('Benchmark Generated & Saved!', undefined, { duration: 2000 });
      generationSucceeded = true;
    } catch (error) {
      this.analyticsService.logEvent('benchmark_generate_failure');

      if (error instanceof BenchmarkStreamsUnavailableError || error instanceof BenchmarkSourceChangedError) {
        failureReason = 'streams_unavailable';
        this.snackBar.open(error.message, 'Retry')?.onAction().pipe(take(1)).subscribe(() => {
          this.haptics.selection();
          void this.reloadBenchmarkSelection(config);
        });

        return;
      }

      if (error instanceof BenchmarkNoSharedDataError) {
        failureReason = 'no_shared_data';
        this.snackBar.open(error.message, 'Close');

        return;
      }

      if (error instanceof BenchmarkNoOverlapError) {
        failureReason = 'no_overlap';
        this.snackBar.open(BENCHMARK_NO_OVERLAP_MESSAGE, 'Close');
        this.logger.info('Benchmark skipped because activities do not overlap in time.', error);

        return;
      }

      failureReason = 'unknown';
      this.snackBar.open('Benchmark failed: ' + error, 'Close');
      this.logger.error('Benchmark flow failed', error);
    } finally {
      config.onGenerationComplete?.(generationSucceeded ? 'success' : 'failure', failureReason);
    }
  }

  private async resolveBenchmarkGenerationConfig(config: BenchmarkFlowConfig & {
    ref: ActivityInterface;
    test: ActivityInterface;
    options: BenchmarkOptions;
  }): Promise<BenchmarkFlowConfig & {
    ref: ActivityInterface;
    test: ActivityInterface;
    options: BenchmarkOptions;
  }> {
    if (!config.hydrateStreamsForGeneration) {
      return config;
    }

    const eventID = config.event.getID?.();
    const referenceID = config.ref.getID();
    const testID = config.test.getID();

    if (!config.user || !eventID || !referenceID || !testID) {
      throw new BenchmarkStreamsUnavailableError();
    }

    try {
      const fullEvent = await firstValueFrom(this.eventService.getEventActivitiesAndAllStreams(config.user, eventID));
      const activities = fullEvent?.getActivities?.() || [];
      const hydratedReference = activities.find(activity => activity.getID() === referenceID);
      const hydratedTest = activities.find(activity => activity.getID() === testID);

      if (!fullEvent || !hydratedReference || !hydratedTest) {
        throw new BenchmarkStreamsUnavailableError();
      }

      return {
        ...config,
        event: fullEvent,
        persistEvent: config.persistEvent ?? config.event,
        ref: hydratedReference,
        test: hydratedTest,
      };
    } catch (error) {
      this.logger.error('Failed to load all streams for benchmark generation', error);
      throw new BenchmarkStreamsUnavailableError();
    }
  }

  private async reloadBenchmarkSelection(config: BenchmarkFlowConfig): Promise<void> {
    try {
      const eventID = config.event.getID?.();

      if (!config.user || !eventID) throw new BenchmarkStreamsUnavailableError();
      const event = await firstValueFrom(this.eventService.getEventAndActivities(config.user, eventID));

      if (!event) throw new BenchmarkStreamsUnavailableError();
      await this.openBenchmarkSelectionDialog({ ...config, event, persistEvent: event, initialSelection: undefined });
    } catch (error) {
      this.logger.error('Failed to reload benchmark selection', error);
      this.snackBar.open('Could not reload recordings. Open the comparison and try again.', 'Close');
    }
  }

  private async resolveEventWithActivities(config: BenchmarkFlowConfig): Promise<AppEventInterface> {
    const activities = config.event.getActivities?.() || [];

    if (activities.length > 0) {
      return config.event;
    }

    const eventID = config.event.getID?.();

    if (!config.user || !eventID) {
      return config.event;
    }

    try {
      const fullEvent = await firstValueFrom(this.eventService.getEventActivitiesAndAllStreams(config.user, eventID));

      return fullEvent || config.event;
    } catch (error) {
      this.logger.error('Failed to load activities for benchmark selection', error);

      return config.event;
    }
  }

  private async resolveEventWithActivitiesOnly(config: BenchmarkFlowConfig): Promise<AppEventInterface> {
    const activities = config.event.getActivities?.() || [];

    if (activities.length > 0) {
      return config.event;
    }

    const eventID = config.event.getID?.();

    if (!config.user || !eventID) {
      return config.event;
    }

    try {
      const eventWithActivities = await firstValueFrom(this.eventService.getEventAndActivities(config.user, eventID));

      return eventWithActivities || config.event;
    } catch (error) {
      this.logger.error('Failed to load activities for benchmark report', error);

      return config.event;
    }
  }

  private buildBenchmarkDevices(results: Record<string, BenchmarkResult>): string[] {
    const devices = new Set<string>();

    if (results) {
      Object.values(results).forEach(result => {
        const names = [result.referenceName, result.testName];
        names.forEach(name => {
          const normalized = this.normalizeBenchmarkDevice(name);

          if (normalized) devices.add(normalized);
        });
      });
    }

    return Array.from(devices);
  }

  private normalizeBenchmarkDevice(name?: string): string | null {
    if (!name) return null;

    return name.trim().replace(/\s+/g, ' ').toLowerCase();
  }
}
