import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { APP_STORAGE, APP_STORAGE_PROVIDER } from './app.storage.token';
import { MemoryStorage } from './memory.storage';

describe('APP_STORAGE provider', () => {
  it('uses browser storage when available', () => {
    TestBed.configureTestingModule({ providers: [APP_STORAGE_PROVIDER] });
    expect(TestBed.inject(APP_STORAGE)).toBe(window.localStorage);
  });

  it('keeps preferences in memory when the window.localStorage getter throws', () => {
    TestBed.configureTestingModule({ providers: [APP_STORAGE_PROVIDER] });

    const getter = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });

    try {
      const storage = TestBed.inject(APP_STORAGE);
      expect(getter).toHaveBeenCalled();
      expect(storage).toBeInstanceOf(MemoryStorage);
      storage.setItem('appTheme', 'Dark');
      expect(TestBed.inject(APP_STORAGE).getItem('appTheme')).toBe('Dark');
    } finally {
      getter.mockRestore();
    }
  });
});
