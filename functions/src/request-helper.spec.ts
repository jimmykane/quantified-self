import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';

const nativeFetch = globalThis.fetch;

// Unmock the global mock from test-setup.ts
vi.unmock('./request-helper');

import requestHelper, { getBinaryResponse, ResponseBodyTooLargeError } from './request-helper';

describe('request-helper', () => {
    beforeEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
        // Mock global fetch
        vi.stubGlobal('fetch', vi.fn());
    });

    it('should perform GET request with default options', async () => {
        vi.mocked(global.fetch, { partial: true }).mockResolvedValue({
            ok: true,
            text: () => Promise.resolve('ok text')
        });

        const result = await requestHelper.get('https://example.com');

        expect(global.fetch).toHaveBeenCalledWith('https://example.com', expect.objectContaining({
            method: 'GET'
        }));
        expect(result).toBe('ok text');
    });

    it('passes redirect refusal through to the actual HTTP client', async () => {
        vi.mocked(fetch).mockRejectedValue(new TypeError('fetch failed'));
        await expect(requestHelper.get({
            url: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=1',
            redirect: 'error',
        })).rejects.toThrow('fetch failed');
        expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'error' }));
    });

    it('rejects an unsupported redirect policy before sending a request', async () => {
        await expect(requestHelper.get({ url: 'https://example.com', redirect: 'invalid' })).rejects.toThrow('Unsupported redirect policy');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('refuses a real redirect before a second destination receives the bearer', async () => {
        vi.stubGlobal('fetch', nativeFetch);
        const received: string[] = [];

        const server = createServer((req, res) => {
            received.push(req.url || '');

            if (req.url === '/source') res.writeHead(302, { Location: '/sink' }).end();
            else res.end('file');
        });

        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address() as { port: number };
        const url = `http://127.0.0.1:${address.port}/source`;

        try {
            await expect(requestHelper.get({
                url, redirect: 'error', timeout: 1000, maxResponseBytes: 16,
                headers: { Authorization: 'Bearer test-only' },
            })).rejects.toThrow();
            expect(received).toEqual(['/source']);
            // Preserve the existing default behavior for unrelated callers.
            await expect(requestHelper.get({ url, timeout: 1000 })).resolves.toBe('file');
            expect(received).toEqual(['/source', '/source', '/sink']);
        } finally {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it('keeps the deadline active while a real response body stalls', async () => {
        vi.stubGlobal('fetch', nativeFetch);

        const server = createServer((_req, res) => {
            res.writeHead(200);
            res.write('initial');
        });

        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address() as { port: number };

        try {
            await expect(requestHelper.get({
                url: `http://127.0.0.1:${address.port}/stall`, timeout: 100, maxResponseBytes: 16,
            })).rejects.toMatchObject({ name: 'AbortError' });
        } finally {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it('should correctly handle JSON response if json: true is set', async () => {
        vi.mocked(global.fetch, { partial: true }).mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ success: true })
        });

        const result = await requestHelper.post('https://example.com', { json: true, body: { data: 123 } });

        expect(result).toEqual({ success: true });
        expect(global.fetch).toHaveBeenCalledWith('https://example.com', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ data: 123 }),
            headers: expect.objectContaining({ 'Content-Type': 'application/json' })
        }));
    });

    it('should throw StatusCodeError on non-ok response', async () => {
        vi.mocked(global.fetch, { partial: true }).mockResolvedValue({
            ok: false,
            status: 404,
            statusText: 'Not Found',
            text: () => Promise.resolve('not found error')
        });

        try {
            await requestHelper.get('https://example.com');
            expect.fail('Should have thrown');
        } catch (e: any) {
            expect(e.message).toContain('StatusCodeError: 404');
            expect(e.statusCode).toBe(404);
            expect(e.error).toBe('not found error');
        }
    });

    it.each([200, 503])('reports only response status/content type without changing HTTP %s handling', async status => {
        vi.mocked(fetch).mockResolvedValue(new Response('{"result":true}', {
            status, headers: { 'content-type': 'application/json', 'set-cookie': 'private=value' },
        }));
        const onResponseMetadata = vi.fn();
        const operation = requestHelper.post('https://example.com', { json: true, onResponseMetadata });

        if (status === 200) await expect(operation).resolves.toEqual({ result: true });
        else await expect(operation).rejects.toMatchObject({ statusCode: 503, error: { result: true } });
        expect(onResponseMetadata).toHaveBeenCalledExactlyOnceWith({ statusCode: status, contentType: 'application/json' });
    });

    it('keeps JSON decoding and diagnostic callback failures independent', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response('{"result":true}', { headers: { 'content-type': 'application/json' } }));
        const onResponseMetadata = vi.fn(() => { throw new Error('Diagnostic failure'); });
        await expect(requestHelper.post('https://example.com', { json: true, onResponseMetadata })).resolves.toEqual({ result: true });
        vi.mocked(fetch).mockResolvedValue(new Response('not JSON', { headers: { 'content-type': 'text/html' } }));
        await expect(requestHelper.post('https://example.com', { json: true, onResponseMetadata })).rejects.toBeInstanceOf(SyntaxError);
    });

    it.each([200, 503])('reports actual bounded response bytes while preserving HTTP %s handling', async status => {
        const body = ' {"private":"\u03b1"} ';
        vi.mocked(fetch).mockResolvedValue(new Response(body, {
            status, headers: { 'content-type': 'application/json', 'content-length': '1', 'set-cookie': 'private=value' },
        }));
        const onResponseMetadata = vi.fn();
        const operation = requestHelper.get('https://example.com', { json: true, maxResponseBytes: 64, onResponseMetadata });

        if (status === 200) await expect(operation).resolves.toEqual({ private: '\u03b1' });
        else await expect(operation).rejects.toMatchObject({ statusCode: 503, error: { private: '\u03b1' } });
        expect(onResponseMetadata).toHaveBeenCalledExactlyOnceWith({
            statusCode: status, contentType: 'application/json', responseBytes: Buffer.byteLength(body),
        });
    });

    it('preserves bounded decoding and size errors when the diagnostic callback throws', async () => {
        const onResponseMetadata = vi.fn(() => { throw new Error('Diagnostic failure'); });
        vi.mocked(fetch).mockResolvedValueOnce(new Response('not JSON'));
        await expect(requestHelper.get('https://example.com', { json: true, maxResponseBytes: 16, onResponseMetadata }))
            .rejects.toBeInstanceOf(SyntaxError);
        expect(onResponseMetadata).toHaveBeenLastCalledWith({ statusCode: 200, contentType: 'text/plain;charset=UTF-8', responseBytes: 8 });
        vi.mocked(fetch).mockResolvedValueOnce(new Response('oversized private response'));
        await expect(requestHelper.get('https://example.com', { json: true, maxResponseBytes: 16, onResponseMetadata }))
            .rejects.toBeInstanceOf(ResponseBodyTooLargeError);
        expect(onResponseMetadata).toHaveBeenLastCalledWith({ statusCode: 200, contentType: 'text/plain;charset=UTF-8' });
        vi.mocked(fetch).mockResolvedValueOnce(new Response('[]'));
        await expect(requestHelper.get('https://example.com', { json: true, maxResponseBytes: 16, onResponseMetadata }))
            .resolves.toEqual([]);
        expect(onResponseMetadata).toHaveBeenLastCalledWith({ statusCode: 200, contentType: 'text/plain;charset=UTF-8', responseBytes: 2 });
    });

    it.each(['7200', 'Mon, 14 Sep 2026 15:00:00 GMT'])('preserves Retry-After %s for the queue retry policy', async retryAfter => {
        vi.mocked(fetch).mockResolvedValue(new Response('Busy', { status: 429, headers: { 'retry-after': retryAfter } }));
        await expect(requestHelper.get('https://example.com')).rejects.toMatchObject({
            statusCode: 429, response: { headers: { 'retry-after': retryAfter } },
        });
    });

    it('should handle bearer auth shortcut', async () => {
        vi.mocked(global.fetch, { partial: true }).mockResolvedValue({
            ok: true,
            text: () => Promise.resolve('')
        });

        await requestHelper.get({
            url: 'https://example.com',
            auth: { bearer: 'myToken' }
        });

        expect(global.fetch).toHaveBeenCalledWith('https://example.com', expect.objectContaining({
            headers: expect.objectContaining({
                'Authorization': 'Bearer myToken'
            })
        }));
    });

    it('should handle form data', async () => {
        vi.mocked(global.fetch, { partial: true }).mockResolvedValue({
            ok: true,
            text: () => Promise.resolve('')
        });

        await requestHelper.post('https://example.com', {
            form: { key: 'value', foo: 'bar' }
        });

        const call = (global.fetch as any).mock.calls[0];
        expect(call[1].body).toBeInstanceOf(URLSearchParams);
        expect(call[1].body.get('key')).toBe('value');
    });

    it('should abort a request when its timeout expires', async () => {
        vi.useFakeTimers();
        (global.fetch as any).mockImplementation((_url: string, options: { signal: AbortSignal }) => (
            new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                    const error = new Error('The operation was aborted.');
                    error.name = 'AbortError';
                    reject(error);
                }, { once: true });
            })
        ));

        const request = requestHelper.get({ url: 'https://example.com', timeout: 1_000 });
        const rejection = expect(request).rejects.toMatchObject({ name: 'AbortError' });
        await vi.advanceTimersByTimeAsync(1_000);
        await rejection;
    });

    it('rejects a decoded success body that exceeds the configured byte limit', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response('decoded payload', {
            headers: { 'content-length': '1' },
        }));

        await expect(requestHelper.get({
            url: 'https://example.com',
            maxResponseBytes: 8,
        })).rejects.toBeInstanceOf(ResponseBodyTooLargeError);
    });

    it('returns a response that stays within the configured byte limit', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response('bounded payload'));

        await expect(requestHelper.get({
            url: 'https://example.com',
            maxResponseBytes: 15,
        })).resolves.toBe('bounded payload');
    });

    it('returns binary response metadata without requiring a byte limit or exposing unrelated headers', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response(Buffer.from([0x01, 0x02, 0x03]), {
            headers: {
                'content-length': '3',
                'content-type': 'application/octet-stream',
                'set-cookie': 'secret=value',
            },
        }));

        await expect(getBinaryResponse({
            url: 'https://example.com/file.fit',
        })).resolves.toEqual({
            body: Buffer.from([0x01, 0x02, 0x03]),
            statusCode: 200,
            contentType: 'application/octet-stream',
            contentLength: 3,
        });
    });

    it('bounds error bodies before buffering them', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response('oversized provider error', {
            status: 503,
        }));

        await expect(requestHelper.get({
            url: 'https://example.com',
            maxResponseBytes: 8,
        })).rejects.toMatchObject({
            name: 'ResponseBodyTooLargeError',
            maxResponseBytes: 8,
        });
    });
});
