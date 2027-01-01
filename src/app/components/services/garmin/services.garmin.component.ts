import { Component, Input, output, SimpleChanges } from '@angular/core';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { HttpClient } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute } from '@angular/router';
import { AppFileService } from '../../../services/app.file.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppWindowService } from '../../../services/app.window.service';
import { AppDeepLinkService } from '../../../services/app.deeplink.service';
import { ServicesAbstractComponentDirective } from '../services-abstract-component.directive';
import { GARMIN_REQUIRED_PERMISSIONS } from '../../../../../functions/src/garmin/constants';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { isActivitySyncRouteUIDAllowlisted } from '@shared/activity-sync-rollout';
import { Subscription } from 'rxjs';
import { GARMIN_PERMISSION_DETAILS } from '../../../helpers/garmin-permissions.helper';
import {
  buildSuuntoServiceConnectionViewModel,
  SuuntoServiceConnectionViewModel,
} from '../../../helpers/suunto-service-connection.helper';
import { GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS } from '@shared/sleep-backfill';
import {
  GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS,
  getGarminProviderUserIdFromTokenLike,
  getGarminPermissionsFromTokenLike,
  hasConnectedGarminToken,
  selectPreferredGarminTokenLike,
} from '@shared/garmin-service-token';
import {
  isDisconnectPendingServiceConnection,
  isReconnectRequiredServiceConnection,
} from '@shared/service-connection';

export type GarminPermissionReview = 'activities' | 'sleep' | 'routes';

const GARMIN_ACTIVITY_HISTORY_REQUIRED_PERMISSIONS = ['HISTORICAL_DATA_EXPORT', 'ACTIVITY_EXPORT'] as const;

@Component({
  selector: 'app-services-garmin',
  templateUrl: './services.garmin.component.html',
  styleUrls: ['../services-abstract-component.directive.scss', './services.garmin.component.css'],
  standalone: false
})
export class ServicesGarminComponent extends ServicesAbstractComponentDirective {

  public serviceName: ServiceNames = ServiceNames.GarminAPI;

  public readonly permissionLabels = Object.fromEntries(GARMIN_PERMISSION_DETAILS.map(permission => [permission.id, permission.label]));
  public readonly permissionExplanations = Object.fromEntries(GARMIN_PERMISSION_DETAILS.map(permission => [permission.id, permission.description]));

  public readonly garminToSuuntoRouteID = ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp;
  public isSavingSyncRoute = false;
  @Input() initialActivitySyncDestination: 'suunto' | 'wahoo' | 'coros' | null = null;

  @Input() permissionReview: GarminPermissionReview | null = null;
  readonly reviewHistoryPermissions = output<'activities' | 'sleep'>();

  private suuntoConnectionSubscription: Subscription | null = null;
  public suuntoConnectionView: SuuntoServiceConnectionViewModel = buildSuuntoServiceConnectionViewModel({
    hasToken: false,
    serviceMeta: null,
  });

  constructor(protected http: HttpClient,
    protected fileService: AppFileService,
    protected eventService: AppEventService,
    protected authService: AppAuthService,
    protected userService: AppUserService,
    protected route: ActivatedRoute,
    protected windowService: AppWindowService,
    protected deepLinkService: AppDeepLinkService,
    protected snackBar: MatSnackBar) {
    super(http, fileService, eventService, authService, userService, route, windowService, snackBar);
  }

  async requestAndSetToken(params = this.route.snapshot.queryParamMap) {
    const { state, code } = this.getOAuthCallbackParameters(params);

    return this.userService.requestAndSetCurrentUserGarminAPIAccessToken(state, code);
  }

  isConnectedToService(): boolean {
    return !this.isDisconnectPending && (hasConnectedGarminToken(this.garminTokens) || this.forceConnected);
  }

  get isReconnectRequired(): boolean {
    return isReconnectRequiredServiceConnection(this.serviceMeta);
  }

  get isDisconnectPending(): boolean {
    return isDisconnectPendingServiceConnection(this.serviceMeta);
  }

  get isDisconnectManualReviewRequired(): boolean {
    return this.isDisconnectPending && this.serviceMeta?.disconnectManualReviewRequired === true;
  }

  protected override get canConnectWithoutProAccess(): boolean {
    return this.isDisconnectManualReviewRequired;
  }

  get shouldShowConnectAction(): boolean {
    if (this.isLoading || this.connectionReadError) return false;

    return (this.reconnectRequested || !this.isConnectedToService() || this.isReconnectRequired || this.isDisconnectManualReviewRequired)
      && (!this.isDisconnectPending || this.isDisconnectManualReviewRequired);
  }

  get connectButtonLabel(): string {
    return this.reconnectRequested || this.isConnectedToService() || this.isReconnectRequired || this.isDisconnectManualReviewRequired ? 'Reconnect' : 'Connect';
  }

  get connectionDescription(): string {
    return this.isDisconnectManualReviewRequired
      ? 'Garmin disconnect retries have stopped. Reconnect Garmin to refresh this connection, or contact support if the old connection still appears in Garmin Connect.'
      : this.isDisconnectPending
      ? 'Disconnect is pending while Garmin finishes deauthorization. Sync and imports are paused for this connection.'
      : this.isReconnectRequired
      ? 'Reconnect Garmin to resume history imports, sending routes to Garmin, and automatic activity sync to Suunto.'
      : 'Required for activity and Sleep history, supported Garmin Health summaries, sending routes to Garmin, and automatic activity sync to Suunto.';
  }

  buildRedirectURIFromServiceToken(token: { redirect_uri: string }): string {
    return token.redirect_uri;
  }

  get garminUserID(): string | undefined {
    const token = this.preferredGarminToken;
    const userID = `${token?.providerUserId || token?.userID || ''}`.trim();

    return userID || undefined;
  }

  get routeSendGarminUserID(): string | undefined {
    const token = this.preferredGarminRouteSendToken;
    const userID = `${token?.providerUserId || token?.userID || ''}`.trim();

    return userID || undefined;
  }

  get connectedAt(): string | number | Date | null {
    const value = this.preferredGarminToken?.connectedAtMs ?? this.preferredGarminToken?.dateCreated;

    return typeof value === 'string' || typeof value === 'number' || value instanceof Date ? value : null;
  }

  get routeSendConnectedAt(): string | number | Date | null {
    const value = this.preferredGarminRouteSendToken?.connectedAtMs
      ?? this.preferredGarminRouteSendToken?.dateCreated;

    return typeof value === 'string' || typeof value === 'number' || value instanceof Date ? value : null;
  }

  get isRouteSendAccountDifferentFromConnectedAccount(): boolean {
    return !!this.routeSendGarminUserID
      && !!this.garminUserID
      && this.routeSendGarminUserID !== this.garminUserID;
  }

  get permissionsLastChangedAt(): number | undefined {
    const timestamps = this.permissionLoadedTokens
      .map(token => {
        const projectedTimestampMs = Number(token.permissionsUpdatedAtMs);

        if (Number.isFinite(projectedTimestampMs)) return projectedTimestampMs;
        const legacyTimestampSeconds = Number(token.permissionsLastChangedAt);

        return Number.isFinite(legacyTimestampSeconds) ? legacyTimestampSeconds * 1000 : Number.NaN;
      })
      .filter(timestamp => Number.isFinite(timestamp));

    return timestamps.length ? Math.max(...timestamps) : undefined;
  }

  get missingPermissions(): string[] {
    const tokens = this.permissionLoadedTokens;

    if (!tokens.length) {
      return [];
    }

    const missingPermissions = new Set<string>();

    if (!this.hasTokenWithPermissions(GARMIN_ACTIVITY_HISTORY_REQUIRED_PERMISSIONS)) {
      this.bestMissingPermissionsFor(GARMIN_ACTIVITY_HISTORY_REQUIRED_PERMISSIONS)
        .forEach(permission => missingPermissions.add(permission));
    }

    if (!this.hasTokenWithPermissions(GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS)) {
      this.bestMissingPermissionsFor(GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS)
        .forEach(permission => missingPermissions.add(permission));
    }

    return GARMIN_REQUIRED_PERMISSIONS.filter(permission => missingPermissions.has(permission));
  }

  get hasPermissionsLoaded(): boolean {
    return this.permissionLoadedTokens.length > 0;
  }

  get isHistoryImportLoading(): boolean {
    return this.isLoading;
  }

  get hasGarminCourseImportPermission(): boolean {
    return this.hasTokenWithPermissions(GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS);
  }

  get hasGarminActivityExportPermission(): boolean {
    return this.hasTokenWithPermissions(['ACTIVITY_EXPORT']);
  }

  get missingActivityExport(): boolean {
    return this.hasPermissionsLoaded && !this.hasGarminActivityExportPermission;
  }

  get permissionReviewNotice(): string | null {
    if (!this.permissionReview || this.isLoading || !this.isConnectedToService()) return null;

    if (!this.hasPermissionsLoaded) return 'Garmin hasn’t reported permissions for this connection yet. Check access in Garmin Connect.';

    if (this.permissionReview === 'routes') {
      return this.hasGarminCourseImportPermission ? null : 'Allow Course Import to send routes to Garmin.';
    }

    const sleep = this.permissionReview === 'sleep';
    const required = sleep ? GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS : GARMIN_ACTIVITY_HISTORY_REQUIRED_PERMISSIONS;
    const missing = this.bestMissingPermissionsFor(required).map(id => this.getPermissionLabel(id));

    if (!missing.length) return null;

    const purpose = sleep ? 'import sleep history' : 'import past activities';
    const account = this.garminTokens.length > 1 ? ' on the same Garmin account' : '';

    return `Allow ${missing.join(' and ')}${account} to ${purpose}.`;
  }

  get activityImportNotice(): string | null {
    if (!this.hasPermissionsLoaded) {
      return 'Garmin hasn’t reported your permissions yet. You can check them in Garmin Connect.';
    }

    if (!this.hasGarminActivityExportPermission) {
      return 'To import workouts, allow Activity Sync for Quantified Self in Garmin Connect.';
    }

    if (this.importRecentHistory && !this.hasTokenWithPermissions(GARMIN_ACTIVITY_HISTORY_REQUIRED_PERMISSIONS)) {
      return 'New workouts can sync. To import past workouts, allow History Importer on the same Garmin account as Activity Sync.';
    }

    return null;
  }

  getPermissionLabel(permission: string): string {
    return this.permissionLabels[permission] || permission;
  }

  getPermissionExplanation(permission: string): string {
    return this.permissionExplanations[permission] || '';
  }

  /**
   * Attempts to open Garmin Connect mobile app, falls back to web
   */
  openGarminConnectApp(): void {
    if (!this.user || this.isLoading || this.isConnecting || this.isDisconnecting || this.isDisconnectPending) return;
    this.hapticsService.selection();
    this.deepLinkService.openGarminConnectApp(this.inPanel);
  }

  override async ngOnChanges(changes?: SimpleChanges) {
    // Changing the review hint must not restart the account subscription or replay a callback.
    if (changes?.permissionReview && Object.keys(changes).length === 1) return;
    const destination = this.initialActivitySyncDestination;

    if ((!this.inPanel || changes?.initialActivitySyncDestination) && destination) {
      this.activeActivitySyncDestination = destination;
    }

    await super.ngOnChanges();

    if (this.connectionViewDestroyed) return;
    this.watchSuuntoConnectionState();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
    this.suuntoConnectionSubscription?.unsubscribe();
    this.suuntoConnectionSubscription = null;
  }

  private watchSuuntoConnectionState(): void {
    this.suuntoConnectionSubscription?.unsubscribe();
    this.suuntoConnectionSubscription = null;

    if (!this.user) {
      this.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({
        hasToken: false,
        serviceMeta: null,
      });

      return;
    }

    this.suuntoConnectionSubscription = this.userService.watchSuuntoServiceConnectionView(this.user).subscribe((connectionView) => {
      this.suuntoConnectionView = connectionView;
    });
  }

  get isSuuntoConnected(): boolean {
    return this.suuntoConnectionView.connected && !this.suuntoConnectionView.reconnectRequired;
  }

  get isSuuntoReconnectRequired(): boolean {
    return this.suuntoConnectionView.reconnectRequired;
  }

  get isGarminToSuuntoRouteEnabled(): boolean {
    return this.user?.settings?.serviceSyncSettings?.activitySyncRoutes?.[this.garminToSuuntoRouteID]?.enabled === true;
  }

  get isGarminToSuuntoRouteAvailableForUser(): boolean {
    const userID = `${this.user?.uid || ''}`.trim();

    return isActivitySyncRouteUIDAllowlisted(this.garminToSuuntoRouteID, userID);
  }

  private get garminTokens(): Array<Record<string, unknown>> {
    return Array.isArray(this.serviceTokens)
      ? this.serviceTokens as unknown as Array<Record<string, unknown>>
      : [];
  }

  private get permissionLoadedTokens(): Array<Record<string, unknown> & { permissions: unknown[] }> {
    return this.garminTokens
      .filter((token): token is Record<string, unknown> & { permissions: unknown[] } => (
        Array.isArray(token.permissions)
        && token.permissions.every(permission => typeof permission === 'string' && permission.trim().length > 0)
        && !!getGarminProviderUserIdFromTokenLike(token)
      ));
  }

  private get preferredGarminToken(): Record<string, unknown> | null {
    return this.bestPermissionLoadedToken
      || this.garminTokens.find(token => !!getGarminProviderUserIdFromTokenLike(token))
      || null;
  }

  private get bestPermissionLoadedToken(): Record<string, unknown> | null {
    return [...this.permissionLoadedTokens]
      .sort((left, right) => this.missingPermissionsForToken(left, GARMIN_REQUIRED_PERMISSIONS).length - this.missingPermissionsForToken(right, GARMIN_REQUIRED_PERMISSIONS).length)[0]
      || null;
  }

  private get preferredGarminRouteSendToken(): Record<string, unknown> | null {
    return selectPreferredGarminTokenLike(this.permissionLoadedTokens, GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS);
  }

  private hasTokenWithPermissions(requiredPermissions: readonly string[]): boolean {
    return this.permissionLoadedTokens
      .some(token => this.missingPermissionsForToken(token, requiredPermissions).length === 0);
  }

  private bestMissingPermissionsFor(requiredPermissions: readonly string[]): string[] {
    return this.permissionLoadedTokens
      .map(token => this.missingPermissionsForToken(token, requiredPermissions))
      .sort((left, right) => left.length - right.length)[0] || [...requiredPermissions];
  }

  private missingPermissionsForToken(token: { permissions: unknown[] }, requiredPermissions: readonly string[]): string[] {
    const permissionSet = new Set(getGarminPermissionsFromTokenLike(token));

    return requiredPermissions.filter(permission => !permissionSet.has(permission));
  }

  async onGarminToSuuntoRouteToggle(enabled: boolean): Promise<void> {
    if (!this.user || this.isSavingSyncRoute) {
      return;
    }

    if (!this.isGarminToSuuntoRouteAvailableForUser) {
      this.snackBar.open('Activity sync is not available for this account.', undefined, { duration: 4000 });

      return;
    }

    if (enabled && this.isSuuntoReconnectRequired) {
      this.snackBar.open('Reconnect Suunto before turning on automatic activity sync.', undefined, { duration: 4000 });

      return;
    }

    if (enabled && (!this.isConnectedToService() || !this.isSuuntoConnected)) {
      this.snackBar.open('Connect Garmin and Suunto before turning on automatic activity sync.', undefined, { duration: 4000 });

      return;
    }

    if (enabled && this.missingActivityExport) return;

    this.isSavingSyncRoute = true;

    try {
      await this.userService.updateActivitySyncRouteSettings(this.user, {
        [this.garminToSuuntoRouteID]: enabled,
      });

      this.analyticsService.logActivitySyncRouteToggle(this.garminToSuuntoRouteID, enabled);
      this.snackBar.open(enabled ? 'New Garmin activities will be sent to Suunto automatically.' : 'Automatic Garmin activity sync to Suunto is off.', undefined, { duration: 3000 });
    } catch (error: any) {
      this.logger.error(error);
      this.snackBar.open('Could not update automatic activity sync.', undefined, { duration: 5000 });
    } finally {
      this.isSavingSyncRoute = false;
    }
  }

}
