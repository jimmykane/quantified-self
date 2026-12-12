import { isPlatformBrowser } from '@angular/common';
import { PLATFORM_ID, inject } from '@angular/core';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import { AndroidEmailLinkService } from '../authentication/android-email-link.service';
import { AndroidProviderReturnService } from '../authentication/android-provider-return.service';
import { AndroidActivityShareService } from '../services/android-activity-share.service';
import { AndroidNotificationService } from '../services/android-notification.service';

export function prepareAndroidActivityShare(): Promise<void> | undefined {
  if (!isAndroidBeta || !isPlatformBrowser(inject(PLATFORM_ID))) return;
  // Hosted Android bootstrap has already verified App Check and restored Auth.
  return inject(AndroidActivityShareService).prepareInitialUrl().catch(() => undefined);
}

export function prepareAndroidShellListeners(): (() => void) | undefined {
  if (!isAndroidBeta || !isPlatformBrowser(inject(PLATFORM_ID))) return;

  inject(AndroidNotificationService);
  const emailLinks = inject(AndroidEmailLinkService);
  const providerReturns = inject(AndroidProviderReturnService);
  const activityShares = inject(AndroidActivityShareService);
  return () => {
    void emailLinks.start().catch(() => undefined);
    void providerReturns.start().catch(() => undefined);
    void activityShares.startWatching().catch(() => undefined);
  };
}
