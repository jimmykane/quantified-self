import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { isConnectionHistoryRunId, type ConnectionHistoryRun } from '../connection-history/model';
import { pushDependencies } from './runtime';
import { historyNotificationResult, sendHistoryCompletion } from './history-service';

export const sendHistoryImportNotification = onDocumentWritten({
  document: 'connectionHistoryImports/{runId}', region: FUNCTIONS_REGION, memory: '256MiB',
  timeoutSeconds: 30, minInstances: 0, maxInstances: 2, concurrency: 20, retry: true,
  secrets: FUNCTION_SECRET_BINDINGS.sendHistoryImportNotification,
}, async event => {
  const run = event.data?.after.data() as ConnectionHistoryRun | undefined;
  const before = event.data?.before.data() as ConnectionHistoryRun | undefined;

  // Filter unrelated checkpoint writes without configuration, credential or database reads.
  if (!run || before?.processed !== false || before.userID !== run.userID || run.id !== event.params.runId
    || !isConnectionHistoryRunId(run.id) || !historyNotificationResult(run)) return;

  try {
    await sendHistoryCompletion(run.id, run, pushDependencies('history', getFirestore(), !!run.notification));
  } catch {
    // Platform retry can recover preparation failures; a committed claim always prevents another send.
    logger.error('[HistoryImportPush]', { telemetryVersion: 1, outcome: 'failed' });
    throw new Error('History import notification preparation or bookkeeping failed.');
  }
});
