import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppWindowService } from './app.window.service';

const runtime = vi.hoisted(() => ({ androidBeta: false }));

vi.mock('../../environments/android-beta-profile', () => ({
  get isAndroidBeta() { return runtime.androidBeta; },
}));

vi.mock('../../environments/environment', () => ({
  environment: { appUrl: 'https://beta.quantified-self.io' },
}));

describe('AppWindowService', () => {
  beforeEach(() => {
    runtime.androidBeta = false;
  });

  it('uses the browser origin in the web app', () => {
    expect(new AppWindowService().currentDomain).toBe(window.location.origin);
  });

  it('uses the hosted beta origin for share links and callbacks from Android', () => {
    runtime.androidBeta = true;
    expect(new AppWindowService().currentDomain).toBe('https://beta.quantified-self.io');
  });
});
