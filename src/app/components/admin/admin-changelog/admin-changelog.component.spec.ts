import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AdminChangelogComponent } from './admin-changelog.component';
import { AppWhatsNewService, ChangelogPost } from '../../../services/app.whats-new.service';
import { LoggerService } from '../../../services/logger.service';
import { provideAnimations } from '@angular/platform-browser/animations';
import { signal, WritableSignal } from '@angular/core';
import { Timestamp } from 'app/firebase/firestore';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';

import { vi, expect } from 'vitest';

describe('AdminChangelogComponent', () => {
    let component: AdminChangelogComponent;
    let fixture: ComponentFixture<AdminChangelogComponent>;
    let whatsNewServiceSpy: any;
    let loggerServiceSpy: any;
    let changelogsSignal: WritableSignal<ChangelogPost[]>;
    let releaseChangelogAdminModeSpy: ReturnType<typeof vi.fn>;

    const mockChangelog: ChangelogPost = {
        id: '1',
        title: 'Test Version 1.0',
        description: 'Initial release',
        date: Timestamp.now(),
        type: 'major',
        version: '1.0.0',
        published: true
    };

    beforeEach(async () => {
        try {
            changelogsSignal = signal([mockChangelog]);

            releaseChangelogAdminModeSpy = vi.fn();
            whatsNewServiceSpy = {
                setAdminMode: vi.fn(),
                requestAdminMode: vi.fn(() => releaseChangelogAdminModeSpy),
                createChangelog: vi.fn(),
                updateChangelog: vi.fn(),
                deleteChangelog: vi.fn(),
                loadStatus: signal('live'),
                changelogs: changelogsSignal
            };

            loggerServiceSpy = {
                error: vi.fn()
            };

            await TestBed.configureTestingModule({
                imports: [AdminChangelogComponent],
                providers: [
                    provideAnimations(),
                    { provide: AppWhatsNewService, useValue: whatsNewServiceSpy },
                    { provide: LoggerService, useValue: loggerServiceSpy },
                    {
                        provide: ActivatedRoute,
                        useValue: {
                            snapshot: { paramMap: { get: () => null } },
                            params: of({})
                        }
                    }
                ]
            }).compileComponents();

            fixture = TestBed.createComponent(AdminChangelogComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
        } catch (e) {
            console.error('DEBUG TEST ERROR:', e);
            throw e;
        }
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should request scoped admin mode on init', () => {
        expect(whatsNewServiceSpy.requestAdminMode).toHaveBeenCalledOnce();
        expect(whatsNewServiceSpy.setAdminMode).not.toHaveBeenCalled();
    });

    it('should release scoped admin mode on destroy', () => {
        component.ngOnDestroy();
        expect(releaseChangelogAdminModeSpy).toHaveBeenCalledOnce();
        expect(whatsNewServiceSpy.setAdminMode).not.toHaveBeenCalled();
    });

    it('reports an unavailable admin list distinctly from an empty list', () => {
        changelogsSignal.set([]);
        whatsNewServiceSpy.loadStatus.set('unavailable');
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Changelog entries are temporarily unavailable.');
        expect(fixture.nativeElement.textContent).not.toContain('No changelog entries found.');
    });

    it('should list changelogs', () => {
        expect(component.changelogs().length).toBe(1);
        expect(component.changelogs()[0].title).toBe('Test Version 1.0');
    });

    it('should initialize form for new entry', () => {
        component.createNew();
        expect(component.isNew).toBe(true);
        expect(component.editingPost).toBeNull();
        expect(component.form.get('type')?.value).toBe('minor'); // Default
        expect(component.form.get('published')?.value).toBe(false);
    });

    it('should populate form for editing', () => {
        component.edit(mockChangelog);
        expect(component.isNew).toBe(false);
        expect(component.editingPost).toBe(mockChangelog);
        expect(component.form.get('title')?.value).toBe(mockChangelog.title);
        expect(component.form.get('version')?.value).toBe(mockChangelog.version);
        // Date check might need leniency depending on timezone/conversion, but roughly:
        expect(component.form.get('date')?.value).toBeTruthy();
    });

    it('should call createChangelog on save for new entry', async () => {
        component.createNew();
        component.form.patchValue({
            title: 'New Feature',
            description: 'Added something cool',
            date: new Date(),
            type: 'minor',
            version: '1.1.0',
            published: true
        });

        await component.save();

        expect(whatsNewServiceSpy.createChangelog).toHaveBeenCalled();
        const args = (whatsNewServiceSpy.createChangelog as any).mock.calls[0][0];
        expect(args.title).toBe('New Feature');
        expect(component.saving).toBe(false);
        expect(component.isNew).toBe(false); // Should reset
    });

    it('should call updateChangelog on save for existing entry', async () => {
        component.edit(mockChangelog);
        component.form.patchValue({
            title: 'Updated Title'
        });

        await component.save();

        expect(whatsNewServiceSpy.updateChangelog).toHaveBeenCalled();
        expect(whatsNewServiceSpy.updateChangelog).toHaveBeenCalledWith('1', expect.objectContaining({ title: 'Updated Title' }));
        expect(component.editingPost).toBeNull(); // Should reset
    });

    it('should create preview post when date is a string', () => {
        component.form.patchValue({
            date: '2025-02-07'
        });

        const preview = component.previewPost;
        expect(preview.date).toBeInstanceOf(Timestamp);
        expect(Number.isNaN(preview.date.toDate().getTime())).toBe(false);
    });

    it('should normalize timestamp-like date objects when editing', () => {
        const rawTimestampPost: ChangelogPost = {
            ...mockChangelog,
            date: { seconds: 1735689600 } as unknown as Timestamp
        };

        component.edit(rawTimestampPost);
        expect(component.form.get('date')?.value instanceof Date).toBe(true);
    });

    it('should validate form before saving', async () => {
        component.createNew();
        component.form.patchValue({ title: '' }); // Invalid

        await component.save();

        expect(whatsNewServiceSpy.createChangelog).not.toHaveBeenCalled();
    });

    it('should block save when date cannot be normalized', async () => {
        component.createNew();
        component.form.patchValue({
            title: 'New Feature',
            description: 'Added something cool',
            date: { unexpected: true },
            type: 'minor',
            version: '1.1.0',
            published: true
        });

        await component.save();

        expect(whatsNewServiceSpy.createChangelog).not.toHaveBeenCalled();
        expect(component.form.get('date')?.hasError('invalid')).toBe(true);
    });

    it('should delete a changelog', async () => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        await component.delete(mockChangelog);

        expect(whatsNewServiceSpy.deleteChangelog).toHaveBeenCalledWith('1');
    });
});
