import { Component, inject, Input, signal, SimpleChanges } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  SERVICE_CONNECTION_STATES,
  isDisconnectPendingServiceConnection,
  isReconnectRequiredServiceConnection,
} from '@shared/service-connection';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppFileService } from '../../../services/app.file.service';
import { AppFunctionsService } from '../../../services/app.functions.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppWindowService } from '../../../services/app.window.service';
import { ServicesAbstractComponentDirective } from '../services-abstract-component.directive';

interface WahooConnectionAccountResponse {
  providerUserId: string | null;
}

@Component({
  selector: 'app-services-wahoo',
  templateUrl: './services.wahoo.component.html',
  styleUrls: ['../services-abstract-component.directive.scss'],
  standalone: false,
})
export class ServicesWahooComponent extends ServicesAbstractComponentDirective {
  public serviceName = ServiceNames.WahooAPI;
  public readonly wahooAccountId = signal<string | null>(null);
  public readonly isLoadingWahooAccountId = signal(false);
  public activeActivitySyncDestination: 'suunto' | 'coros' = 'suunto';
  @Input() initialActivitySyncDestination: 'suunto' | 'wahoo' | 'coros' | null = null;

  private readonly functionsService = inject(AppFunctionsService);
  private wahooAccountIdHydrationAttempted = false;

  constructor(
    protected http: HttpClient,
    protected fileService: AppFileService,
    protected eventService: AppEventService,
    protected authService: AppAuthService,
    protected userService: AppUserService,
    protected route: ActivatedRoute,
    protected windowService: AppWindowService,
    protected snackBar: MatSnackBar,
  ) {
    super(http, fileService, eventService, authService, userService, route, windowService, snackBar);
  }

  override async ngOnChanges(changes?: SimpleChanges): Promise<void> {
    const destination = this.initialActivitySyncDestination;

    if ((!this.inPanel || changes?.initialActivitySyncDestination) && (destination === 'suunto' || destination === 'coros')) {
      this.activeActivitySyncDestination = destination;
    }
    await super.ngOnChanges();
  }

  isConnectedToService(): boolean {
    return !this.isDisconnectPending
      && !this.isReconnectRequired
      && (this.forceConnected || this.serviceMeta?.connectionState === SERVICE_CONNECTION_STATES.Connected);
  }

  get isReconnectRequired(): boolean {
    return isReconnectRequiredServiceConnection(this.serviceMeta);
  }

  get isDisconnectPending(): boolean {
    return isDisconnectPendingServiceConnection(this.serviceMeta);
  }

  get connectionDescription(): string {
    return this.isReconnectRequired
      ? 'Reconnect Wahoo to resume history imports, planned-workout delivery, activity sync, and route delivery.'
      : this.isDisconnectPending
      ? 'Disconnect is pending while Wahoo finishes deauthorization. Imports are paused.'
      : 'Imports Wahoo-recorded activities and can send compatible planned workouts, FIT activities, and GPX or FIT routes to Wahoo.';
  }

  get shouldShowConnectAction(): boolean {
    const renewAccess = this.inPanel && this.showConnectionSummary && this.hasProAccess;

    return !this.isDisconnectPending && (renewAccess || this.reconnectRequested || !this.isConnectedToService() || this.isReconnectRequired);
  }

  get connectButtonLabel(): string {
    return this.reconnectRequested || this.isConnectedToService() || this.isReconnectRequired ? 'Reconnect' : 'Connect';
  }

  protected override onServiceDataChanged(): void {
    const providerUserId = `${this.serviceMeta?.providerUserId || ''}`.trim();
    if (!this.isConnectedToService() && !this.isReconnectRequired) {
      this.wahooAccountId.set(null);
      this.isLoadingWahooAccountId.set(false);
      this.wahooAccountIdHydrationAttempted = false;
      return;
    }

    if (providerUserId) {
      this.wahooAccountId.set(providerUserId);
      this.isLoadingWahooAccountId.set(false);
      return;
    }

    if (this.wahooAccountIdHydrationAttempted) {
      return;
    }

    this.wahooAccountIdHydrationAttempted = true;
    this.isLoadingWahooAccountId.set(true);
    void this.hydrateWahooAccountId();
  }

  buildRedirectURIFromServiceToken(token: { redirect_uri: string }): string {
    return token.redirect_uri;
  }

  async requestAndSetToken(params = this.route.snapshot.queryParamMap) {
    const { state, code } = this.getOAuthCallbackParameters(params);
    return this.userService.requestAndSetCurrentUserWahooAPIAccessToken(state, code);
  }

  private async hydrateWahooAccountId(): Promise<void> {
    try {
      const response = await this.functionsService.call<void, WahooConnectionAccountResponse>(
        'getWahooAPIConnectionAccount',
      );
      const providerUserId = `${response.data?.providerUserId || ''}`.trim();
      if (providerUserId) {
        this.wahooAccountId.set(providerUserId);
      }
    } catch (error) {
      this.logger.error('Could not load the Wahoo account ID.', error);
    } finally {
      this.isLoadingWahooAccountId.set(false);
    }
  }
}
