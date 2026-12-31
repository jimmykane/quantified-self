import { AppHapticsService } from '../../services/app.haptics.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WhatsNewDialogComponent } from './whats-new-dialog.component';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { AppUpdateService } from '../../services/app.update.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { MatDialogRef } from '@angular/material/dialog';
import { signal, type WritableSignal } from '@angular/core';
import { RouterTestingModule } from '@angular/router/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ChangelogLoadStatus, ChangelogPost } from '../../services/app.whats-new.service';

const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };

describe('WhatsNewDialogComponent', () => {
    let component: WhatsNewDialogComponent;
    let fixture: ComponentFixture<WhatsNewDialogComponent>;
    let changelogsSignal: WritableSignal<ChangelogPost[]>;
    let mockWhatsNewService: any;
    let mockUpdateService: any;
    let mockAnalyticsService: any;
    let mockDialogRef: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        // Create a signal for changelogs
        changelogsSignal = signal<ChangelogPost[]>([]);
        mockWhatsNewService = {
            markAsReadWhenLive: vi.fn(),
            loadStatus: signal<ChangelogLoadStatus>('live'),
            changelogs: changelogsSignal,
            isUnread: vi.fn().mockReturnValue(false)
        };

        // Create a signal for isUpdateAvailable
        const updateAvailableSignal = signal(false);
        mockUpdateService = {
            isUpdateAvailable: updateAvailableSignal,
            activateUpdate: vi.fn(),
            setUpdateAvailable: (val: boolean) => updateAvailableSignal.set(val) // Helper for tests
        };

        mockAnalyticsService = {
            logEvent: vi.fn()
        };

        mockDialogRef = {
            close: vi.fn()
        };

        await TestBed.configureTestingModule({
            imports: [WhatsNewDialogComponent, RouterTestingModule, NoopAnimationsModule],
            providers: [
                { provide: AppHapticsService, useValue: haptics },
                { provide: AppWhatsNewService, useValue: mockWhatsNewService },
                { provide: AppUpdateService, useValue: mockUpdateService },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: MatDialogRef, useValue: mockDialogRef }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(WhatsNewDialogComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('keeps absent updates silent and gives one feedback on dismiss', () => {
        component.reload();
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(mockUpdateService.activateUpdate).not.toHaveBeenCalled();
        component.close();
        expect(haptics.selection).toHaveBeenCalledOnce();
        expect(mockDialogRef.close).toHaveBeenCalledOnce();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('shows updates without device notification controls', () => {
        expect(fixture.nativeElement.querySelector('.header-text').textContent).toBe('Updates');
        expect(fixture.nativeElement.querySelector('app-whats-new-feed')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-notification-offer, app-notification-device-controls')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Notification settings');
    });

    it('requests a lifecycle-bound read marker for confirmed live notes on init', () => {
        expect(mockWhatsNewService.markAsReadWhenLive).toHaveBeenCalledOnce();
    });

    it('distinguishes an unavailable feed from a successfully loaded empty feed', () => {
        mockWhatsNewService.loadStatus.set('unavailable');
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Release notes are temporarily unavailable.');
        expect(fixture.nativeElement.textContent).not.toContain('No updates yet.');

        mockWhatsNewService.loadStatus.set('live');
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('No updates yet.');
    });

    it('should log click_whats_new event on init', () => {
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('click_whats_new');
    });

    it('should NOT show update banner when update is not available', () => {
        mockUpdateService.setUpdateAvailable(false);
        fixture.detectChanges();
        const banner = fixture.nativeElement.querySelector('.update-banner');
        expect(banner).toBeNull();
    });

    it('should show update banner when update is available', () => {
        mockUpdateService.setUpdateAvailable(true);
        fixture.detectChanges();
        const banner = fixture.nativeElement.querySelector('.update-banner');
        expect(banner).toBeTruthy();
        expect(banner.textContent).toContain('New version available');
    });

    it('should call activateUpdate when reload button is clicked', () => {
        mockUpdateService.setUpdateAvailable(true);
        fixture.detectChanges();

        const reloadBtn = fixture.nativeElement.querySelector('.update-banner button');
        reloadBtn.click();

        expect(mockUpdateService.activateUpdate).toHaveBeenCalled();
        expect(haptics.selection).toHaveBeenCalledOnce();
        expect(haptics.success).not.toHaveBeenCalled();
    });

    it('should show only the latest release as an open notification article', () => {
        const release: ChangelogPost = {
            id: 'release-1',
            title: 'Test release',
            description: 'Release details',
            date: new Date('2026-07-29T00:00:00Z'),
            type: 'minor',
            version: '1.0.0',
            published: true
        };

        changelogsSignal.set([release, { ...release, id: 'release-2', title: 'Previous release' }]);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('article.changelog-notification')).toHaveLength(1);
        expect(fixture.nativeElement.querySelector('h3').textContent).toContain(release.title);
        expect(fixture.nativeElement.querySelector('mat-expansion-panel')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Previous release');
    });
});
