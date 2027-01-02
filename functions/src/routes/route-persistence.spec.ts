'use strict';

import { describe, expect, it } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';

import {
  buildRouteDocumentForWrite,
  getUserOwnedRouteFields,
} from './route-persistence';
import { FirestoreRouteJSON } from '../../../shared/app-route.interface';

describe('route-persistence', () => {
  it('preserves normalized delivery summaries from the existing route document', () => {
    const existingRouteDocument: FirestoreRouteJSON = {
      id: 'route-1',
      userID: 'user-1',
      name: 'Saved route',
      qsDeliveryRevision: { version: '001700000001.000000000', nameDigest: 'a'.repeat(64) },
      syncedDestinationServiceNames: [ServiceNames.SuuntoApp],
      deliverySummaries: [
        {
          serviceName: ServiceNames.GarminAPI,
          providerUserIds: ['garmin-user-2', '', 'garmin-user-1', 'garmin-user-2'],
          latestProviderUserId: 'garmin-user-2',
        },
        {
          serviceName: '',
        },
      ] as unknown as FirestoreRouteJSON['deliverySummaries'],
    };

    const routeDocument = buildRouteDocumentForWrite({
      routeId: 'route-1',
      userID: 'user-1',
      parsedPayload: {
        name: 'Parsed route',
        deliverySummaries: [{
          serviceName: ServiceNames.GarminAPI,
          providerUserIds: ['other-account'],
          latestProviderUserId: 'other-account',
        }],
      },
      existingRouteDocument,
      preserveImportedAt: true,
    });

    expect(routeDocument.qsDeliveryRevision).toEqual(existingRouteDocument.qsDeliveryRevision);
    expect(routeDocument.deliverySummaries).toEqual([{
      serviceName: ServiceNames.GarminAPI,
      providerUserIds: ['garmin-user-1', 'garmin-user-2'],
      latestProviderUserId: 'garmin-user-2',
      updatedAt: null,
    }]);
  });

  it('strips delivery summaries from user-owned route fields', () => {
    // SAFETY: this fixture intentionally supplies only the fields inspected by the route-field filter.
    expect(getUserOwnedRouteFields({
      id: 'route-1',
      userID: 'user-1',
      name: 'Saved route',
      qsDeliveryRevision: { version: '001700000001.000000000', nameDigest: 'a'.repeat(64) },
      preview: buildPreview(),
      previewReady: true,
      deliverySummaries: [{
        serviceName: ServiceNames.GarminAPI,
        providerUserIds: ['garmin-user-1'],
      }],
      syncedDestinationServiceNames: [ServiceNames.GarminAPI],
      customField: 'keep-me',
    } as FirestoreRouteJSON)).toEqual({
      name: 'Saved route',
      customField: 'keep-me',
    });
  });

  it('drops stale preview geometry when the new parsed payload has no preview', () => {
    const routeDocument = buildRouteDocumentForWrite({
      routeId: 'route-1',
      userID: 'user-1',
      parsedPayload: {
        name: 'Parsed without preview',
        routeCount: 0,
        waypointCount: 0,
        pointCount: 0,
        activityTypes: [],
        streamTypes: [],
        routes: [],
      } as FirestoreRouteJSON,
      existingRouteDocument: {
        id: 'route-1',
        userID: 'user-1',
        name: 'Existing route',
        preview: buildPreview(),
        previewReady: true,
        customNote: 'keep-me',
      } as FirestoreRouteJSON,
    });

    expect(routeDocument).not.toHaveProperty('preview');
    expect(routeDocument.previewReady).toBe(false);
    expect(routeDocument.customNote).toBe('keep-me');
  });
});

function buildPreview(): FirestoreRouteJSON['preview'] {
  return {
    version: 1,
    encoding: 'polyline5',
    precision: 5,
    sourcePointCount: 2,
    pointCount: 2,
    segments: [{
      sourcePointCount: 2,
      pointCount: 2,
      encodedPolyline: '_p~iF~ps|U_ulLnnqC',
    }],
  };
}
