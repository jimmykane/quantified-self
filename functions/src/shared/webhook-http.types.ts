import type { IncomingHttpHeaders } from 'node:http';

/** HTTP acknowledgement methods used by provider webhook handlers. */
export interface WebhookStatusResponse<Body = string> {
  status(code: number): { send(body?: Body): void };
}

/** Header access used by the legacy and signed Suunto webhook protocols. */
export interface WebhookHeaderSource {
  headers: IncomingHttpHeaders;
  get?(name: string): string | undefined;
}

export interface SignedWebhookRequest extends WebhookHeaderSource {
  body?: unknown;
  rawBody?: Buffer;
}
