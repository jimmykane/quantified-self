import { HttpsError, onCall } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { benchmarkRequestSchema, benchmarkInterpretationSchema, validateBenchmarkRequest, validateBenchmarkInterpretation, type BenchmarkSavedAnalysis, type BenchmarkAnalysisRequest } from '../../../shared/benchmark-analysis';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../shared/callable-policy';
import { assertAssistantLegalAccess } from './access';
import { reserveAssistantQuotaForRequest, finalizeAssistantQuotaReservation, releaseAssistantQuotaReservation, type AssistantQuotaReservation } from './quota';
import { ASSISTANT_MODEL_NAME } from './model';
import { benchmarkModelProjection, generateBenchmarkInterpretation } from './benchmark-analysis-model';
import { createBenchmarkAnalysisStore } from './benchmark-analysis-store';

const dependencies = {
  store: createBenchmarkAnalysisStore(), legal: assertAssistantLegalAccess, now: Date.now,
  reserve: reserveAssistantQuotaForRequest, finalize: finalizeAssistantQuotaReservation, release: releaseAssistantQuotaReservation,
  generate: generateBenchmarkInterpretation,
};

export async function runGenerateBenchmarkAnalysis(input: BenchmarkAnalysisRequest, context: { auth?: { uid: string } | null; app?: unknown },
  deps: typeof dependencies = dependencies): Promise<BenchmarkSavedAnalysis> {
  if (!context.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to generate an analysis.');
  enforceAppCheck(context);
  const uid = context.auth.uid;
  let request, payload;

  try { request = validateBenchmarkRequest(benchmarkRequestSchema.parse(input)); payload = benchmarkModelProjection(request); }
  catch { throw new HttpsError('invalid-argument', 'Invalid or oversized benchmark evidence.'); }

  await deps.legal(uid);
  const started = await deps.store.begin(uid, request);

  if ('response' in started) return started.response;
  let reservation: AssistantQuotaReservation | undefined;
  let charged = false, attempts = 0, meteredAttempts = 0, inputTokens = 0, outputTokens = 0, thoughtsTokens = 0;
  const start = deps.now();

  try {
    reservation = await deps.reserve(uid);
    await deps.store.assertActive(uid, request, started.token);
    await deps.finalize(reservation);
    charged = true;
    let interpretation;

    for (let attempt = 0; attempt < 2; attempt++) {
      attempts++;

      try {
        interpretation = validateBenchmarkInterpretation(benchmarkInterpretationSchema.parse(await deps.generate(request, payload, usage => {
          if (usage.available) meteredAttempts++;
          inputTokens += usage.inputTokens; outputTokens += usage.outputTokens; thoughtsTokens += usage.thoughtsTokens;
        }, attempt === 1)), request.evidence);
        break;
      } catch (error) {
        if (attempt === 1) throw error;
        await deps.store.assertActive(uid, request, started.token);
      }
    }

    if (!interpretation) throw new HttpsError('unavailable', 'AI analysis could not finish.');

    const response: BenchmarkSavedAnalysis = { version: 1, requestId: request.requestId, signature: started.fingerprint,
      sourceRevision: request.sourceRevision, eventCreatedAt: started.eventCreatedAt, activityIds: request.activityIds,
      reference: request.reference, autoAlignTime: request.autoAlignTime, language: request.language,
      generatedAtMs: deps.now(), evidence: request.evidence, interpretation };

    await deps.store.finish(uid, request, started.token, response);

    return response;
  } catch (error) {
    if (reservation && !charged) await deps.release(reservation).catch(() => undefined);
    await deps.store.finish(uid, request, started.token, null).catch(() => undefined);

    if (error instanceof HttpsError) throw error;
    throw new HttpsError('unavailable', charged ? 'Analysis could not finish. Check the same request or generate again.' : 'Analysis could not start. Try again.');
  } finally {
    try { logger.info('[BenchmarkAnalysis] Generation ended.', { model: ASSISTANT_MODEL_NAME, charged, attempts, meteredAttempts,
      inputTokens, outputTokens, thoughtsTokens, durationMs: Math.max(0, deps.now() - start) }); }
    catch { /* Diagnostics cannot affect the request result. */ }
  }
}

export const generateBenchmarkAnalysis = onCall({ region: FUNCTIONS_MANIFEST.generateBenchmarkAnalysis.region,
  secrets: FUNCTION_SECRET_BINDINGS.generateBenchmarkAnalysis, cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true,
  memory: '2GiB', timeoutSeconds: 180, concurrency: 10, maxInstances: 10 },
request => runGenerateBenchmarkAnalysis(request.data, request));
