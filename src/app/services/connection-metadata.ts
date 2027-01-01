import { catchError, defer, EMPTY, merge, Observable, shareReplay, switchMap, takeUntil, tap, timeout, TimeoutError, timer } from 'rxjs';
import { FirebaseError } from 'firebase/app';
import type { ServiceNames } from '@sports-alliance/sports-lib';
import type { AppUserServiceMetaInterface } from '../models/app-user.interface';
import type { FirestoreDocumentDataOptions } from '../firebase/firestore';
import type { LoggerService } from './logger.service';

type Metadata = AppUserServiceMetaInterface | undefined;

type SnapshotState = 'none' | 'cache' | 'pending' | 'server';

const VERIFY_AFTER_MS = 10_000;
const FIRST_RESULT_MS = 15_000;

export class ConnectionOwnerChanged extends Error {
  readonly code = 'cancelled';
}

function safeReadCode(error: Error): string {
  if (error instanceof TimeoutError) return 'deadline-exceeded';

  if (!(error instanceof FirebaseError)) return 'unknown';
  const normalized = error.code.replace(/^firestore\//, '');

  return ['permission-denied', 'unauthenticated', 'deadline-exceeded', 'unavailable', 'aborted',
    'cancelled', 'resource-exhausted', 'failed-precondition', 'internal'].includes(normalized) ? normalized : 'unknown';
}

type ConnectionDiagnostic = {
  stage: 'initial' | 'live';
  source: 'listener' | 'lite' | 'processing';
  outcome: 'failed' | 'confirmed';
  error?: Error;
  read?: {
    elapsedMs: number;
    fallbackStarted: boolean;
    lastSnapshot: SnapshotState;
    fallbackErrorCode?: string;
  };
};

export function reportConnectionMetadata(
  logger: Pick<LoggerService, 'captureMessage'>,
  provider: ServiceNames,
  { stage, source, outcome, error, read }: ConnectionDiagnostic,
): void {
  if (error instanceof ConnectionOwnerChanged) return;
  const code = outcome === 'failed' ? safeReadCode(error) : 'ok';

  try {
    logger.captureMessage(outcome === 'failed' ? 'Service connection status unavailable' : 'Service connection metadata confirmed', {
      level: outcome === 'failed' ? 'error' : 'info',
      fingerprint: ['connection-metadata', provider, stage, source, outcome, code],
      tags: {
        connection_provider: provider, connection_stage: stage, connection_source: source,
        connection_result: outcome, connection_code: code,
      },
      contexts: read ? { connectionRead: read } : undefined,
    });
  } catch { /* Reporting cannot prevent a confirmed read or Retry. */ }
}

/** Race only the first confirmation. The original listener owns all subsequent updates. */
export function watchConnectionMetadata(
  provider: ServiceNames,
  listen: (onMetadata: FirestoreDocumentDataOptions['onSnapshotMetadata']) => Observable<Metadata>,
  verify: () => Observable<Metadata>,
  logger: Pick<LoggerService, 'captureMessage'>,
): Observable<Metadata> {
  return defer(() => {
    const started = Date.now();
    let lastSnapshot: SnapshotState = 'none';
    let verifying = false;
    let confirmed = false;
    let fallbackError: Error | undefined;

    function report(source: 'listener' | 'lite', outcome: ConnectionDiagnostic['outcome'], error?: Error): void {
      reportConnectionMetadata(logger, provider, {
        stage: confirmed ? 'live' : 'initial', source, outcome, error,
        read: {
          elapsedMs: Math.min(86_400_000, Math.max(0, Date.now() - started)),
          fallbackStarted: verifying, lastSnapshot,
          ...(fallbackError != null && { fallbackErrorCode: safeReadCode(fallbackError) }),
        },
      });
    }

    const watch$ = defer(() => listen(metadata => {
      lastSnapshot = metadata.hasPendingWrites ? 'pending' : metadata.fromCache ? 'cache' : 'server';
    })).pipe(
      tap({
        next: () => { if (!confirmed && verifying) report('listener', 'confirmed'); },
        error: error => report('listener', 'failed', error),
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    const fallback$ = timer(VERIFY_AFTER_MS).pipe(
      switchMap(() => {
        verifying = true;

        return verify();
      }),
      catchError((error: Error) => {
        const code = safeReadCode(error);

        if (error instanceof ConnectionOwnerChanged || code === 'permission-denied' || code === 'unauthenticated') {
          report('lite', 'failed', error);
          throw error;
        }

        // A failed backup read must not shorten the listener's first-result window.
        fallbackError = error;

        return EMPTY;
      }),
      tap(() => report('lite', 'confirmed')),
      // Even confirmed absence cancels a pending Lite result, including a late failure.
      takeUntil(watch$),
    );

    return merge(watch$, fallback$).pipe(
      timeout({
        first: FIRST_RESULT_MS,
        with: () => {
          const error = fallbackError ?? new TimeoutError();
          report('lite', 'failed', error);
          throw error;
        },
      }),
      tap(() => {
        confirmed = true;
        fallbackError = undefined;
      }),
    );
  });
}
