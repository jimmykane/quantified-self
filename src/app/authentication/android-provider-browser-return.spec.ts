import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_PROVIDER_STAGE_PATH } from '@shared/android-provider-return';
import { handleAndroidProviderBrowserReturn } from './android-provider-browser-return';

const state = 'android-suunto-' + 'a'.repeat(40);
const ticket = 'b'.repeat(64);

function setup(href: string) {
  document.body.innerHTML = '<app-root></app-root>';
  const replaceState = vi.fn();

  const fetch = vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ ticket }),
  });

  vi.stubGlobal('window', { location: { href }, history: { replaceState } });
  vi.stubGlobal('fetch', fetch);

  return { replaceState, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('Android provider return in the browser', () => {
  it('uses the existing callback before browser sign-in and opens the app with an opaque ticket', async () => {
    const callback = setup(`https://beta.quantified-self.io/services?serviceName=Suunto%20app&connect=1&state=${state}&code=provider-code`);

    expect(handleAndroidProviderBrowserReturn()).toBe(true);
    expect(callback.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/services');
    expect(callback.fetch).toHaveBeenCalledExactlyOnceWith(ANDROID_PROVIDER_STAGE_PATH, expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ state, code: 'provider-code' }),
      credentials: 'omit',
    }));
    await vi.waitFor(() => {
      const link = document.querySelector<HTMLAnchorElement>('app-root a');
      expect(link?.textContent).toBe('Return to Quantified Self');
      const target = new URL(link!.href);
      expect(target.origin + target.pathname).toBe('https://quantified-self-io-beta.web.app/android/provider-return');
      expect(target.search).toBe('');
      expect(new URLSearchParams(target.hash.slice(1)).get('ticket')).toBe(ticket);
      expect(link!.href).not.toContain('provider-code');
      expect(link!.href).not.toContain(state);
    });
  });

  it('lets a regular web OAuth callback reach the existing application router', () => {
    const callback = setup('https://beta.quantified-self.io/services?state=web-state&code=provider-code');
    expect(handleAndroidProviderBrowserReturn()).toBe(false);
    expect(callback.replaceState).not.toHaveBeenCalled();
    expect(callback.fetch).not.toHaveBeenCalled();
  });

  it('returns a cancellation to the app without staging an exchange', () => {
    const callback = setup(`https://beta.quantified-self.io/services?state=${state}&error=access_denied`);
    expect(handleAndroidProviderBrowserReturn()).toBe(true);
    expect(callback.fetch).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLAnchorElement>('app-root a')?.hash).toContain('cancelled=1');
  });

  it('clears the fragment when the return link stays in the browser', () => {
    const callback = setup(`https://quantified-self-io-beta.web.app/android/provider-return#ticket=${ticket}`);
    expect(handleAndroidProviderBrowserReturn()).toBe(true);
    expect(callback.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/android/provider-return');
    expect(callback.fetch).not.toHaveBeenCalled();
    expect(document.querySelector('app-root')?.textContent).not.toContain(ticket);
  });
});
