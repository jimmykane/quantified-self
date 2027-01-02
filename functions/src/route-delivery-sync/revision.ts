import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ServiceNames } from '@sports-alliance/sports-lib';

interface RouteDeliverySourceSummaryRevisionLike {
    providerRouteId?: unknown;
    modifiedAt?: unknown;
    importedAt?: unknown;
}

export interface RouteDeliverySourceRevisionInput {
    providerRouteId: string;
    providerRouteModifiedAt: unknown;
    fallbackUpdatedAt: unknown;
}

export function buildRouteDeliverySourceRevisionKey(parts: {
    sourceServiceName: ServiceNames | string;
    providerRouteId?: string | null;
    providerRouteModifiedAt?: unknown;
    fallbackUpdatedAt?: unknown;
    fallbackRouteID: string;
}): string {
    const modifiedAt = toRevisionPart(parts.providerRouteModifiedAt);
    const fallbackUpdatedAt = toRevisionPart(parts.fallbackUpdatedAt);
    const providerRouteId = `${parts.providerRouteId || ''}`.trim();

    return [
        parts.sourceServiceName,
        providerRouteId || parts.fallbackRouteID,
        modifiedAt || fallbackUpdatedAt || parts.fallbackRouteID,
    ].join(':');
}

export function getRouteDeliverySourceRevisionInput(params: {
    sourceSummary?: RouteDeliverySourceSummaryRevisionLike | null;
    fallbackProviderRouteId?: unknown;
    fallbackProviderRouteModifiedAt?: unknown;
    routeImportedAt?: unknown;
    fallbackRouteID: string;
}): RouteDeliverySourceRevisionInput {
    return {
        providerRouteId: normalizeNonEmptyString(params.sourceSummary?.providerRouteId)
            || normalizeNonEmptyString(params.fallbackProviderRouteId)
            || params.fallbackRouteID,
        providerRouteModifiedAt: params.sourceSummary?.modifiedAt || params.fallbackProviderRouteModifiedAt || null,
        fallbackUpdatedAt: params.sourceSummary?.importedAt || params.routeImportedAt || null,
    };
}

export function buildRouteDeliverySourceRevisionKeyForRouteSource(params: {
    sourceServiceName: ServiceNames | string;
    sourceSummary?: RouteDeliverySourceSummaryRevisionLike | null;
    fallbackProviderRouteId?: unknown;
    fallbackProviderRouteModifiedAt?: unknown;
    routeImportedAt?: unknown;
    fallbackRouteID: string;
    qsDeliveryRevision?: Pick<QSRouteDeliveryRevision, 'version'> | null;
}): string {
    const revisionInput = getRouteDeliverySourceRevisionInput(params);

    const sourceKey = buildRouteDeliverySourceRevisionKey({
        sourceServiceName: params.sourceServiceName,
        providerRouteId: revisionInput.providerRouteId,
        providerRouteModifiedAt: revisionInput.providerRouteModifiedAt,
        fallbackUpdatedAt: revisionInput.fallbackUpdatedAt,
        fallbackRouteID: params.fallbackRouteID,
    });

    const version = qsRevisionVersionSchema.safeParse(params.qsDeliveryRevision?.version);

    return version.success ? `${sourceKey}:qs:${version.data}` : sourceKey;
}

function toRevisionPart(value: unknown): string | null {
    if (value instanceof Date && Number.isFinite(value.getTime())) {
        return `${value.getTime()}`;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return `${Math.floor(value)}`;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = new Date(value);

        return Number.isFinite(parsed.getTime()) ? `${parsed.getTime()}` : value.trim();
    }

    if (value && typeof value === 'object' && typeof (value as { toDate?: unknown }).toDate === 'function') {
        const date = (value as { toDate: () => Date }).toDate();

        return Number.isFinite(date.getTime()) ? `${date.getTime()}` : null;
    }

    if (value && typeof value === 'object' && typeof (value as { seconds?: unknown }).seconds === 'number') {
        const seconds = (value as { seconds: number }).seconds;

        return `${seconds * 1000}`;
    }

    return null;
}

function normalizeNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

const qsRevisionVersionSchema = z.string().regex(/^\d{12}\.\d{9}$/);
const qsRevisionSchema = z.object({ version: qsRevisionVersionSchema, nameDigest: z.string().regex(/^[a-f0-9]{64}$/) });

export type QSRouteDeliveryRevision = z.infer<typeof qsRevisionSchema>;

export function readQSRouteDeliveryRevision(value: QSRouteDeliveryRevision | null | undefined): QSRouteDeliveryRevision | null {
    const parsed = qsRevisionSchema.safeParse(value);

    return parsed.success ? parsed.data : null;
}

export function getRouteDeliveryNameDigest(name: string | null | undefined): string {
    return createHash('sha256').update((name || '').trim().replace(/\s+/g, ' ')).digest('hex');
}
