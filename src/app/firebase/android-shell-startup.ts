import { inject, type ValueProvider } from '@angular/core';
import { AndroidEmailLinkService } from '../authentication/android-email-link.service';
import { AndroidProviderReturnService } from '../authentication/android-provider-return.service';
import { ANDROID_SHELL_STARTUP } from '../helpers/android-startup-screen';
import { AndroidActivityShareService } from '../services/android-activity-share.service';
import { AndroidNotificationService } from '../services/android-notification.service';

export const androidShellStartupProvider: ValueProvider = {
  provide: ANDROID_SHELL_STARTUP,
  useValue: () => {
    inject(AndroidNotificationService);
    const emailLinks = inject(AndroidEmailLinkService);
    const providerReturns = inject(AndroidProviderReturnService);
    const activityShares = inject(AndroidActivityShareService);

    return () => {
      void emailLinks.start().catch(() => undefined);
      void providerReturns.start().catch(() => undefined);
      void activityShares.startWatching().catch(() => undefined);
    };
  },
};
