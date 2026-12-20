import { Component } from '@angular/core';
import { GOOGLE_HEALTH_IMPORT_ENABLED, GOOGLE_HEALTH_OAUTH_ENABLED, GOOGLE_HEALTH_WEBHOOK_ENABLED } from '@shared/google-health';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  SERVICE_CONNECTION_STATES,
  isDisconnectPendingServiceConnection,
  isReconnectRequiredServiceConnection,
} from '@shared/service-connection';
import { ServicesAbstractComponentDirective } from '../services-abstract-component.directive';

@Component({
  selector: 'app-services-google-health',
  templateUrl: './services.google-health.component.html',
  styleUrls: ['../services-abstract-component.directive.scss'],
  standalone: false,
})
export class ServicesGoogleHealthComponent extends ServicesAbstractComponentDirective {
  public serviceName = ServiceNames.GoogleHealthAPI;
  public readonly enabled = GOOGLE_HEALTH_OAUTH_ENABLED;
  public readonly importsEnabled = GOOGLE_HEALTH_OAUTH_ENABLED && GOOGLE_HEALTH_IMPORT_ENABLED;
  public readonly liveEnabled = GOOGLE_HEALTH_IMPORT_ENABLED && GOOGLE_HEALTH_WEBHOOK_ENABLED;
  private connectionGeneration: string | null = null;

  protected override onServiceDataChanged(): void {
    const generation = this.serviceMeta?.connectionStateGeneration ?? null;

    if (generation === this.connectionGeneration) return;

    // Honor an explicit reconnect link on first load, then retire it with that connection.
    if (this.connectionGeneration !== null || !this.serviceMeta?.connectionState) this.reconnectRequested = false;

    this.connectionGeneration = generation;
    this.forceConnected = false;
    this.importRecentHistory = false;
  }

  get connectionDescription(): string {
    if (this.isDisconnectPending) {
      return this.serviceMeta?.disconnectManualReviewRequired
        ? 'Automatic disconnect retries have stopped. Imports are paused. Contact support to finish disconnecting Google Health.'
        : 'QS is retrying your disconnect request. Imports are paused.';
    }

    if (!this.enabled && !(this.liveEnabled && this.isConnectedToService())) return 'New Google Health connections are currently disabled.';

    if (!this.importsEnabled && !this.liveEnabled) return 'QS can read activity and location data in the background. Workout imports are off.';

    if (!this.hasProAccess) {
      return this.isConnectedToService() || this.isReconnectRequired
        ? 'Workout imports are paused. A Pro plan is required to resume imports.'
        : 'A Pro plan is required to import workouts from Google Health.';
    }

    return 'QS reads activity and location data in the background. Recordings stay private. QS skips workouts with only a summary.';
  }

  get connectButtonLabel(): string {
    if (this.isConnecting) return 'Connecting…';

    if (!this.hasProAccess) return 'View Pro plans';

    return this.isReconnectRequired || this.isConnectedToService() ? 'Reconnect' : 'Connect';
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

  buildRedirectURIFromServiceToken(token: { redirect_uri: string }): string {
    return token.redirect_uri;
  }

  async requestAndSetToken(params = this.route.snapshot.queryParamMap) {
    const { state, code } = this.getOAuthCallbackParameters(params);

    return this.userService.requestAndSetCurrentUserGoogleHealthAPIAccessToken(state, code);
  }
}
