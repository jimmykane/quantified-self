import express from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import type { CallableRequest } from 'firebase-functions/v2/https';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { DecodedAppCheckToken } from 'firebase-admin/app-check';

interface CallableRequestFixture<T> {
  data: T;
  auth?: { uid: string; token?: Partial<DecodedIdToken> };
  app?: { appId: string; alreadyConsumed?: boolean; token?: Partial<DecodedAppCheckToken> };
}

interface CapturedRequest {
  request?: CallableRequest['rawRequest'];
}

function createRawRequest(): CallableRequest['rawRequest'] {
  const app = express();
  const captured: CapturedRequest = {};
  app.use(request => {
    captured.request = Object.assign(request, { rawBody: Buffer.alloc(0) });
  });
  const socket = new Socket();
  const incoming = new IncomingMessage(socket);
  incoming.method = 'POST';
  incoming.url = '/';

  try {
    app(incoming, new ServerResponse(incoming));

    if (!captured.request) throw new Error('Express did not initialize the test request.');

    return captured.request;
  } finally {
    socket.destroy();
  }
}

/** Construct an in-memory SDK request with synthetic decoded tokens for handler tests. */
export function createTestCallableRequest<T>(fixture: CallableRequestFixture<T>): CallableRequest<T> {
  const request: CallableRequest<T> = {
    data: fixture.data,
    rawRequest: createRawRequest(),
    acceptsStreaming: false,
  };

  if (fixture.auth) {
    const uid = fixture.auth.uid;
    request.auth = {
      uid,
      rawToken: 'test-id-token',
      token: {
        uid,
        sub: uid,
        aud: 'test-project',
        iss: 'https://securetoken.google.com/test-project',
        auth_time: 0,
        iat: 0,
        exp: 3600,
        firebase: { identities: {}, sign_in_provider: 'custom' },
        ...fixture.auth.token,
      },
    };
  }

  if (fixture.app) {
    const appId = fixture.app.appId;
    request.app = {
      appId,
      alreadyConsumed: fixture.app.alreadyConsumed,
      token: {
        app_id: appId,
        sub: appId,
        iss: 'https://firebaseappcheck.googleapis.com/0',
        aud: ['0', 'test-project'],
        iat: 0,
        exp: 3600,
        ...fixture.app.token,
      },
    };
  }

  return request;
}
