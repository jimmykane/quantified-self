import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { isSupportedActivityFileBaseExtension } from '../../../shared/activity-file-formats';
import { getToolComparisonBaseExtension } from '../../../shared/tool-comparison-id';
import { assertConnectionAuthorityInTransaction, readAccessGeneration, McpContentWriteError, type McpContentWriteInput } from './content-write.service';
import { benchmarkComparisonRef } from './benchmark.service';
import { BENCHMARK_INPUTS, BENCHMARK_READ_SCOPE, BENCHMARK_WRITE_SCOPE, type BenchmarkCreateResult } from './benchmark.schemas';
import { McpDataError } from './data.service';
import { consumeActivityChartRateLimit, McpActivityChartRateLimitError } from './activity-chart-rate-limit';

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_SELECTED_SAMPLES = 2_000_000;
const MAX_PARSE_MS = 60_000;
const FILE_HOST = 'files.oaiusercontent.com';
const REGIONAL_FILE_HOST = /^sdmntpr[a-z][a-z0-9]{1,30}\.oaiusercontent\.com$/;
const scopes = [BENCHMARK_READ_SCOPE, BENCHMARK_WRITE_SCOPE];
let uploadInProgress = false;

type FileInput = z.infer<typeof BENCHMARK_INPUTS.create_benchmark_comparison>['files'][number];

function attachmentDiagnosticHost(hostname: string): string {
  if (!hostname) return 'none';

  const providerHost = /^(?:[a-z][a-z0-9-]{0,20}\.)*(?:openai\.com|chatgpt\.com|oaiusercontent\.com|oaistatic\.com|openaiusercontent\.com)$/;
  const azureProviderHost = /^oai[a-z0-9]{0,21}\.blob\.core\.windows\.net$/;

  if (hostname.length <= 96 && (providerHost.test(hostname) || azureProviderHost.test(hostname))) return hostname;

  if (hostname === 'storage.googleapis.com') return hostname;

  return 'unrecognized';
}

export function benchmarkDownloadUrl(value: string, logRejection: typeof logger.info = logger.info): URL {
  const url = new URL(value);

  const supportedHost = url.hostname === FILE_HOST || REGIONAL_FILE_HOST.test(url.hostname);

  if (url.protocol !== 'https:' || !supportedHost || url.port || url.username || url.password || url.hash) {
    const scheme = ['https:', 'http:', 'file:', 'blob:', 'data:'].includes(url.protocol) ? url.protocol : 'other';

    // Only bounded provider hostnames and URL shape flags are logged, never full URLs or file identifiers.
    logRejection('[MCP Benchmark] Attachment URL rejected', {
      scheme,
      host: attachmentDiagnosticHost(url.hostname),
      hasNonDefaultPort: Boolean(url.port),
      hasCredentials: Boolean(url.username || url.password),
      hasFragment: Boolean(url.hash),
    });
    throw new McpDataError('invalid_request', 'Attach recordings using a supported client file upload. External download links are unavailable.');
  }

  return url;
}

function fileExtension(file: FileInput): string | undefined {
  const name = file.file_name?.trim().toLowerCase();
  const extension = name?.match(/\.(fit|tcx|gpx|sml|json)(\.gz)?$/)?.[0].slice(1);

  return extension && isSupportedActivityFileBaseExtension(getToolComparisonBaseExtension(extension)) ? extension : undefined;
}

export async function downloadBenchmarkFile(file: FileInput, maximumBytes: number, signal: AbortSignal,
  request: typeof fetch = fetch, logDiagnostic: typeof logger.info = logger.info): Promise<Buffer> {
  if (maximumBytes <= 0) throw new McpDataError('query_too_large', 'Comparison files exceed the upload limit.');
  const url = benchmarkDownloadUrl(file.download_url, logDiagnostic);
  let response: Response;

  try { response = await request(url, { signal, redirect: 'error', headers: { 'accept-encoding': 'identity' } }); }
  catch {
    logDiagnostic('[MCP Benchmark] Attachment download failed', { reason: 'fetch_failed', timedOut: signal.aborted });
    throw new McpDataError('detail_not_available', 'The attached recording could not be downloaded. Attach it again.');
  }

  if (!response.ok || !response.body) {
    logDiagnostic('[MCP Benchmark] Attachment download failed', { reason: 'response_unavailable', statusCode: response.status });
    await response.body?.cancel().catch(() => undefined);
    throw new McpDataError('detail_not_available', 'The attached recording is unavailable. Attach it again.');
  }

  const contentLength = response.headers.get('content-length');

  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maximumBytes)) {
    await response.body.cancel().catch(() => undefined);
    throw new McpDataError('query_too_large', 'Comparison files exceed the upload limit.');
  }

  const reader = response.body.getReader(), chunks: Buffer[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      total += value.byteLength;

      if (total > maximumBytes) throw new McpDataError('query_too_large', 'Comparison files exceed the upload limit.');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof McpDataError) throw error;
    throw new McpDataError('detail_not_available', 'The attached recording could not be read completely.');
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }

  if (!total) throw new McpDataError('invalid_request', 'An attached recording is empty.');

  return Buffer.concat(chunks, total);
}

export async function createBenchmarkFromFiles(access: McpContentWriteInput): Promise<BenchmarkCreateResult> {
  if (access.assistantConversationId || scopes.some(scope => !access.scopes.includes(scope))) {
    throw new McpDataError('invalid_request', 'Device comparison read and create permissions are required.');
  }

  const input = BENCHMARK_INPUTS.create_benchmark_comparison.parse(access.arguments);

  const attachments = input.files.map(file => {
    benchmarkDownloadUrl(file.download_url);

    return { file, extension: fileExtension(file) };
  });

  if (input.deviceLabels && input.deviceLabels.length !== attachments.length) throw new McpDataError('invalid_request', 'Supply one optional device label per attached file.');

  if (new Set(attachments.map(item => item.file.file_id)).size !== attachments.length) {
    throw new McpDataError('invalid_request', 'Choose distinct recording files.');
  }

  const db = admin.firestore();
  const authority = { db, now: Date.now };

  const authorize = async () => {
    try { await readAccessGeneration(authority, access, scopes); }
    catch (error) { if (error instanceof McpContentWriteError) throw new McpDataError(error.code, error.message); throw error; }
  };

  await authorize();

  if (uploadInProgress) throw new McpDataError('temporarily_unavailable', 'Comparison upload is busy. Retry later.');
  uploadInProgress = true;

  try {
    await consumeActivityChartRateLimit(access.uid, access.connectionId);
    const signal = AbortSignal.timeout(30_000);
    const buffers: Buffer[] = [];
    let total = 0;

    for (const { file } of attachments) {
      const bytes = await downloadBenchmarkFile(file, MAX_UPLOAD_BYTES - total, signal);
      buffers.push(bytes);
      total += bytes.byteLength;
    }

    await authorize();
    const manifest = attachments.map(({ file, extension }, index) => ({ originalFilename: file.file_name, extension, byteLength: buffers[index].byteLength }));
    const { createToolComparisonFromPayload, HttpStatusError } = await import('../events/create-tool-comparison-event');

    try {
      const result = await createToolComparisonFromPayload(access.uid, Buffer.concat(buffers, total), encodeURIComponent(JSON.stringify(manifest)),
        input.title ? encodeURIComponent(input.title) : undefined, undefined, { maxDecompressedBytes: MAX_DECOMPRESSED_BYTES,
          maxSelectedSamples: MAX_SELECTED_SAMPLES, maxParseMs: MAX_PARSE_MS, detectMissingExtension: true, fileLabels: input.deviceLabels, authorize: (_db, tx) => assertConnectionAuthorityInTransaction(authority, tx, access, scopes) });

      await authorize();
      logger.info('[MCP Benchmark] Comparison created', { recordingCount: result.activitiesCount, sourceFileCount: result.sourceFilesCount, alreadyExists: result.alreadyExists });

      return { comparisonRef: benchmarkComparisonRef(access, result.eventId), recordingCount: result.activitiesCount,
        sourceFileCount: result.sourceFilesCount, alreadyExists: result.alreadyExists };
    } catch (error) {
      if (error instanceof HttpStatusError) {
        if (error.status === 429) throw new McpDataError('invalid_request', 'Your comparison upload limit has been reached.');

        if (error.status === 408) throw new McpDataError('query_too_large', 'Comparison processing exceeded the MCP time limit. Use Tools / Compare.');

        if (error.status === 400 || error.status === 409) throw new McpDataError('invalid_request', 'The files could not be saved as a new comparison. Check formats and duplicates or use Tools / Compare.');
      }

      if (error instanceof McpContentWriteError) throw new McpDataError(error.code, error.message);

      if (error instanceof McpDataError) throw error;
      throw new McpDataError('temporarily_unavailable', 'Comparison creation could not complete. Check saved comparisons before retrying.');
    }
  } catch (error) {
    if (error instanceof McpActivityChartRateLimitError) throw new McpDataError('temporarily_unavailable', 'Comparison upload is rate limited. Retry later.');
    throw error;
  } finally { uploadInProgress = false; }
}
