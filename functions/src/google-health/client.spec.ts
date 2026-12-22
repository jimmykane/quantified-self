import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_SCOPE, GoogleHealthClient, LOCATION_SCOPE } from './client';

vi.unmock('../request-helper');

const client = (scopes = [ACTIVITY_SCOPE, LOCATION_SCOPE], expiresAt = Date.now() + 60_000) =>
  new GoogleHealthClient({ scopes, expiresAt, accessToken: 'test-secret' });

const id = '9999999999999999991';
const interval = ['2026-03-01', '2026-03-31'] as const;
const tcx = '<TrainingCenterDatabase/>';
const media = () => new Response(tcx, { headers: { 'Content-Type': 'application/tcx+xml; charset=utf-8' } });

describe('Google Health v4 reads', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the pinned host, bearer header, civil window, opaque cursor, owner and lossless IDs', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ healthUserId: '123' }))
      .mockResolvedValueOnce(Response.json({ dataPoints: [
        { name: 'users/123/dataTypes/exercise/dataPoints/' + id, exercise: { exerciseType: 'RUNNING', displayName: 'secret title', notes: 'private' } },
      ], nextPageToken: 'next' })).mockResolvedValueOnce(Response.json({}));

    vi.stubGlobal('fetch', fetch);
    const api = client([ACTIVITY_SCOPE]);
    const owner = await api.identity();
    expect(owner).toBe('123');
    const page = await api.listExercises(owner, ...interval, 'a?&b');
    expect(page.points[0].id).toBe(id);
    expect(page.points[0].exercise).toEqual({ exerciseType: 'RUNNING' });
    expect(page.nextPageToken).toBe('next');
    expect((await api.listExercises(owner, ...interval)).points).toEqual([]);
    const [url, options] = fetch.mock.calls[1];
    expect(url.split('?')[0]).toBe('https://health.googleapis.com/v4/users/me/dataTypes/exercise/dataPoints');
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer test-secret' } });
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      pageToken: 'a?&b', pageSize: '25',
      filter: 'exercise.interval.civil_start_time >= "2026-03-01" AND exercise.interval.civil_start_time < "2026-03-31"',
    });
    expect(JSON.stringify(api)).not.toContain('test-secret');
  });

  it('validates reconciled identities and rejects non-advancing cursors', async () => {
    const row = { dataPointName: 'users/123/dataTypes/exercise/dataPoints/' + id, exercise: { exerciseType: 'RUNNING' } };
    const fetch = vi.fn().mockImplementation(async () => Response.json({ dataPoints: [row], nextPageToken: 'next' }));
    vi.stubGlobal('fetch', fetch);
    const first = await client().reconcileExercises('123', ...interval);
    expect(first.points[0]).toMatchObject({ id, exercise: row.exercise });
    expect(fetch.mock.calls[0][0]).toContain('/dataPoints:reconcile?');
    await expect(client().reconcileExercises('other', ...interval)).rejects.toMatchObject({ code: 'invalid_id' });
    await expect(client().reconcileExercises('123', ...interval, first.nextPageToken)).rejects.toMatchObject({ code: 'malformed' });
  });

  it('keeps webhook bounds in local civil time and rejects offsets or invalid dates', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const begin = '2026-03-29T01:57:00';
    const end = '2026-03-29T03:04:00';
    await client().listExercises('123', begin, end);
    await client().reconcileExercises('123', begin, end);

    for (const [url] of fetch.mock.calls) {
      expect(new URL(url).searchParams.get('filter')).toBe(
        'exercise.interval.civil_start_time >= "' + begin + '" AND exercise.interval.civil_start_time < "' + end + '"');
    }

    await expect(client().listExercises('123', begin + 'Z', end)).rejects.toThrow(RangeError);
    await expect(client().listExercises('123', '2026-02-31', end)).rejects.toThrow(RangeError);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('requests exactly the two raw media variants', async () => {
    const fetch = vi.fn().mockImplementation(async () => media());
    vi.stubGlobal('fetch', fetch);

    for (const partial of [false, true]) {
      expect((await client().exportTcx(id, partial)).toString()).toBe(tcx);
    }

    const standard = 'https://health.googleapis.com/v4/users/me/dataTypes/exercise/dataPoints/' + id + ':exportExerciseTcx?alt=media';
    expect(fetch.mock.calls.map(args => args[0])).toEqual([standard, standard + '&partialData=true']);
  });

  it('rejects invalid IDs, missing grants and expiry before network access', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(client().exportTcx('../other')).rejects.toMatchObject({ code: 'invalid_id' });
    await expect(client([LOCATION_SCOPE]).identity()).rejects.toMatchObject({ code: 'missing_scope' });
    await expect(client([ACTIVITY_SCOPE]).exportTcx(id, true)).rejects.toMatchObject({ code: 'missing_scope' });
    await expect(client(undefined, 1).identity()).rejects.toMatchObject({ code: 'expired' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('blocks mismatched accounts, malformed JSON, oversized bodies and unexpected response types', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ dataPoints: [{ name: 'users/456/dataTypes/exercise/dataPoints/99', exercise: {} }] }))
      .mockResolvedValueOnce(new Response('secret', { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('tiny', { headers: { 'content-length': '999999999' } }))
      .mockResolvedValueOnce(Response.json({ tcxData: 'secret' })));
    await expect(client().listExercises('123', ...interval)).rejects.toMatchObject({ code: 'invalid_id' });
    await expect(client().identity()).rejects.toMatchObject({ code: 'malformed' });
    await expect(client().exportTcx(id)).rejects.toMatchObject({ code: 'too_large' });
    await expect(client().exportTcx(id)).rejects.toMatchObject({ code: 'malformed' });
  });

  it.each([[401, 'expired'], [403, 'forbidden'], [404, 'unavailable'], [429, 'rate_limit'], [503, 'server']] as const)(
    'reduces HTTP %i to a safe code without retrying', async (status, code) => {
      const fetch = vi.fn().mockResolvedValue(new Response('private canary', { status, statusText: 'private canary' }));
      vi.stubGlobal('fetch', fetch);
      const error = await client().identity().catch((e: Error) => e);
      expect(error).toMatchObject({ code, status, message: code });
      expect(JSON.stringify(error)).not.toContain('private canary');
      expect(fetch).toHaveBeenCalledTimes(1);
    });

  it('recognizes an unlinked Health account without exposing provider messages or metadata', async () => {
    const details = [{ reason: 'ACCOUNT_NOT_LINKED', metadata: { redirect_uri: 'private' } }];

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
      error: { code: 400, status: 'FAILED_PRECONDITION', details, message: 'private' },
    }, { status: 400 })).mockResolvedValueOnce(Response.json({
      error: { code: 400, status: 'INVALID_ARGUMENT', message: 'private' },
    }, { status: 400 })));

    const failure = await client().identity().catch((error: Error) => error);

    expect(failure).toMatchObject({ status: 400, code: 'account_not_linked' });
    expect(JSON.stringify(failure)).not.toContain('private');
    await expect(client().identity()).rejects.toMatchObject({ status: 400, code: 'http' });
  });

  it('sanitizes timeouts and redirect failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new DOMException('secret', 'AbortError'))
      .mockRejectedValueOnce(new TypeError('secret redirect')));
    await expect(client().identity()).rejects.toMatchObject({ code: 'timeout', message: 'timeout' });
    await expect(client().identity()).rejects.toMatchObject({ code: 'transport', message: 'transport' });
  });
});
