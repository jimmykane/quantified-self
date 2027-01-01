import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  ANDROID_PROVIDER_CALLBACK_ORIGIN, ANDROID_PROVIDER_RETURN_ORIGIN, ANDROID_PROVIDER_RETURN_PATH,
  ANDROID_PROVIDER_STAGE_PATH, isAndroidProviderTicket, parseAndroidProviderState,
} from '@shared/android-provider-return';

function renderReturnMessage(message: string, appLink?: string): HTMLParagraphElement {
  const content = document.createElement('main');
  content.className = 'android-provider-return';
  const title = document.createElement('h1');
  title.textContent = 'Quantified Self';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = message;
  content.append(title, status);

  if (appLink) {
    const link = document.createElement('a');
    link.href = appLink;
    link.textContent = 'Return to Quantified Self';
    content.append(link);
  }

  document.querySelector('app-root')?.replaceChildren(content);

  return status;
}

function returnLink(service: ServiceNames, ticket?: string): string {
  const url = new URL(ANDROID_PROVIDER_RETURN_PATH, ANDROID_PROVIDER_RETURN_ORIGIN);
  url.hash = new URLSearchParams({
    serviceName: service,
    ...(ticket ? { ticket } : { cancelled: '1' }),
  }).toString();

  return url.href;
}

// Run before Angular routing and telemetry. This browser can be signed out of QS.
export function handleAndroidProviderBrowserReturn(): boolean {
  const url = new URL(window.location.href);

  if (url.pathname === ANDROID_PROVIDER_RETURN_PATH && url.origin === ANDROID_PROVIDER_RETURN_ORIGIN) {
    window.history.replaceState(null, '', url.pathname);
    renderReturnMessage('Open the Quantified Self Android app and start the connection again.');

    return true;
  }

  if (url.origin !== ANDROID_PROVIDER_CALLBACK_ORIGIN || url.pathname !== '/services') return false;
  const [state] = url.searchParams.getAll('state');
  const service = parseAndroidProviderState(state);

  if (!service) return false;

  window.history.replaceState(null, '', url.pathname);
  const [code] = url.searchParams.getAll('code');
  const providerInUrl = url.searchParams.get('serviceName');

  if (url.searchParams.getAll('state').length !== 1 || (providerInUrl && providerInUrl !== service)) {
    renderReturnMessage('Could not verify this connection. Start again in the Android app.');

    return true;
  }

  if (url.searchParams.has('error') || !code || url.searchParams.getAll('code').length !== 1) {
    renderReturnMessage('Authorization was not completed.', returnLink(service));

    return true;
  }

  const status = renderReturnMessage('Preparing to return to the Android app.');
  void fetch(ANDROID_PROVIDER_STAGE_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state, code }),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout?.(15_000),
  }).then(async response => {
    if (!response.ok) throw new Error('Connection return failed.');
    const { ticket } = await response.json() as { ticket?: unknown };

    if (!isAndroidProviderTicket(ticket)) throw new Error('Invalid connection return.');
    renderReturnMessage('Return to the app to finish connecting.', returnLink(service, ticket));
  }).catch(() => {
    status.textContent = 'Could not return to the Android app. Start the connection again in Quantified Self.';
  });

  return true;
}
