import { describe, expect, it, vi } from 'vitest';
import { benchmarkDownloadUrl, createBenchmarkFromFiles, downloadBenchmarkFile } from './benchmark-create.service';

const file = { file_id: 'file-1', file_name: 'device.fit', download_url: 'https://files.oaiusercontent.com/file-1?token=synthetic' };

describe('benchmark attachment download', () => {
  it('rejects create attempts with a read-only or write-only grant before processing files', async () => {
    for (const scopes of [['benchmarks:read'], ['benchmarks:write'], []]) {
      await expect(createBenchmarkFromFiles({ uid: 'synthetic-owner', connectionId: 'connection-1', scopes, arguments: { files: [file, file] } })).rejects.toThrow('permissions are required');
    }
  });

  it.each(['http://files.oaiusercontent.com/a', 'https://files.oaiusercontent.com.evil.example/a', 'https://127.0.0.1/a',
    'https://files.oaiusercontent.com:444/a', 'https://user@files.oaiusercontent.com/a'])('rejects unapproved attachment URL %s', url => {
    expect(() => benchmarkDownloadUrl(url)).toThrow('supported client file upload');
  });
  it('accepts host attachments without following redirects', async () => {
    const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    expect(await downloadBenchmarkFile(file, 3, new AbortController().signal, request)).toEqual(Buffer.from([1, 2, 3]));
    expect(request).toHaveBeenCalledWith(new URL(file.download_url), expect.objectContaining({ redirect: 'error' }));
  });
  it('bounds actual response bytes and rejects oversized declared lengths', async () => {
    const signal = new AbortController().signal;
    await expect(downloadBenchmarkFile(file, 2, signal, async () => new Response(new Uint8Array([1, 2, 3])))).rejects.toThrow('upload limit');
    await expect(downloadBenchmarkFile(file, 2, signal, async () => new Response('', { headers: { 'content-length': '10' } }))).rejects.toThrow('upload limit');
  });
});
