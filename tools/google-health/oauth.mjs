import { randomBytes } from 'node:crypto';
import { constants, existsSync, lstatSync, openSync, fstatSync, readFileSync, closeSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { localSecretPaths } from '../../shared/local-secret-paths.js';
import { ACTIVITY_SCOPE, LOCATION_SCOPE } from '../../functions/lib/functions/src/google-health/client.js';

const callback = 'http://localhost:8080/oauth2callback';
const ttl = 15 * 60_000;

export class ConsentError extends Error {}

export function readClient(directory = localSecretPaths().directory) {
  const file = join(directory, 'qs-health-api-dev.oauth.json');
  const dir = lstatSync(directory);

  if (!dir.isDirectory() || realpathSync(directory) !== resolve(directory) || dir.uid !== process.getuid()
    || (dir.mode & 0o077)) throw new ConsentError('unsafe_directory');

  for (let path = directory; path !== dirname(path); path = dirname(path)) {
    if (existsSync(join(path, '.git'))) throw new ConsentError('credential_inside_checkout');
  }

  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = fstatSync(fd);

    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1
      || stat.size > 16_384) throw new ConsentError('unsafe_file');
    const { web } = JSON.parse(readFileSync(fd, 'utf8'));

    if (web?.project_id !== 'qs-health-api-dev' || !/^144156227767-[\w-]+\.apps\.googleusercontent\.com$/.test(web.client_id)
      || !web.client_secret?.trim() || !Array.isArray(web.redirect_uris) || web.redirect_uris.length !== 1
      || web.redirect_uris[0] !== callback) throw new ConsentError('wrong_client');

    return new OAuth2Client({
      clientId: web.client_id, clientSecret: web.client_secret, redirectUri: callback,
      transporterOptions: { timeout: 15_000, redirect: 'error', retryConfig: { retry: 0 } },
    });
  } finally {
    closeSync(fd);
  }
}

// Each consent attempt owns its own PKCE verifier. Consume it before any asynchronous exchange.
export async function beginConsent(oauth, detail, now = Date.now) {
  const state = randomBytes(32).toString('base64url');
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  const expires = now() + ttl;

  const url = oauth.generateAuthUrl({
    state, access_type: 'online', prompt: 'select_account consent',
    scope: detail ? [ACTIVITY_SCOPE, LOCATION_SCOPE] : [ACTIVITY_SCOPE],
    code_challenge_method: 'S256', code_challenge: codeChallenge,
  });

  let used = false;

  return {
    url,
    async exchange(params) {
      if (used || now() >= expires || params.getAll('state').length !== 1 || params.get('state') !== state) {
        throw new ConsentError('invalid_state');
      }

      used = true;

      if (params.has('error')) throw new ConsentError('consent_denied');

      if (params.getAll('code').length !== 1 || !params.get('code')) throw new ConsentError('missing_code');

      const { tokens } = await oauth.getToken({ code: params.get('code'), codeVerifier, redirect_uri: callback })
        .catch(() => { throw new ConsentError('exchange_failed'); });

      if (!tokens.access_token || !(tokens.expiry_date > now())) throw new ConsentError('invalid_token');
      const scopes = (tokens.scope ?? '').split(/\s+/).filter(Boolean);

      if (scopes.some(scope => scope !== ACTIVITY_SCOPE && scope !== LOCATION_SCOPE)) {
        throw new ConsentError('unexpected_scope');
      }

      return { accessToken: tokens.access_token, scopes, expiresAt: tokens.expiry_date };
    },
  };
}

function answer(res, status, message, headers = {}) {
  res.writeHead(status, {
    Connection: 'close', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Content-Type': 'text/html; charset=utf-8', ...headers,
  });
  res.end('<!doctype html><title>QS local validation</title><h1>QS local validation</h1>' + message);
}

// A clean local URL between stages keeps callback codes out of links and avoids printing authorization URLs.
export async function withLocalConsent(oauth, run, ready, signal) {
  let pending;
  let onReturn;
  let checking;
  let result;

  const finish = res => answer(res, 200, result?.outcome === 'account_not_linked'
    ? 'Google sign-in succeeded. Link this account in the Google Health mobile app before trying again.'
    : 'Google returned to QS. Check the local command for results. You can close this tab.');

  const serve = (req, res) => {
    if (req.method !== 'GET' || req.headers.host !== 'localhost:8080' || !req.url?.startsWith('/')) {
      return answer(res, 400, 'Invalid request.');
    }

    if (req.url === '/') {
      if (onReturn) {
        const resume = onReturn;
        onReturn = undefined;
        resume(res);

        return;
      }

      if (!pending) return answer(res, 200, 'Checking the response. See the local command for results.');

      return answer(res, 302, '', { Location: pending.flow.url });
    }

    if (!req.url.startsWith('/oauth2callback?') || !pending) return answer(res, 404, 'No pending callback.');
    const attempt = pending;
    pending = undefined;
    const params = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));

    // Start the exchange on the clean return page. Hold that page until the next grant
    // or a terminal result, so an early API failure cannot strand a browser refresh.
    onReturn = response => {
      if (attempt.detail) finish(response);
      else checking = response;
      attempt.flow.exchange(params).then(attempt.resolve, attempt.reject);
    };

    answer(res, 303, '', { Location: '/' });
  };

  const servers = [createServer(serve), createServer(serve)];

  try {
    for (const [index, host] of ['127.0.0.1', '::1'].entries()) {
      const server = servers[index];
      server.listen({ host, port: 8080, ipv6Only: index === 1 });
      await once(server, 'listening');
    }

    result = await run(async detail => {
      const flow = await beginConsent(oauth, detail);
      signal.throwIfAborted();
      const wait = AbortSignal.any([signal, AbortSignal.timeout(ttl)]);

      return new Promise((resolveGrant, reject) => {
        wait.addEventListener('abort', () => reject(new ConsentError('cancelled_or_timed_out')), { once: true });
        pending = { flow, detail, resolve: resolveGrant, reject };

        if (!detail) ready('http://localhost:8080/');

        if (checking) {
          answer(checking, 302, '', { Location: flow.url });
          checking = undefined;
        }
      });
    });

    return result;
  } finally {
    if (checking) finish(checking);
    pending = undefined;
    await Promise.all(servers.map(server => new Promise(resolveClosed => {
      server.close(resolveClosed);
      server.closeIdleConnections();
    })));
  }
}
