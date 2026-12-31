import { z } from 'zod';
import { benchmarkEvidenceInputSchema } from '../../../shared/benchmark-evidence-snapshot';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../shared/callable-policy';
import { saveBenchmarkEvidence } from './benchmark-evidence-store';

export const prepareBenchmarkEvidence = onCall({ region: FUNCTIONS_REGION, cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true, memory: '256MiB', timeoutSeconds: 30, concurrency: 10, maxInstances: 10 }, async request => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to prepare comparison evidence.');
  enforceAppCheck(request);
  const parsed = z.strictObject({ input: benchmarkEvidenceInputSchema, sourceDigest: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(request.data);

  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid comparison evidence.');
  const saved = await saveBenchmarkEvidence(request.auth.uid, parsed.data.input, 'app', { expectedDigest: parsed.data.sourceDigest });

  return { preparedAtMs: saved.preparedAtMs };
});
