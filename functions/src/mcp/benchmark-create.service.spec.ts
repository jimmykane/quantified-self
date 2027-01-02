import { describe, expect, it, vi } from 'vitest';
import { benchmarkDownloadUrl, createBenchmarkFromFiles, downloadBenchmarkFile } from './benchmark-create.service';

const file = { file_id: 'file-1', file_name: 'device.fit', download_url: 'https://files.oaiusercontent.com/file-1?token=synthetic' };

describe('benchmark attachment download', () => {
  it('rejects create attempts with a read-only or write-only grant before processing files', async () => {
    for (const scopes of [['benchmarks:read'], ['benchmarks:write'], []]) {
      await expect(createBenchmarkFromFiles({ uid: 'synthetic-owner', connectionId: 'connection-1', scopes, arguments: { files: [file, file] } })).rejects.toThrow('permissions are required');
    }
  });

  it.each(['files.oaiusercontent.com', 'sdmntprdenmarkeast.oaiusercontent.com', 'sdmntprnortheu.oaiusercontent.com',
    'sdmntprwestus2.oaiusercontent.com'])('accepts verified ChatGPT file origin %s', hostname => {
    const url = `https://${hostname}/files/synthetic/raw?token=synthetic`;
    expect(benchmarkDownloadUrl(url).href).toBe(url);
  });
  it.each(['http://files.oaiusercontent.com/a', 'https://files.oaiusercontent.com.evil.example/a', 'https://127.0.0.1/a',
    'https://files.oaiusercontent.com:444/a', 'https://user@files.oaiusercontent.com/a', 'https://oaiusercontent.com/a',
    'https://web-sandbox.oaiusercontent.com/a', 'https://sdmntprdenmarkeast.oaiusercontent.com.evil.example/a',
    'https://child.sdmntprdenmarkeast.oaiusercontent.com/a', 'https://sdmntprdenmarkeast.oaiusercontent.com:444/a',
    'https://user@sdmntprdenmarkeast.oaiusercontent.com/a', 'https://sdmntprdenmarkeast.oaiusercontent.com/a#fragment',
    'http://sdmntprnortheu.oaiusercontent.com/a', 'https://sdmntpr.oaiusercontent.com/a'])('rejects unapproved attachment URL %s', url => {
    expect(() => benchmarkDownloadUrl(url)).toThrow('supported client file upload');
  });
  it('logs only bounded provider host and URL shape without signed paths, credentials or arbitrary hosts', () => {
    const info = vi.fn();
    expect(() => benchmarkDownloadUrl('https://secret-user:secret-password@chatgpt.com:444/private-file?token=private-token#private-fragment', info)).toThrow('supported client file upload');
    expect(info).toHaveBeenLastCalledWith('[MCP Benchmark] Attachment URL rejected', {
      scheme: 'https:', host: 'chatgpt.com', hasNonDefaultPort: true, hasCredentials: true, hasFragment: true,
    });
    expect(() => benchmarkDownloadUrl('https://private-host.example/private-file?token=private-token', info)).toThrow('supported client file upload');
    expect(info).toHaveBeenLastCalledWith('[MCP Benchmark] Attachment URL rejected', {
      scheme: 'https:', host: 'unrecognized', hasNonDefaultPort: false, hasCredentials: false, hasFragment: false,
    });
    expect(() => benchmarkDownloadUrl('file:///private/path/to/device.fit', info)).toThrow('supported client file upload');
    expect(info).toHaveBeenLastCalledWith('[MCP Benchmark] Attachment URL rejected', {
      scheme: 'file:', host: 'none', hasNonDefaultPort: false, hasCredentials: false, hasFragment: false,
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/secret-user|secret-password|private-file|private-token|private-fragment|private-host|private\/path/);
  });
  it.each(['files.oaiusercontent.com', 'sdmntprdenmarkeast.oaiusercontent.com', 'sdmntprnortheu.oaiusercontent.com'])('downloads %s attachments without following redirects', async hostname => {
    const attachment = { ...file, download_url: `https://${hostname}/files/synthetic/raw?token=synthetic` };
    const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    expect(await downloadBenchmarkFile(attachment, 3, new AbortController().signal, request)).toEqual(Buffer.from([1, 2, 3]));
    expect(request).toHaveBeenCalledWith(new URL(attachment.download_url), expect.objectContaining({ redirect: 'error' }));
  });
  it('logs only a safe diagnostic if the provider refuses the download', async () => {
    const log = vi.fn();
    const response = async () => new Response('private-response-body', { status: 403 });
    const signal = new AbortController().signal;
    await expect(downloadBenchmarkFile(file, 10, signal, response, log)).rejects.toThrow('recording is unavailable');
    expect(log).toHaveBeenCalledWith('[MCP Benchmark] Attachment download failed', { reason: 'response_unavailable', statusCode: 403 });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-response-body|file-1|token/);
  });
  it('bounds actual response bytes and rejects oversized declared lengths', async () => {
    const signal = new AbortController().signal;
    await expect(downloadBenchmarkFile(file, 2, signal, async () => new Response(new Uint8Array([1, 2, 3])))).rejects.toThrow('upload limit');
    await expect(downloadBenchmarkFile(file, 2, signal, async () => new Response('', { headers: { 'content-length': '10' } }))).rejects.toThrow('upload limit');
  });
});
