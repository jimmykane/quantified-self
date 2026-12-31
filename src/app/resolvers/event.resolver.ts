import { getUserChartDataTypesToUse } from '../helpers/app-chart-data-types.helper';
import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, ResolveFn, Router, RouterStateSnapshot } from '@angular/router';
import { AppEventService } from '../services/app.event.service';
import { EventInterface, User } from '@sports-alliance/sports-lib';
import {
    DataAltitude,
    DataGPSAltitude,
    DataGrade,
    DataGradeSmooth,
    DataIBI,
    DataLatitudeDegrees,
    DataLongitudeDegrees,
    DataSpeed,
    DataStrydAltitude,
    DataGradeAdjustedSpeed,
    DataDistance,
} from '@sports-alliance/sports-lib';
import { map, switchMap, catchError, take } from 'rxjs/operators';
import { of, EMPTY } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAuthService } from '../authentication/app.auth.service';
import { LoggerService } from '../services/logger.service';
import { getAppNonUnitBasedChartDataTypes } from '../helpers/app-chart-data-types.helper';
import { EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES } from '../helpers/event-dive-profile.helper';

export interface EventResolverData {
    event: EventInterface | null;
    user: User | null;
    publicShare?: boolean;
    shareKind?: 'event' | 'comparison';
    openBenchmarkOnLoad?: boolean;
    loadError?: 'missing_params' | 'not_found' | 'unavailable';
}

function getRouteDataValue<T>(route: ActivatedRouteSnapshot, key: string): T | undefined {
    let currentRoute: ActivatedRouteSnapshot | null = route;

    while (currentRoute) {
        const routeData = (currentRoute as { data?: Record<string, unknown> }).data;

        if (routeData && Object.prototype.hasOwnProperty.call(routeData, key)) {
            return routeData[key] as T;
        }

        try {
            currentRoute = currentRoute.parent;
        } catch {
            currentRoute = null;
        }
    }

    return undefined;
}

export const eventResolver: ResolveFn<EventResolverData> = (
    route: ActivatedRouteSnapshot,
    _state: RouterStateSnapshot
) => {
    if (getRouteDataValue<boolean>(route, 'progressiveDetails')) return of(null);

    const eventService = inject(AppEventService);
    const authService = inject(AppAuthService);
    const router = inject(Router);
    const snackBar = inject(MatSnackBar);
    const logger = inject(LoggerService);

    const eventID = route.paramMap.get('eventID');
    const targetUserID = route.paramMap.get('userID');
    const publicShare = getRouteDataValue<boolean>(route, 'publicShare') === true;
    const shareKind = getRouteDataValue<'event' | 'comparison'>(route, 'shareKind');
    const openBenchmarkOnLoad = getRouteDataValue<boolean>(route, 'openBenchmarkOnLoad') === true;

    const publicFallback = (loadError: EventResolverData['loadError'], user: User | null = null): EventResolverData => ({
        event: null,
        user,
        publicShare,
        shareKind,
        openBenchmarkOnLoad,
        loadError,
    });

    if (!eventID || !targetUserID) {
        if (publicShare) {
            return of(publicFallback('missing_params'));
        }

        router.navigate(['/dashboard']);

        return EMPTY;
    }

    return authService.user$.pipe(
        take(1),
        switchMap((user: User | null) => {
            const dataTypes = [
                DataLatitudeDegrees.type,
                DataLongitudeDegrees.type,
                DataSpeed.type,
                DataGradeAdjustedSpeed.type,
                DataDistance.type,
                ...EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES,
            ];

            if (publicShare) {
                dataTypes.push(DataIBI.type);
            }

            if (user) {
                const userChartDataTypes = getUserChartDataTypesToUse(user);

                const nonUnitBasedDataTypes = getAppNonUnitBasedChartDataTypes(
                    user.settings.chartSettings.showAllData,
                    userChartDataTypes
                );

                nonUnitBasedDataTypes.forEach(t => {
                    if (!dataTypes.includes(t)) {
                        dataTypes.push(t);
                    }
                })

                const hasAltitudeChartType = nonUnitBasedDataTypes.some(t => [
                    DataAltitude.type,
                    DataGPSAltitude.type,
                    DataStrydAltitude.type,
                ].includes(t));

                if (hasAltitudeChartType) {
                    [DataGradeSmooth.type, DataGrade.type].forEach(t => {
                        if (!dataTypes.includes(t)) {
                            dataTypes.push(t);
                        }
                    });
                }
            }

            return eventService.getEventActivitiesAndSomeStreams(
                new User(targetUserID),
                eventID,
                dataTypes,
                publicShare && shareKind === 'event' ? { requirePublic: true } : undefined,
            ).pipe(
                take(1),
                map(event => ({ event, user }))
            );
        }),
        map(({ event, user }) => {
            if (event) {
                // Determine layout mode based on event data
                return { event, user, publicShare, shareKind, openBenchmarkOnLoad };
            } else {
                if (publicShare) {
                    return publicFallback('not_found', user);
                }

                snackBar.open('Event not found', 'Close', { duration: 3000 });
                router.navigate(['/dashboard']);

                return null;
            }
        }),
        catchError((error) => {
            logger.error('Error resolving event:', error);
            let message = 'Error loading event';

            if (
                error?.message?.includes('Missing or insufficient permissions')
                || error?.code === 'permission-denied'
                || error?.message?.includes('original source file')
            ) {
                message = 'Event data unavailable: original source files are missing or invalid.';
            }

            if (publicShare) {
                return of(publicFallback('unavailable'));
            }

            snackBar.open(message, 'Close', { duration: 5000 });
            router.navigate(['/dashboard']);

            return EMPTY;
        }),
        map(result => result as EventResolverData)
    );
};
