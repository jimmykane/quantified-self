import { HttpsError, onCall } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { ZodError } from 'zod';
import { benchmarkRequestSchema, benchmarkInterpretationSchema, validateBenchmarkRequest, validateBenchmarkInterpretation, type BenchmarkSavedAnalysis, type BenchmarkAnalysisRequest } from '../../../shared/benchmark-analysis';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../shared/callable-policy';
import { assertAssistantLegalAccess } from './access';
import { reserveAssistantQuotaForRequest, releaseAssistantQuotaReservation, type AssistantQuotaReservation } from './quota';
import { ASSISTANT_MODEL_NAME } from './model';
import { benchmarkModelProjection, generateBenchmarkInterpretation } from './benchmark-analysis-model';
import { createBenchmarkAnalysisStore, type BenchmarkAnalysisStore } from './benchmark-analysis-store';

const defaultStore: BenchmarkAnalysisStore = createBenchmarkAnalysisStore();

const dependencies = {
  store: defaultStore, legal: assertAssistantLegalAccess, now: Date.now,
  reserve: reserveAssistantQuotaForRequest, release: releaseAssistantQuotaReservation,
  generate: generateBenchmarkInterpretation,
};

function benchmarkFailureReason(error: Error): string {
  if (error instanceof HttpsError) return error.code;

  if (error instanceof ZodError) return 'schema-validation';

  switch (error.message) {
    case 'The model returned unknown or incomplete evidence references.': return 'invalid-evidence-reference';
    case 'The model omitted required interval, quality, or metric evidence.': return 'missing-evidence';
    case 'The model returned an unsupported device alias or numeric measurement.': return 'invalid-device-or-measurement';
    case 'The model returned insufficient usable analysis.': return 'insufficient-interpretation';
  }

  return 'unclassified';
}

export async function runGenerateBenchmarkAnalysis(input: BenchmarkAnalysisRequest, context: { auth?: { uid: string } | null; app?: unknown },
  deps: typeof dependencies = dependencies): Promise<BenchmarkSavedAnalysis> {
  if (!context.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to generate an analysis.');
  enforceAppCheck(context);

  return generateBenchmarkAnalysisForOwner(context.auth.uid, input, {}, deps);
}

export async function generateBenchmarkAnalysisForOwner(uid: string, input: BenchmarkAnalysisRequest,
  options: { store?: BenchmarkAnalysisStore; abortSignal?: AbortSignal } = {}, deps: typeof dependencies = dependencies): Promise<BenchmarkSavedAnalysis> {
  const store = options.store ?? deps.store;
  const { abortSignal } = options;
  let request, payload;

  try { request = validateBenchmarkRequest(benchmarkRequestSchema.parse(input)); payload = benchmarkModelProjection(request); }
  catch { throw new HttpsError('invalid-argument', 'Invalid or oversized benchmark evidence.'); }

  abortSignal?.throwIfAborted();
  await deps.legal(uid);
  abortSignal?.throwIfAborted();
  const started = await store.begin(uid, request);

  if ('response' in started) return started.response;
  let reservation: AssistantQuotaReservation | undefined;
  let charged = false, attempts = 0, meteredAttempts = 0, inputTokens = 0, outputTokens = 0, thoughtsTokens = 0;
  let phase: 'reserve' | 'source' | 'model' | 'save' = 'reserve';
  let failure: string | null = null;
  const start = deps.now();

  try {
    abortSignal?.throwIfAborted();
    reservation = await deps.reserve(uid);
    phase = 'source';
    await store.assertActive(uid, request, started.token);
    let interpretation;

    for (let attempt = 0; attempt < 2; attempt++) {
      abortSignal?.throwIfAborted();
      attempts++;
      phase = 'model';

      try {
        interpretation = validateBenchmarkInterpretation(benchmarkInterpretationSchema.parse(await deps.generate(request, payload, usage => {
          if (usage.available) meteredAttempts++;
          inputTokens += usage.inputTokens; outputTokens += usage.outputTokens; thoughtsTokens += usage.thoughtsTokens;
        }, attempt === 1, abortSignal)), request.evidence);
        break;
      } catch (error) {
        try { logger.warn('[BenchmarkAnalysis] Interpretation attempt rejected.', { attempt: attempt + 1, reason: error instanceof Error ? benchmarkFailureReason(error) : 'unclassified' }); }
        catch { /* Diagnostics cannot affect the request result. */ }

        if (attempt === 1 || abortSignal?.aborted) throw error;
        phase = 'source';
        await store.assertActive(uid, request, started.token);
      }
    }

    if (!interpretation) throw new HttpsError('unavailable', 'AI analysis could not finish.');

    const response: BenchmarkSavedAnalysis = { version: 1, requestId: request.requestId, signature: started.fingerprint,
      sourceRevision: request.sourceRevision, eventCreatedAt: started.eventCreatedAt, activityIds: request.activityIds,
      reference: request.reference, autoAlignTime: request.autoAlignTime, language: request.language,
      generatedAtMs: deps.now(), evidence: request.evidence, interpretation };

    // Older clients can still save a paid report without claiming their evidence is current for MCP.
    if (request.sourceDigest) response.sourceDigest = request.sourceDigest;

    abortSignal?.throwIfAborted();
    phase = 'save';
    await store.finish(uid, request, started.token, response, reservation);
    charged = true;

    return response;
  } catch (error) {
    failure = error instanceof Error ? benchmarkFailureReason(error) : 'unclassified';

    if (reservation && !charged) await deps.release(reservation).catch(() => undefined);
    await store.finish(uid, request, started.token, null).catch(() => undefined);

    if (error instanceof HttpsError) throw error;
    throw new HttpsError('unavailable', attempts > 0 ? 'The analysis could not finish. Check its status or generate again.' : 'Analysis could not start. Try again.');
  } finally {
    try { logger.info('[BenchmarkAnalysis] Generation ended.', { model: ASSISTANT_MODEL_NAME, charged, attempts, meteredAttempts,
      inputTokens, outputTokens, thoughtsTokens, outcome: charged ? 'saved' : 'failed', phase, failure, durationMs: Math.max(0, deps.now() - start) }); }
    catch { /* Diagnostics cannot affect the request result. */ }
  }
}

export const generateBenchmarkAnalysis = onCall({ region: FUNCTIONS_MANIFEST.generateBenchmarkAnalysis.region,
  secrets: FUNCTION_SECRET_BINDINGS.generateBenchmarkAnalysis, cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true,
  memory: '2GiB', timeoutSeconds: 180, concurrency: 10, maxInstances: 10 },
request => runGenerateBenchmarkAnalysis(request.data, request));
