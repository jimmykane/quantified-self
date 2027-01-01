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
  return readBenchmarkContext(access, eventId, { db: deps.db, authorize: () => deps.authorize(access) });
}

function operationStatus(context: EvidenceContext, comparisonRef: string, mutationId: string, requestId: string, now: number): BenchmarkNativeAnalysisStatus {
  const operation = classifyBenchmarkAnalysisOperation(context.analysisState, context.eventCreatedAt, requestId, now);

  return { comparisonRef, mutationId, ...operation, savedReportCurrent: operation.savedReportAvailable && currentReportMatches(context),
    creditCost: operation.status === 'saved' ? 1 : operation.status === 'failed' ? 0 : null };
}

function withInterpretation(status: BenchmarkNativeAnalysisStatus, context: EvidenceContext): BenchmarkNativeAnalysisResult {
  return { ...status, savedInterpretation: status.savedReportCurrent ? context.savedAnalysis?.interpretation ?? null : null };
}

function reusedResult(comparisonRef: string, mutationId: string, context: EvidenceContext, expectedRequestId?: string): BenchmarkNativeAnalysisResult {
  const available = !!context.savedAnalysis && (expectedRequestId === undefined || context.savedAnalysis.requestId === expectedRequestId);

  return withInterpretation({ comparisonRef, mutationId, status: 'reused', creditCost: 0,
    savedReportAvailable: available, savedReportCurrent: available && currentReportMatches(context) }, context);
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

function currentReportMatches(context: EvidenceContext, language?: BenchmarkAnalysisRequest['language']): boolean {
  return context.savedReportCurrent && !!context.compatibleAnalysis?.interpretation && !!context.savedAnalysis
    && (language === undefined || context.savedAnalysis.language === language);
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

    if (!input.regenerate && currentReportMatches(context, input.language)) return reusedResult(input.comparisonRef, input.mutationId, context);

    const request: BenchmarkAnalysisRequest = { eventId, requestId, activityIds: selected.activityIds, sourceRevision: selected.sourceRevision,
      sourceDigest: selected.sourceDigest, reference: selected.reference, autoAlignTime: selected.autoAlignTime,
      language: input.language ?? context.savedAnalysis?.language ?? 'en', evidence: selected.evidence };

    const store = createBenchmarkAnalysisStore(() => deps.db, deps.now, {
      eventCreatedAt: selected.eventCreatedAt, measuredAtMs: selected.preparedAtMs, preparedUpdateTime: context.preparedUpdateTime,
      savedResultSignature: context.savedResultSignature, reuseExisting: !input.regenerate || !currentReportMatches(context),
      authorize: (_database, tx) => deps.authorizeTransaction(access, tx),
    });

    const result = await deps.generate(access.uid, request, store, AbortSignal.timeout(GENERATION_DEADLINE_MS));
    const after = await contextFor(access, eventId, deps);
    await after.assertStable(true);

    if (result.requestId !== requestId) return reusedResult(input.comparisonRef, input.mutationId, after, result.requestId);
    const status = operationStatus(after, input.comparisonRef, input.mutationId, requestId, deps.now());

    return withInterpretation(status, after);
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
