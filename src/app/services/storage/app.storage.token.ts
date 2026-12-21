import { isPlatformBrowser } from '@angular/common';
import { inject, InjectionToken, PLATFORM_ID, type FactoryProvider } from '@angular/core';
import { MemoryStorage } from './memory.storage';

export const APP_STORAGE = new InjectionToken<Storage>('APP_STORAGE');

export const APP_STORAGE_PROVIDER: FactoryProvider = {
  provide: APP_STORAGE,
  useFactory: (): Storage => {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return new MemoryStorage();

    try {
      return window.localStorage ?? new MemoryStorage();
    } catch {
      // Some browsers deny access to the storage object itself.
      return new MemoryStorage();
    }
  },
};
