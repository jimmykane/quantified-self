import { Component } from '@angular/core';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { isAndroidBeta } from '../../../../environments/android-beta-profile';
import { googleHealthConnectionUnavailableMessage } from '../../../helpers/google-health-connection.helper';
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
  public readonly webAuthorizationAvailable = !isAndroidBeta;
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

    if (!this.hasProAccess) {
      return this.isConnectedToService() || this.isReconnectRequired
        ? 'Workout imports are paused. A Pro plan is required to resume imports.'
        : 'A Pro plan is required to import workouts from Google Health.';
    }

    return 'QS reads activity and location data in the background. Recordings stay private. QS can import valid timed workout summaries.';
  }

  get connectionUnavailableMessage(): string | null {
    return googleHealthConnectionUnavailableMessage(this.user?.uid, this.webAuthorizationAvailable);
  }

  get canShowConnectionAction(): boolean {
    return this.connectionUnavailableMessage === null;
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
    if (!this.webAuthorizationAvailable) throw new Error('Google Health connections require a web browser.');

    const { state, code } = this.getOAuthCallbackParameters(params);

    return this.userService.requestAndSetCurrentUserGoogleHealthAPIAccessToken(state, code);
  }
}
