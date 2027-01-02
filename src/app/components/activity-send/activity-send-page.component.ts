import { AppPushService } from '../../services/app.push.service';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import dayjs from 'dayjs';
import { afterNextRender, ChangeDetectorRef, Component, DestroyRef, computed, effect, inject, signal, untracked, ViewChild } from '@angular/core';
import { ActivatedRoute, NavigationEnd, Router, RouterModule } from '@angular/router';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatRadioGroup } from '@angular/material/radio';
import { MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MaterialModule } from '../../modules/material.module';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import { ActivitySendService } from '../../services/activity-send.service';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { SectionComponent } from '../shared/section/section.component';
import { AppUserService } from '../../services/app.user.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { ACTIVITY_SEND_LIMITS, ActivitySendCommand, ActivitySendCommandResult, ActivitySendProvider, ActivitySendRow, isActivitySendProvider } from '@shared/activity-send';

@Component({ selector: 'app-activity-send-page', standalone: true, imports: [CommonModule, FormsModule, RouterModule, MaterialModule, AppChartSharedModule, PageHeaderComponent, SectionComponent], templateUrl: './activity-send-page.component.html', styleUrl: './activity-send-page.component.scss' })
export class ActivitySendPageComponent {
  readonly push = inject(AppPushService);
  readonly notificationPreferences = inject(AppNotificationPreferencesService);
  readonly notifyWhenFinished = signal(false);
  readonly deliveryCategoryEnabled = computed(() => this.notificationPreferences.isEnabled('activity_delivery'));
  readonly notificationContext = computed(() => [this.users.user()?.uid, this.sends.batch()?.id, this.sends.batch()?.revision, this.provider(), this.source()].join('|'));
  readonly sends = inject(ActivitySendService);
  readonly users = inject(AppUserService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly haptics = inject(AppHapticsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly browser = inject(BrowserCompatibilityService);
  private destroyed = false;
  private readonly navigationSelection = signal(this.router.getCurrentNavigation()?.extras.state ?? this.location.getState() as Record<string, unknown>);
  readonly selectionChanged = signal(false);
  readonly provider = signal<ActivitySendProvider | null>(null);
  readonly source = signal<'files' | 'saved'>('files');
  readonly busy = signal(false);
  readonly changingSetup = signal(false);
  readonly actionPending = computed(() => this.busy() || this.changingSetup());
  @ViewChild(MatRadioGroup) private destinationControl?: MatRadioGroup;
  @ViewChild(MatButtonToggleGroup) private sourceControl?: MatButtonToggleGroup;
  readonly error = signal<string | null>(null);
  readonly transfer = signal<{ name: string; progress: number } | null>(null);
  readonly nowMs = signal(Date.now());
  readonly showDetails = signal(false);
  readonly sendingClosed = computed(() => {
    const batch = this.sends.batch();

    return !!batch && (batch.stopped === true || typeof batch.expiresAt === 'number' && batch.expiresAt <= this.nowMs());
  });
  readonly canRetry = computed(() => this.users.hasProAccessSignal() && !this.sendingClosed());
  readonly canEditSelection = computed(() => !this.sends.requestedBatchId() || !!this.sends.batch());
  readonly readyCount = computed(() => this.sends.batch()?.state === 'draft' ? Math.max(0, this.sends.batch()!.total - this.sends.batch()!.finished) : 0);
  readonly canConfirm = computed(() => this.users.hasProAccessSignal() && !this.sendingClosed() && !this.actionPending() && !this.sends.loadingBatch() && !this.sends.loadingRows() && !this.sends.batchReadError() && !this.sends.rowReadError() && this.sends.rows().length > 0 && this.sends.batch()?.state === 'draft' && !!this.sends.batch()?.reviewed && !this.selectionChanged() && this.readyCount() > 0);
  readonly hasRetryableRows = computed(() => this.sends.rows().some(row => ['upgrade', 'reconnect', 'retry_send'].includes(row.recovery)));
  readonly hasRetrySendRows = computed(() => this.sends.rows().some(row => row.recovery === 'retry_send'));
  readonly recentForProvider = computed(() => this.sends.recent().filter(batch => !this.provider() || batch.provider === this.provider()));
  readonly statusLabels = { preparing: 'Preparing', ready: 'Ready', queued: 'Queued', sending: 'Sending', processing: 'Waiting for provider', retrying: 'Retrying automatically', delivered: 'Delivered', duplicate: 'Already exists or queued', needs_action: 'Needs action', stopped: 'Stopped' };
  readonly providerOptions: ActivitySendProvider[] = ['suunto', 'coros', 'wahoo'];
  readonly sourceOptions = ['Garmin API', 'Suunto app', 'COROS API', 'Wahoo API', 'manualUpload'];
  readonly fileReferences = new Map<File, string>();
  startDate = '';
  endDate = '';
  savedSources: string[] = [];
  private activeOwner: string | null = null;
  private activeProvider: ActivitySendProvider | null = null;
  private activeSource: 'files' | 'saved' = 'files';
  private activeBatch: string | null = null;
  private routeBatchId: string | null = null;
  private routeFrom: string | null = null;
  private readonly sendingClock = afterNextRender(() => {
    const handle = globalThis.setInterval(() => this.nowMs.set(Date.now()), 60_000);
    this.destroyRef.onDestroy(() => globalThis.clearInterval(handle));
  });
  constructor() {
    effect(() => { this.notificationContext(); this.notifyWhenFinished.set(false); });
    effect(() => { const uid = this.users.user()?.uid;

      if (!uid || uid !== this.activeOwner) this.fileReferences.clear(); });
    effect(() => {
      const batch = this.sends.batch();

      if (!batch || this.busy() || batch.provider === this.provider() && batch.source === this.source()) return;
      // A saved batch owns its destination and source, including copied deep links.
      void this.router.navigate(['/send-activities', batch.provider], { queryParams: { batch: batch.id, source: batch.source }, replaceUrl: true });
    });
    effect(() => {
      const uid = this.users.user()?.uid;
      const state = this.navigationSelection();

      if (!uid) return;
      const ids = state?.['activitySendSelection'];
      untracked(() => this.sends.setSelection(state?.['activitySendOwner'] === uid && Array.isArray(ids) ? ids : []));
    });
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationEnd) this.navigationSelection.set(this.location.getState() as Record<string, unknown>);
    });
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const value = params.get('provider');
      const provider = isActivitySendProvider(value) ? value : null;

      if (provider !== this.provider()) {
        this.selectionChanged.set(false);

        if (this.busy()) this.activeOwner = null;
      }

      this.provider.set(provider);

      if (value && !isActivitySendProvider(value)) void this.router.navigate(['/send-activities'], { replaceUrl: true });
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      this.error.set(null);
      this.showDetails.set(false);
      const source = params.get('source') === 'saved' ? 'saved' : 'files';
      const requested = params.get('batch');
      const id = requested && /^[A-Za-z0-9_-]{1,128}$/.test(requested) ? requested : null;
      const requestedFrom = params.get('from');
      const prefilledFrom = source === 'saved' && !id && requestedFrom && this.sourceOptions.includes(requestedFrom) ? requestedFrom : null;

      // The first-transfer source belongs to its setup and the draft opened by that setup.
      const retainingDraft = !!id && source === this.source()
        && (id === this.routeBatchId || this.busy() && id === this.activeBatch && source === this.activeSource);

      const from = retainingDraft ? this.routeFrom : prefilledFrom;
      const firstTransferChanged = from !== this.routeFrom;

      if (firstTransferChanged) this.savedSources = from ? [from] : [];
      this.routeFrom = from;
      const contextChanged = source !== this.source() || id !== this.routeBatchId || firstTransferChanged;

      if (contextChanged) {
        this.selectionChanged.set(false);
        // The draft-opening navigation is the only context change owned by this action.
        // Fence user navigation even before create returns an active batch.

        if (this.busy() && (source !== this.activeSource || id !== this.activeBatch || firstTransferChanged)) this.activeOwner = null;
      }

      this.routeBatchId = id; this.source.set(source);

      if (id) this.sends.watchBatch(id);
      else this.sends.closeBatch();
    });
    this.destroyRef.onDestroy(() => { this.destroyed = true; this.sends.closeBatch(); });
  }
  async chooseProvider(provider: ActivitySendProvider): Promise<void> {
    if (provider === this.provider()) return;
    await this.changeSetup(() => this.router.navigate(['/send-activities', provider], { queryParams: { source: this.source() }, ...this.selectionNavigation() }));
  }
  async chooseSource(source: 'files' | 'saved'): Promise<void> {
    if (source === this.source()) return;
    await this.changeSetup(() => this.router.navigate([], { relativeTo: this.route, queryParams: { source }, ...this.selectionNavigation() }));
  }
  private async changeSetup(navigate: () => Promise<boolean>): Promise<void> {
    if (this.actionPending()) return;
    const owner = this.users.user()?.uid;
    this.changingSetup.set(true);

    try {
      if (await navigate() && owner && owner === this.users.user()?.uid) {
        this.selectionChanged.set(false); this.error.set(null); this.haptics.selection();
      }
    } catch {
      if (!this.destroyed && owner && owner === this.users.user()?.uid) {
        this.error.set('Could not update sending options. Try again.'); this.haptics.error();
      }
    } finally {
      this.changingSetup.set(false);

      // Material changes its controls before route guards accept navigation.
      if (!this.destroyed) {
        // A native radio click already changed DOM checked properties. Record the
        // optimistic Material value before rollback so Angular rewrites them.
        if (this.destinationControl && this.destinationControl.value !== this.provider()) this.changeDetector.detectChanges();

        if (this.destinationControl) this.destinationControl.value = this.provider();

        if (this.sourceControl) this.sourceControl.value = this.source();
      }
    }
  }
  async openBatch(id: string, provider: ActivitySendProvider): Promise<void> {
    if (this.actionPending()) return;

    if (await this.router.navigate(['/send-activities', provider], { queryParams: { batch: id, source: this.sends.recent().find(batch => batch.id === id)?.source || 'files' } })) { this.selectionChanged.set(false); this.haptics.selection(); }
  }
  async newDraft(): Promise<void> {
    if (this.actionPending()) return;

    if (await this.router.navigate([], { relativeTo: this.route, queryParams: { source: this.source() }, ...this.selectionNavigation() })) { this.selectionChanged.set(false); this.haptics.selection(); }
  }
  private async ensureDraft(): Promise<string> {
    this.assertActive();

    if (!this.canEditSelection()) throw new Error('This send is still loading or unavailable. Reopen it or start a new send.');
    const current = this.sends.batch();

    if (current?.state === 'draft') {
      if (current.stopped || current.expiresAt && current.expiresAt <= Date.now()) throw new Error('The sending window closed. Start a new send.');
      this.activeBatch = current.id;

      return current.id;
    }

    const provider = this.provider();

    if (!provider) throw new Error('Choose a destination first.');
    const id = this.browser.createRandomUUID();

    if (!id) throw new Error('This browser cannot create a safe send reference. Please update your browser.');
    await this.command({ version: 1, action: 'create', batchId: id, provider, source: this.source() });
    this.assertActive(); this.activeBatch = id;
    const opened = await this.router.navigate([], { relativeTo: this.route, queryParams: { batch: id, source: this.source() }, replaceUrl: true, ...this.selectionNavigation() });
    this.assertActive();

    if (!opened) throw new Error('This draft could not be opened. Reopen it from Recent sends before preparing activities.');

    return id;
  }
  preventDrop(event: DragEvent): void { event.preventDefault(); }
  async addFiles(event: Event | DragEvent): Promise<void> {
    event.preventDefault();

    if (!this.users.hasProAccessSignal()) { this.error.set('Sending activities requires Pro.');

      return; }

    if (this.actionPending()) { this.error.set(this.changingSetup() ? 'Wait for sending options to finish updating before adding files.' : 'Wait for file preparation to finish before adding more files.');

      return; }

    const files = Array.from((event as DragEvent).dataTransfer?.files || (event.target as HTMLInputElement)?.files || []);

    if (!files.length) return;
    await this.run(async () => {
      if (files.length > ACTIVITY_SEND_LIMITS.files || files.some(file => file.size > ACTIVITY_SEND_LIMITS.fileBytes || !/\.fit(?:\.gz)?$/i.test(file.name))) throw new Error('Choose up to 50 FIT or FIT.gz files, each up to 20 MiB.');
      const id = await this.ensureDraft();

      for (const file of files) {
        this.assertActive();
        const rowId = this.fileReferences.get(file) || this.browser.createRandomUUID()!; this.fileReferences.set(file, rowId);
        this.transfer.set({ name: file.name, progress: 0 });
        await this.sends.upload(id, rowId, file, progress => { if (this.isActive()) this.transfer.set({ name: file.name, progress }); }, this.activeOwner!);
      }

      this.assertActive();
      await this.command({ version: 1, action: 'prepare', batchId: id });
    });
    this.transfer.set(null);

    if ('value' in (event.target || {})) (event.target as HTMLInputElement).value = '';
  }
  changeSavedSources(sources: string[]): void {
    if (JSON.stringify([...sources].sort()) === JSON.stringify([...this.savedSources].sort())) return;
    this.savedSources = sources; this.haptics.selection(); this.invalidateSaved();
  }
  private selectionNavigation(): { state?: Record<string, unknown> } {
    return this.sends.selection().length ? { state: { activitySendOwner: this.users.user()?.uid, activitySendSelection: this.sends.selection() } } : {};
  }
  clearSelection(): void {
    if (this.actionPending() || !this.sends.selection().length) return;
    this.sends.setSelection([]);
    // Remove the table selection from this history entry as well as the live view.
    const state = { ...this.location.getState() as Record<string, unknown>, activitySendSelection: [] };
    this.navigationSelection.set(state);
    this.location.replaceState(this.location.path(true), '', state);
    this.haptics.selection(); this.invalidateSaved();
  }
  invalidateSaved(): void {
    const batch = this.sends.batch();

    if (batch?.source === 'saved' && !batch.savedSelectionReady && !batch.total) return;
    this.selectionChanged.set(true);

    if (batch) this.error.set('Sources or dates changed. Start a new draft to review this selection.');
  }
  async previewSaved(): Promise<void> {
    await this.run(async () => {
      if (this.selectionChanged()) { this.sends.closeBatch(); this.selectionChanged.set(false); }

      const ids = this.sends.selection();

      if (!ids.length && (!dayjs(this.startDate).isValid() || !dayjs(this.endDate).isValid() || dayjs(this.startDate).isAfter(dayjs(this.endDate)))) throw new Error('Choose valid From and To dates before previewing saved activities.');
      const id = await this.ensureDraft(); let cursor: string | undefined;

      do {
        this.assertActive();
        const result = await this.command({ version: 1, action: 'prepare', batchId: id, ...(ids.length ? { eventIds: ids } : { startDate: dayjs(this.startDate).startOf('day').toISOString(), endDate: dayjs(this.endDate).endOf('day').toISOString() }), ...(!ids.length && this.savedSources.length ? { sources: this.savedSources } : {}), ...(cursor ? { cursor } : {}) });
        this.assertActive();
        cursor = result.nextCursor || undefined;
      } while (cursor);
    });
  }
  async reviewFiles(): Promise<void> {
    const batch = this.sends.batch();

    if (batch?.state !== 'draft' || this.sendingClosed()) return;
    await this.run(async () => {
      let nextCursor: string | null | undefined;

      do {
        this.assertActive();
        const result = await this.command({ version: 1, action: 'prepare', batchId: batch.id });
        this.assertActive(); nextCursor = result.nextCursor;
      } while (batch.source === 'saved' && nextCursor);
    });
  }
  async confirm(): Promise<void> {
    this.nowMs.set(Date.now());

    if (!this.canConfirm()) return;
    const batch = this.sends.batch()!;
    const context = this.notificationContext();
    const notify = this.notifyWhenFinished();
    await this.run(async () => {
      const notification = notify ? await this.push.deliveryNotificationTarget(this.activeOwner!) : undefined;
      this.assertActive();

      if (context !== this.notificationContext() || notify && !this.push.canNotifyDelivery()) throw new Error('Notification or sending settings changed. Review this send again.');

      return this.command({ version: 1, action: 'confirm', batchId: batch.id, revision: batch.revision, ...(notification ? { notification } : {}) });
    });
  }
  chooseNotification(checked: boolean): void {
    if (this.busy() || checked && !this.push.canNotifyDelivery() || checked === this.notifyWhenFinished()) return;
    this.notifyWhenFinished.set(checked); this.haptics.selection();
  }
  async enableNotifications(): Promise<void> {
    if (!this.push.canEnable()) return;
    await this.run(() => this.push.enable());
  }
  async enableDeliveryCategory(): Promise<void> {
    if (!this.notificationPreferences.canEdit() || this.deliveryCategoryEnabled()) return;
    await this.run(() => this.notificationPreferences.setEnabled('activity_delivery', true));
  }
  refreshDeliverySummary(): void {
    if (this.sends.loadingSummary()) return;
    this.haptics.selection(); this.sends.refreshSummary();
  }
  async rowAction(row: ActivitySendRow, action: 'remove' | 'check' | 'retry'): Promise<void> {
    this.nowMs.set(Date.now());

    if (action === 'retry' && !this.canRetry()) return;
    const batch = this.sends.batch();

    if (!batch) return;
    await this.run(() => this.command({ version: 1, action, batchId: batch.id, rowId: row.id }));
  }
  async stop(): Promise<void> {
    const batch = this.sends.batch();

    if (batch) await this.run(() => this.command({ version: 1, action: 'stop', batchId: batch.id }));
  }
  toggleDetails(): void { this.showDetails.update(value => !value); this.haptics.selection(); }
  private async command(request: ActivitySendCommand): Promise<ActivitySendCommandResult> {
    this.assertActive();

    try { return await this.sends.command(request, this.activeOwner!); }
    catch (error) {
      const code = (error as { code?: unknown } | null)?.code;

      if (request.action === 'prepare' && this.activeSource === 'saved'
        && (code === 'deadline-exceeded' || code === 'functions/deadline-exceeded' || error instanceof Error && error.message === 'deadline-exceeded')) {
        throw new Error('Preview timed out. Previewing does not send activities. Choose Continue saved-activity preview to resume.');
      }

      // A timed-out confirmation may have committed. Never claim it sent nothing or retry it here.
      throw error;
    }
  }
  private isActive(): boolean {
    return !this.destroyed && !!this.activeOwner && this.users.user()?.uid === this.activeOwner
      && this.provider() === this.activeProvider && this.source() === this.activeSource
      && (!this.sends.batch() || !this.activeBatch || this.sends.batch()!.id === this.activeBatch);
  }
  private assertActive(): void { if (!this.isActive()) throw new Error('This sending view or signed-in account changed. Reopen your draft to continue.'); }
  private async run(action: () => Promise<unknown>): Promise<void> {
    if (this.actionPending() || !this.users.user()?.uid) return;
    this.activeOwner = this.users.user()!.uid; this.activeProvider = this.provider(); this.activeSource = this.source(); this.activeBatch = this.sends.batch()?.id || null;
    this.busy.set(true); this.error.set(null); this.haptics.selection();

    try { const accepted = await action();

      if (accepted !== false && this.isActive()) this.haptics.success(); }
    catch (error) { if (this.isActive()) { this.error.set(error instanceof Error ? error.message : 'Could not complete this action.'); this.haptics.error(); } }
    finally { this.busy.set(false); }
  }
}
