import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import type { BenchmarkAnalysisRequest, BenchmarkSavedAnalysis } from '../../../shared/benchmark-analysis';
import { classifyBenchmarkAnalysisOperation, createBenchmarkAnalysisStore, type BenchmarkAnalysisStore } from '../assistant/benchmark-analysis-store';
import { BenchmarkEvidenceReadError } from '../events/benchmark-evidence-context';
import { assertConnectionAuthorityInTransaction, readAccessGeneration, McpContentWriteError, type McpContentWriteInput } from './content-write.service';
import { decodeBenchmarkEventRef, decodeBenchmarkSnapshotRef, readBenchmarkContext } from './benchmark.service';
import { BENCHMARK_INPUTS, BENCHMARK_READ_SCOPE, BENCHMARK_WRITE_SCOPE, type BenchmarkNativeAnalysisResult, type BenchmarkNativeAnalysisStatus } from './benchmark.schemas';
import { McpDataError } from './data.service';

const REQUIRED_SCOPES = [BENCHMARK_READ_SCOPE, BENCHMARK_WRITE_SCOPE] as const;
const GENERATION_DEADLINE_MS = 90_000;

interface NativeAnalysisDependencies {
  db: FirebaseFirestore.Firestore;
  now: () => number;
  authorize: (access: McpContentWriteInput) => Promise<void>;
  authorizeTransaction: (access: McpContentWriteInput, tx: FirebaseFirestore.Transaction) => Promise<void>;
  generate: (uid: string, request: BenchmarkAnalysisRequest, store: BenchmarkAnalysisStore, abortSignal: AbortSignal) => Promise<BenchmarkSavedAnalysis>;
}

function productionDependencies(): NativeAnalysisDependencies {
  const db = admin.firestore();
  const authority = { db, now: Date.now };

  return { ...authority, authorize: async access => { await readAccessGeneration(authority, access, REQUIRED_SCOPES); },
    authorizeTransaction: (access, tx) => assertConnectionAuthorityInTransaction(authority, tx, access, REQUIRED_SCOPES),
    generate: async (uid, request, store, abortSignal) => {
      const { generateBenchmarkAnalysisForOwner } = await import('../assistant/benchmark-analysis-callable');

      return generateBenchmarkAnalysisForOwner(uid, request, { store, abortSignal });
    } };
}

function requirePermission(access: McpContentWriteInput): void {
  if (access.assistantConversationId || REQUIRED_SCOPES.some(scope => !access.scopes.includes(scope))) {
    throw new McpDataError('invalid_request', 'Device comparison read and create permissions are required for native QS AI generation.');
  }
}

// A client operation UUID is private to the authorized connection and grant, and cannot collide with an in-app request.
function requestIdForOperation(access: McpContentWriteInput, eventId: string, mutationId: string): string {
  const hex = createHash('sha256').update(JSON.stringify(['mcp-native-benchmark', access.uid, access.connectionId, access.grantId ?? null, eventId, mutationId])).digest('hex');

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type EvidenceContext = Awaited<ReturnType<typeof readBenchmarkContext>>;

async function contextFor(access: McpContentWriteInput, eventId: string, deps: NativeAnalysisDependencies): Promise<EvidenceContext> {
  return readBenchmarkContext(access, eventId, { db: deps.db, authorize: () => deps.authorize(access) }, true);
}

function operationStatus(context: EvidenceContext, comparisonRef: string, mutationId: string, requestId: string, now: number): BenchmarkNativeAnalysisStatus {
  const operation = classifyBenchmarkAnalysisOperation(context.analysisState, context.nativeReuseState, context.eventCreatedAt, requestId, now);

  return { comparisonRef, mutationId, ...operation, savedReportCurrent: operation.savedReportAvailable && currentReportMatches(context),
    creditCost: operation.status === 'saved' ? 1 : operation.status === 'failed' || operation.status === 'reused' ? 0 : null };
}

function withInterpretation(status: BenchmarkNativeAnalysisStatus, context: EvidenceContext): BenchmarkNativeAnalysisResult {
  return { ...status, savedInterpretation: status.savedReportCurrent ? context.savedAnalysis?.interpretation ?? null : null };
}

function translateError(error: Error): never {
  if (error instanceof McpDataError) throw error;

  if (error instanceof McpContentWriteError) throw new McpDataError(error.code, error.message);

  if (error instanceof BenchmarkEvidenceReadError) throw new McpDataError('detail_not_available', error.message);

  if (error instanceof HttpsError) {
    if (error.code === 'aborted' || error.code === 'unavailable' || error.code === 'deadline-exceeded') {
      throw new McpDataError('temporarily_unavailable', 'Native QS analysis did not confirm completion. Check the operation status with the exact mutationId before any retry.');
    }

    if (['failed-precondition', 'invalid-argument', 'permission-denied', 'resource-exhausted'].includes(error.code)) {
      throw new McpDataError('invalid_request', error.message);
    }
  }

  throw error;
}

function currentReportMatches(context: EvidenceContext): boolean {
  return context.savedReportCurrent && !!context.compatibleAnalysis?.interpretation && !!context.savedAnalysis;
}

export async function generateNativeBenchmarkAnalysis(access: McpContentWriteInput, injected?: NativeAnalysisDependencies): Promise<BenchmarkNativeAnalysisResult> {
  requirePermission(access);
  const input = BENCHMARK_INPUTS.generate_benchmark_analysis.parse(access.arguments);
  const eventId = decodeBenchmarkEventRef(access, input.comparisonRef);
  const ref = decodeBenchmarkSnapshotRef(access, eventId, input.snapshotRef);
  const requestId = requestIdForOperation(access, eventId, input.mutationId);
  const deps = injected ?? productionDependencies();

  try {
    await deps.authorize(access);
    const context = await contextFor(access, eventId, deps);
    await context.assertStable(true);
    const existing = operationStatus(context, input.comparisonRef, input.mutationId, requestId, deps.now());

    if (existing.status !== 'not_found') return withInterpretation(existing, context);
    const selected = context.selected;

    if (ref.historical || context.status !== 'current' || !selected || ref.signature !== selected.signature || !selected.sourceDigest) {
      throw new McpDataError('invalid_request', 'Current comparison evidence is required. Read the comparison again or prepare its evidence in Quantified Self.');
    }

    const hasCurrentReport = currentReportMatches(context);

    if (!input.regenerate && hasCurrentReport && input.language !== undefined && input.language !== context.savedAnalysis?.language) {
      throw new McpDataError('invalid_request', 'A different-language report would replace the current report. Explicitly approve replacement with regenerate=true before spending one QS Assistant credit.');
    }

    const request: BenchmarkAnalysisRequest = { eventId, requestId, activityIds: selected.activityIds, sourceRevision: selected.sourceRevision,
      sourceDigest: selected.sourceDigest, reference: selected.reference, autoAlignTime: selected.autoAlignTime,
      language: input.language ?? context.savedAnalysis?.language ?? 'en', evidence: selected.evidence };

    const store = createBenchmarkAnalysisStore(() => deps.db, deps.now, {
      eventCreatedAt: selected.eventCreatedAt, measuredAtMs: selected.preparedAtMs, preparedUpdateTime: context.preparedUpdateTime,
      savedResultSignature: context.savedResultSignature, reuseExisting: !input.regenerate || !hasCurrentReport,
      authorize: (_database, tx) => deps.authorizeTransaction(access, tx),
    });

    const readResult = async () => {
      const after = await contextFor(access, eventId, deps);
      await after.assertStable(true);

      return withInterpretation(operationStatus(after, input.comparisonRef, input.mutationId, requestId, deps.now()), after);
    };

    try {
      if (!input.regenerate && hasCurrentReport) await store.recordReuse(access.uid, request);
      else await deps.generate(access.uid, request, store, AbortSignal.timeout(GENERATION_DEADLINE_MS));
    } catch (error) {
      // A parallel execution of the same operation may have settled its receipt after our initial read.
      if (error instanceof HttpsError && (error.code === 'aborted' || error.code === 'failed-precondition')) {
        const settled = await readResult();

        if (settled.status === 'reused' || settled.status === 'saved') return settled;
      }

      throw error;
    }

    return await readResult();
  } catch (error) { return translateError(error instanceof Error ? error : new Error('Native benchmark analysis failed.')); }
}

export async function getNativeBenchmarkAnalysisStatus(access: McpContentWriteInput, injected?: NativeAnalysisDependencies): Promise<BenchmarkNativeAnalysisStatus> {
  requirePermission(access);
  const input = BENCHMARK_INPUTS.get_benchmark_analysis_status.parse(access.arguments);
  const eventId = decodeBenchmarkEventRef(access, input.comparisonRef);
  const requestId = requestIdForOperation(access, eventId, input.mutationId);
  const deps = injected ?? productionDependencies();

  try {
    await deps.authorize(access);
    const context = await contextFor(access, eventId, deps);
    await context.assertStable(true);

    return operationStatus(context, input.comparisonRef, input.mutationId, requestId, deps.now());
  } catch (error) { return translateError(error instanceof Error ? error : new Error('Native benchmark analysis failed.')); }
}
