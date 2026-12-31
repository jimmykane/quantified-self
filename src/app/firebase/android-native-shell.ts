import { isPlatformBrowser } from '@angular/common';
import { PLATFORM_ID, inject } from '@angular/core';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import { AndroidActivityShareService } from '../services/android-activity-share.service';

export function prepareAndroidActivityShare(): Promise<void> | undefined {
  if (!isAndroidBeta || !isPlatformBrowser(inject(PLATFORM_ID))) return;

  // Hosted Android bootstrap has already verified App Check and restored Auth.
  return inject(AndroidActivityShareService).prepareInitialUrl().catch(() => undefined);
}
