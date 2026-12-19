import { Component } from '@angular/core';
import { GOOGLE_HEALTH_IMPORT_ENABLED, GOOGLE_HEALTH_OAUTH_ENABLED } from '@shared/google-health';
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
