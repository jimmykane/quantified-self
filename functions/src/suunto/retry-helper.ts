
import * as logger from 'firebase-functions/logger';
import { getTokenData } from '../tokens';
import { extractRefreshFailureDetails } from '../service-auth-lifecycle';
import { isTerminalServiceAuthError } from '../shared/provider-operation-error';
import { SERVICE_NAME } from './constants';
import * as admin from 'firebase-admin';
import { SuuntoAPIAuth2ServiceTokenInterface } from '@sports-alliance/sports-lib';
import { isSuuntoOAuthRejection } from './authorization-recovery';

async function tokenForRequest(
    tokenDoc: admin.firestore.QueryDocumentSnapshot | admin.firestore.DocumentSnapshot,
    forceRefresh: boolean,
): Promise<SuuntoAPIAuth2ServiceTokenInterface> {
    try {
        return await getTokenData(tokenDoc, SERVICE_NAME, forceRefresh) as SuuntoAPIAuth2ServiceTokenInterface;
    } catch (error: any) {
        // A token-endpoint 403 did not test resource permission. Leave credential
        // handling to the coordinator and durable retry to the caller, including when the
        // initial expiry-based refresh fails before the first resource request.
        // OAuth SDK errors carry their HTTP status in output.statusCode. Do not
        // downgrade a terminal decision already made by the credential owner.
        const statusCode = extractRefreshFailureDetails(error).statusCode ?? error?.response?.statusCode;

        if (statusCode === 403 && !isTerminalServiceAuthError(error)) {
            throw Object.assign(new Error('Suunto token refresh was rejected; resource access was not retried.'), { statusCode: 503 });
        }

        throw error;
    }
}

/**
 * Retries one explicitly rejected OAuth resource request after same-account refresh.
 * Never wrap signed blob requests, refresh calls, or a complete multi-step upload.
 * 
 * @param tokenDoc The Firestore document snapshot of the token.
 * @param operation Receives the token and whether it is running after a successful forced refresh.
 * @param _contextDescription Legacy caller context; never logged because it may contain private identifiers.
 * @returns The result of the operation.
 * @throws The last error encountered if retries fail.
 */
export async function executeWithTokenRetry<T>(
    tokenDoc: admin.firestore.QueryDocumentSnapshot | admin.firestore.DocumentSnapshot,
    operation: (accessToken: string, token: SuuntoAPIAuth2ServiceTokenInterface, afterRefresh: boolean) => Promise<T>,
    _contextDescription: string
): Promise<T> {
    // First attempt: Get token without force refresh
    let serviceToken = await tokenForRequest(tokenDoc, false);

    try {
        return await operation(serviceToken.accessToken, serviceToken, false);
    } catch (e: any) {
        const statusCode = e?.statusCode ?? e?.response?.statusCode;
        const isAuthError = isSuuntoOAuthRejection(e);

        if (isAuthError) {
            logger.info('[SuuntoAuth] Resource request rejected; attempting one same-account refresh.', {
                statusCode: statusCode === 401 || statusCode === 403 ? statusCode : undefined,
            });

            const previousAccount = serviceToken.userName;
            serviceToken = await tokenForRequest(tokenDoc, true);

            if (previousAccount && serviceToken.userName !== previousAccount) {
                throw new Error('Suunto account changed during authorization recovery.');
            }

            return operation(serviceToken.accessToken, serviceToken, true);
        } else {
            // Preserve the original classification for other failures.
            throw e;
        }
    }
}
