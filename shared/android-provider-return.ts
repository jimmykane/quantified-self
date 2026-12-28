import { ServiceNames } from '@sports-alliance/sports-lib';

export const ANDROID_PROVIDER_CALLBACK_ORIGIN = 'https://beta.quantified-self.io';
export const ANDROID_PROVIDER_RETURN_ORIGIN = 'https://quantified-self-io-beta.web.app';
export const ANDROID_PROVIDER_RETURN_PATH = '/android/provider-return';
export const ANDROID_PROVIDER_STAGE_PATH = '/android/provider-callback';

const providers = {
  suunto: ServiceNames.SuuntoApp,
  garmin: ServiceNames.GarminAPI,
  coros: ServiceNames.COROSAPI,
  wahoo: ServiceNames.WahooAPI,
} as const;

export function androidProviderStatePrefix(service: ServiceNames): string {
  const provider = Object.keys(providers).find(key => providers[key as keyof typeof providers] === service);

  if (!provider) throw new Error('Unsupported Android provider.');

  return `android-${provider}-`;
}

export function parseAndroidProviderState(state: unknown): ServiceNames | null {
  if (typeof state !== 'string') return null;
  const provider = /^android-(suunto|garmin|coros|wahoo)-[a-f0-9]{40}$/.exec(state)?.[1];

  return provider ? providers[provider as keyof typeof providers] : null;
}

export function isAndroidProvider(value: unknown): value is ServiceNames {
  return Object.values(providers).some(service => service === value);
}

export function isAndroidProviderTicket(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function androidProviderCallbackUri(service: ServiceNames): string {
  return encodeURI(`${ANDROID_PROVIDER_CALLBACK_ORIGIN}/services?serviceName=${service}&connect=1`);
}
