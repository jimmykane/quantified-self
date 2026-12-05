import { isAndroidBeta } from 'app/firebase/android-beta';
import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Observable } from 'rxjs';
import { map, distinctUntilChanged } from 'rxjs/operators';
import { AppAuthService } from '../authentication/app.auth.service';
import { AppUserService } from './app.user.service';
import {
    UserSummariesSettingsInterface,
    AppThemes
} from '@sports-alliance/sports-lib';
import { AppUserUtilities } from '../utils/app.user.utilities';
import equal from 'fast-deep-equal';
import {
    AppMapSettingsInterface,
    AppChartSettingsInterface,
    AppMyTracksSettings,
    AppEventDetailsSettingsInterface,
    AppEventLapSportFamily,
    AppHealthWorkspaceSettingsInterface,
    AppUserInterface,
    APP_HEALTH_WORKSPACE_METRICS,
    APP_HEALTH_WORKSPACE_RANGES,
    TrainingWorkspacePreferences,
} from '../models/app-user.interface';
import {
    isEventLapSportFamily,
    normalizeEventDetailsSettings,
    normalizeEventLapMetricTypes,
} from '../helpers/event-lap-table-columns.helper';
import {
    normalizeTrainingSportShortcuts,
    TRAINING_SPORT_SHORTCUT_LIMIT,
} from '../helpers/training-sport-visibility.helper';
import { isTrainingDestinationId } from '@shared/training-disciplines';

import { LoggerService } from './logger.service';
import { normalizeHealthHighlightSources, normalizeHealthMetricSources } from '../helpers/health-highlight-preferences.helper';

@Injectable({
    providedIn: 'root'
})
export class AppUserSettingsQueryService {
    private authService = inject(AppAuthService);
    private userService = inject(AppUserService);
    private logger = inject(LoggerService);
    private plansViewWrites: Promise<void> = Promise.resolve();

    /**
     * Base user stream, distinct until the user object identity modification or deep content change.
     * However, we primarily use this to derive granular settings.
     */
    private user$ = this.authService.user$ as Observable<AppUserInterface | null>;

    /**
     * Chart Settings Signal
     * Only emits when user.settings.chartSettings deeply changes.
     */
    public readonly chartSettings = toSignal(
        this.user$.pipe(
            map(user => (user?.settings?.chartSettings ?? {}) as AppChartSettingsInterface),
            distinctUntilChanged((prev, curr) => equal(prev, curr))
        ),
        { initialValue: {} as AppChartSettingsInterface }
    );

    /**
     * Map Settings Signal
     * Only emits when user.settings.mapSettings deeply changes.
     */
    public readonly mapSettings = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.mapSettings ?? {} as AppMapSettingsInterface),
            distinctUntilChanged((prev, curr) => equal(prev, curr))
        ),
        { initialValue: {} as AppMapSettingsInterface }
    );

    /**
     * Unit Settings Signal
     * Only emits when user.settings.unitSettings deeply changes.
     */
    public readonly unitSettings = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.unitSettings ?? AppUserUtilities.getDefaultUserUnitSettings()),
        ),
        { initialValue: AppUserUtilities.getDefaultUserUnitSettings() }
    );

    /**
     * My Tracks Settings Signal (for TracksComponent)
     */
    public readonly myTracksSettings = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.myTracksSettings ?? {} as AppMyTracksSettings),
            distinctUntilChanged((prev, curr) => equal(prev, curr))
        ),
        { initialValue: {} as AppMyTracksSettings }
    );

    /**
     * Summaries Settings Signal
     */
    public readonly summariesSettings = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.summariesSettings ?? {} as UserSummariesSettingsInterface),
            distinctUntilChanged((prev, curr) => equal(prev, curr))
        ),
        { initialValue: {} as UserSummariesSettingsInterface }
    );

    /**
     * Event-detail display preferences, such as the sport-specific Laps table columns.
     */
    public readonly eventDetailsSettings = toSignal(
        this.user$.pipe(
            map(user => normalizeEventDetailsSettings(user?.settings?.eventDetailsSettings)),
            distinctUntilChanged((prev, curr) => equal(prev, curr))
        ),
        { initialValue: normalizeEventDetailsSettings(null) }
    );

    /**
     * App Theme Signal (from settings)
     * Note: AppThemeService handles the actual logic, but this exposes the setting itself.
     */
    public readonly appThemeSetting = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.appSettings?.theme),
            distinctUntilChanged()
        ),
        { initialValue: undefined }
    );

    /**
     * Last Seen Changelog Date Signal
     */
    public readonly lastSeenChangelogDate = toSignal(
        this.user$.pipe(
            map(user => user?.settings?.appSettings?.lastSeenChangelogDate),
            distinctUntilChanged()
        ),
        { initialValue: undefined }
    );

    /**
     * Persists non-metric Training workspace preferences directly to the
     * account-owned settings document. The expected UID prevents a queued UI
     * write from crossing an account switch.
     */
    public async updateTrainingWorkspacePreferences(
        expectedUserUID: string,
        preferences: Partial<TrainingWorkspacePreferences>,
    ): Promise<void> {
        if (!expectedUserUID) {
            throw new Error('A signed-in account and Training preference are required.');
        }
        const normalizedPreferences = this.normalizeTrainingWorkspacePreferences(preferences);
        if (normalizedPreferences.plansView !== undefined) {
            // Shared across route instances, so a closed page cannot overwrite a newer choice.
            const write = this.plansViewWrites.then(() => this.writeTrainingWorkspacePreferences(expectedUserUID, normalizedPreferences));
            this.plansViewWrites = write.catch(() => undefined);
            return write;
        }
        return this.writeTrainingWorkspacePreferences(expectedUserUID, normalizedPreferences);
    }

    private async writeTrainingWorkspacePreferences(
        expectedUserUID: string,
        normalizedPreferences: Partial<TrainingWorkspacePreferences>,
    ): Promise<void> {
        const user = await this.getCurrentUser();
        if (!user?.uid || user.uid !== expectedUserUID) {
            throw new Error('The signed-in account changed before the Training preference could be saved.');
        }

        this.logger.info('[AppUserSettingsQueryService] Updating Training workspace preferences.', {
            preferredDestination: normalizedPreferences.preferredDestination ?? null,
            shortcutMode: normalizedPreferences.sportShortcuts === null
                ? 'automatic'
                : Array.isArray(normalizedPreferences.sportShortcuts) ? 'fixed' : null,
            shortcutCount: Array.isArray(normalizedPreferences.sportShortcuts)
                ? normalizedPreferences.sportShortcuts.length
                : 0,
        });
        return this.userService.updateUserProperties(user, {
            settings: {
                appSettings: {
                    trainingWorkspace: normalizedPreferences,
                },
            },
        }).catch(err => {
            this.logger.error('[AppUserSettingsQueryService] Failed to update Training workspace preferences.', err);
            throw err;
        });
    }

    private normalizeTrainingWorkspacePreferences(
        preferences: Partial<TrainingWorkspacePreferences>,
    ): Partial<TrainingWorkspacePreferences> {
        if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
            throw new Error('A Training workspace preference map is required.');
        }
        const supportedKeys = new Set<keyof TrainingWorkspacePreferences>([
            'preferredDestination',
            'plansView',
            'sportShortcuts',
        ]);
        if (Object.keys(preferences).some(key => !supportedKeys.has(key as keyof TrainingWorkspacePreferences))) {
            throw new Error('The Training workspace preference is not supported.');
        }

        const normalized: Partial<TrainingWorkspacePreferences> = {};
        if (Object.prototype.hasOwnProperty.call(preferences, 'plansView')) {
            if (preferences.plansView !== 'plans' && preferences.plansView !== 'standalone') {
                throw new Error('The Training Plans view is not supported.');
            }
            normalized.plansView = preferences.plansView;
        }
        if (Object.prototype.hasOwnProperty.call(preferences, 'preferredDestination')) {
            if (!isTrainingDestinationId(preferences.preferredDestination)) {
                throw new Error('The Training destination is not supported.');
            }
            normalized.preferredDestination = preferences.preferredDestination;
        }
        if (Object.prototype.hasOwnProperty.call(preferences, 'sportShortcuts')) {
            if (
                Array.isArray(preferences.sportShortcuts)
                && preferences.sportShortcuts.length > TRAINING_SPORT_SHORTCUT_LIMIT
            ) {
                throw new Error(`Choose no more than ${TRAINING_SPORT_SHORTCUT_LIMIT} Training sport shortcuts.`);
            }
            const sportShortcuts = normalizeTrainingSportShortcuts(preferences.sportShortcuts);
            if (sportShortcuts === undefined) {
                throw new Error('Training sport shortcuts must be automatic or a non-empty unique supported list.');
            }
            normalized.sportShortcuts = sportShortcuts;
        }
        if (Object.keys(normalized).length === 0) {
            throw new Error('A signed-in account and Training preference are required.');
        }
        return normalized;
    }

    /**
     * Persists the complete Health workspace selection as one account-owned
     * preference. Writing metric and range together prevents concurrent UI
     * changes from replacing one another. The expected UID fences queued
     * selections across sign-out or an account switch.
     */
    public async updateHealthWorkspacePreferences(
        expectedUserUID: string,
        preferences: Required<Pick<AppHealthWorkspaceSettingsInterface, 'metric' | 'range'>>
            & Pick<AppHealthWorkspaceSettingsInterface, 'highlightSources' | 'metricSources'>,
    ): Promise<void> {
        if (
            !expectedUserUID
            || !APP_HEALTH_WORKSPACE_METRICS.includes(preferences.metric)
            || !APP_HEALTH_WORKSPACE_RANGES.includes(preferences.range)
        ) {
            throw new Error('A signed-in account and supported Health metric and range are required.');
        }
        const highlightSources = normalizeHealthHighlightSources(preferences.highlightSources);
        if (preferences.highlightSources !== undefined && !equal(highlightSources, preferences.highlightSources)) {
            throw new Error('Supported opaque Health highlight source selections are required.');
        }
        const metricSources = normalizeHealthMetricSources(preferences.metricSources);
        if (preferences.metricSources !== undefined && !equal(metricSources, preferences.metricSources)) {
            throw new Error('Supported opaque Health metric source selections are required.');
        }
        const normalized = {
            metric: preferences.metric,
            range: preferences.range,
            ...(Object.keys(highlightSources).length ? { highlightSources } : {}),
            ...(Object.keys(metricSources).length ? { metricSources } : {}),
        };
        const user = await this.getCurrentUser();
        if (!user?.uid || user.uid !== expectedUserUID) {
            throw new Error('The signed-in account changed before the Health workspace preferences could be saved.');
        }

        this.logger.info('[AppUserSettingsQueryService] Updating Health workspace preferences.');
        return this.userService.updateUserProperties(user, {
            settings: {
                appSettings: {
                    healthWorkspace: normalized,
                },
            },
        }).catch(err => {
            this.logger.error('[AppUserSettingsQueryService] Failed to update Health workspace preferences.', err);
            throw err;
        });
    }

    /**
     * Updates My Tracks settings by merging the provided partial settings.
     * Handles missing 'settings' or 'myTracksSettings' on the user object internally.
     */
    public async updateMyTracksSettings(settings: Partial<AppMyTracksSettings>): Promise<void> {
        const currentSettings = this.myTracksSettings();
        const hasChanges = Object.keys(settings).some(key => !equal(settings[key as keyof AppMyTracksSettings], currentSettings[key as keyof AppMyTracksSettings]));
        if (!hasChanges) {
            return;
        }

        this.logger.info(`[AppUserSettingsQueryService] Updating My Tracks Settings:`, settings);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update My Tracks Settings. No user logged in.`);
            return;
        }

        const updatedSettings = {
            myTracksSettings: settings
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] My Tracks Settings updated successfully.`))
            .catch(err => this.logger.error(`[AppUserSettingsQueryService] Failed to update My Tracks Settings:`, err));
    }

    /**
     * Updates Map settings by merging the provided partial settings.
     */
    public async updateMapSettings(settings: Partial<AppMapSettingsInterface>): Promise<void> {
        if (isAndroidBeta) return;
        const currentSettings = this.mapSettings();
        const hasChanges = Object.keys(settings).some(key => !equal(settings[key as keyof AppMapSettingsInterface], currentSettings[key as keyof AppMapSettingsInterface]));
        if (!hasChanges) {
            return;
        }

        this.logger.info(`[AppUserSettingsQueryService] Updating Map Settings:`, settings);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update Map Settings. No user logged in.`);
            return;
        }

        const updatedSettings = {
            mapSettings: settings
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] Map Settings updated successfully.`))
            .catch(err => this.logger.error(`[AppUserSettingsQueryService] Failed to update Map Settings:`, err));
    }

    /**
     * Updates Chart settings by merging the provided partial settings.
     * Serialized same-setting callers can force a write when the read signal may
     * still represent an earlier queued value.
     */
    public async updateChartSettings(
        settings: Partial<AppChartSettingsInterface>,
        options: { force?: boolean; expectedUserID?: string } = {},
    ): Promise<void> {
        if (!options.force) {
            const currentSettings = this.chartSettings();
            const hasChanges = Object.keys(settings).some(key =>
                !equal(
                    settings[key as keyof AppChartSettingsInterface],
                    currentSettings[key as keyof AppChartSettingsInterface],
                )
            );
            if (!hasChanges) {
                return;
            }
        }

        this.logger.info(`[AppUserSettingsQueryService] Updating Chart Settings:`, settings);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update Chart Settings. No user logged in.`);
            throw new Error('Sign in to save chart settings.');
        }
        if (options.expectedUserID !== undefined && user.uid !== options.expectedUserID) {
            throw new Error('The signed-in account changed before chart settings could be saved.');
        }

        const updatedSettings = {
            chartSettings: settings
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] Chart Settings updated successfully.`))
            .catch(err => {
                this.logger.error(`[AppUserSettingsQueryService] Failed to update Chart Settings:`, err);
                throw err;
            });
    }

    /**
     * Updates Summaries settings by merging the provided partial settings.
     */
    public async updateSummariesSettings(settings: Partial<UserSummariesSettingsInterface>): Promise<void> {
        const currentSettings = this.summariesSettings();
        const hasChanges = Object.keys(settings).some(key => !equal(settings[key as keyof UserSummariesSettingsInterface], currentSettings[key as keyof UserSummariesSettingsInterface]));
        if (!hasChanges) {
            return;
        }

        this.logger.info(`[AppUserSettingsQueryService] Updating Summaries Settings:`, settings);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update Summaries Settings. No user logged in.`);
            return;
        }

        const updatedSettings = {
            summariesSettings: settings
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] Summaries Settings updated successfully.`))
            .catch(err => this.logger.error(`[AppUserSettingsQueryService] Failed to update Summaries Settings:`, err));
    }

    /**
     * Stores the visible metric columns for one Event Details Laps sport family.
     */
    public async updateLapTableColumns(
        sportFamily: AppEventLapSportFamily | string,
        selectedMetricTypes: string[],
    ): Promise<void> {
        if (!isEventLapSportFamily(sportFamily)) {
            throw new Error('Lap table columns must use a supported sport family.');
        }

        const normalizedMetricTypes = normalizeEventLapMetricTypes(selectedMetricTypes);
        if (normalizedMetricTypes === null) {
            throw new Error('Lap table columns must be selected from the supported event metrics.');
        }

        const currentMetricTypes = this.eventDetailsSettings()
            .lapTableColumnsBySportFamily?.[sportFamily];
        if (equal(currentMetricTypes, normalizedMetricTypes)) {
            return;
        }

        const user = await this.getCurrentUser();
        if (!user) {
            throw new Error('Sign in to save lap table columns.');
        }

        const updatedSettings: AppEventDetailsSettingsInterface = {
            lapTableColumnsBySportFamily: {
                [sportFamily]: normalizedMetricTypes,
            },
        };

        this.logger.info(`[AppUserSettingsQueryService] Updating ${sportFamily} lap table columns.`, {
            selectedMetricCount: normalizedMetricTypes.length,
        });
        return this.userService.updateUserProperties(user, {
            settings: { eventDetailsSettings: updatedSettings },
        })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] Lap table columns updated successfully.`))
            .catch(err => {
                this.logger.error(`[AppUserSettingsQueryService] Failed to update lap table columns:`, err);
                throw err;
            });
    }

    /**
     * Updates App Theme.
     */
    public async updateAppTheme(theme: string): Promise<void> {
        this.logger.info(`[AppUserSettingsQueryService] Updating App Theme:`, theme);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update App Theme. No user logged in.`);
            return;
        }

        const updatedSettings = {
            appSettings: {
                theme
            }
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] App Theme updated successfully.`))
            .catch(err => this.logger.error(`[AppUserSettingsQueryService] Failed to update App Theme:`, err));
    }

    /**
     * Updates Last Seen Changelog Date.
     */
    public async updateAppLastSeenChangelogDate(date: Date): Promise<void> {
        this.logger.info(`[AppUserSettingsQueryService] Updating Last Seen Changelog Date:`, date);
        const user = await this.getCurrentUser();
        if (!user) {
            this.logger.warn(`[AppUserSettingsQueryService] Cannot update Last Seen Changelog Date. No user logged in.`);
            return;
        }

        const updatedSettings = {
            appSettings: {
                lastSeenChangelogDate: date
            }
        };

        return this.userService.updateUserProperties(user, { settings: updatedSettings })
            .then(() => this.logger.info(`[AppUserSettingsQueryService] Last Seen Changelog Date updated successfully.`))
            .catch(err => this.logger.error(`[AppUserSettingsQueryService] Failed to update Last Seen Changelog Date:`, err));
    }

    /**
     * Transforms a theme string to an AppThemes enum.
     */
    public transformToUserAppTheme(theme: string): AppThemes {
        switch (theme) {
            case 'light':
                return AppThemes.Normal;
            case 'dark':
                return AppThemes.Dark;
            default:
                return AppThemes.Normal;
        }
    }

    private async getCurrentUser() {
        // We get the latest user from the auth service synchronously if possible via getValue() if it was a BehaviorSubject,
        // but since it's an Observable, we take(1).
        // OR better: rely on the injected Auth object if possible, but keeping consistent with app flow:
        const { take } = await import('rxjs/operators');
        const { firstValueFrom } = await import('rxjs');
        return firstValueFrom(this.authService.user$.pipe(take(1)));
    }

}
