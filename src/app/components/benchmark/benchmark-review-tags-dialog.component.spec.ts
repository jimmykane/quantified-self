import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { AppHapticsService } from '../../services/app.haptics.service';
import { EventTagCatalogService } from '../../services/event-tag-catalog.service';

import {
  BenchmarkReviewTagsDialogComponent,
  BenchmarkReviewTagsDialogData,
} from './benchmark-review-tags-dialog.component';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

describe('BenchmarkReviewTagsDialogComponent', () => {
  let fixture: ComponentFixture<BenchmarkReviewTagsDialogComponent>;
  let component: BenchmarkReviewTagsDialogComponent;
  let dialogRefMock: { close: ReturnType<typeof vi.fn>; disableClose: boolean };
  let snackBarMock: { open: ReturnType<typeof vi.fn> };
  let dialogData: BenchmarkReviewTagsDialogData;

  beforeEach(async () => {
    dialogRefMock = { close: vi.fn(), disableClose: false };
    snackBarMock = { open: vi.fn() };
    dialogData = {
      title: 'Comparison tags',
      tags: [' firmware ', 'Firmware'],
      suggestions: ['Route', 'Publication'],
      save: vi.fn().mockResolvedValue(['firmware', 'route']),
    };

    await TestBed.configureTestingModule({
      imports: [BenchmarkReviewTagsDialogComponent, NoopAnimationsModule],
      providers: [
        { provide: MAT_DIALOG_DATA, useFactory: () => dialogData },
        { provide: MatDialogRef, useValue: dialogRefMock },
        { provide: MatSnackBar, useValue: snackBarMock },
        { provide: AppHapticsService, useValue: { success: vi.fn(), error: vi.fn() } },
        { provide: EventTagCatalogService, useValue: { listAllTags: vi.fn().mockResolvedValue([]) } },
        { provide: Auth, useValue: { currentUser: { uid: 'owner-1' } } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BenchmarkReviewTagsDialogComponent);
    component = fixture.componentInstance;
    (component as unknown as { snackBar: typeof snackBarMock }).snackBar = snackBarMock;
    fixture.detectChanges();
  });

  it('normalizes initial tags and stages chip input changes', () => {
    expect(component.stagedTags()).toEqual(['firmware']);
    expect(component.filteredSuggestions()).toEqual(['Publication', 'Route']);
    expect(component.hasChanges()).toBe(false);

    component.addTagFromInput({
      value: ' route ',
      chipInput: { clear: vi.fn() },
    } as never);
    component.removeTag('firmware');

    expect(component.stagedTags()).toEqual(['route']);
    expect(component.hasChanges()).toBe(true);
  });

  it('renders the Material chip remove icon for staged tags', () => {
    const removeButton = optionalTestElement(fixture.nativeElement.querySelector('mat-chip-row button[matChipRemove]'), HTMLButtonElement);
    const removeIcon = optionalTestElement(removeButton?.querySelector('mat-icon'), HTMLElement);

    expect(removeButton).toBeTruthy();
    expect(removeButton?.classList.contains('tag-remove-button')).toBe(true);
    expect(removeButton?.getAttribute('aria-label')).toBe('Remove firmware');
    expect(removeIcon).toBeTruthy();
    expect(removeIcon?.classList.contains('tag-remove-icon')).toBe(true);
    expect(removeIcon?.textContent?.trim()).toBe('close');
  });

  it('labels the shared chip grid with the active dialog context', () => {
    const chipGrid = optionalTestElement(fixture.nativeElement.querySelector('mat-chip-grid'), HTMLElement);

    expect(chipGrid?.getAttribute('aria-label')).toBe('Comparison tags');
  });

  it('exposes the persisted tag length limit on the input', () => {
    const input = requireTestElement(fixture.nativeElement.querySelector('input[placeholder="Add tag"]'), HTMLInputElement);

    expect(input.maxLength).toBe(32);
    expect(fixture.nativeElement.textContent).toContain('32 characters per tag');
  });

  it('saves staged tags and closes with normalized saved tags', async () => {
    component.addTagFromInput({
      value: ' route ',
      chipInput: { clear: vi.fn() },
    } as never);

    await component.apply();

    expect(dialogData.save).toHaveBeenCalledWith(['firmware', 'route']);
    expect(dialogRefMock.close).toHaveBeenCalledWith(['firmware', 'route']);
  });

  it('keeps the dialog open and shows snackbar when saving fails', async () => {
    dialogData.save = vi.fn().mockRejectedValue(new Error('write failed'));
    component.addTagFromInput({
      value: ' route ',
      chipInput: { clear: vi.fn() },
    } as never);

    await component.apply();

    expect(dialogData.save).toHaveBeenCalledWith(['firmware', 'route']);
    expect(dialogRefMock.close).not.toHaveBeenCalled();
    expect(snackBarMock.open).toHaveBeenCalledWith('write failed', undefined, { duration: 3000 });
    expect(component.isSaving()).toBe(false);
    expect(dialogRefMock.disableClose).toBe(false);
  });

  it('prevents escape and backdrop close while saving', async () => {
    let resolveSave!: (tags: string[]) => void;
    dialogData.save = vi.fn(() => new Promise<string[]>(resolve => {
      resolveSave = resolve;
    }));
    component.addTagFromInput({ value: 'route', chipInput: { clear: vi.fn() } } as never);

    const applyPromise = component.apply();
    expect(component.isSaving()).toBe(true);
    expect(dialogRefMock.disableClose).toBe(true);

    resolveSave(['firmware', 'route']);
    await applyPromise;

    expect(dialogRefMock.disableClose).toBe(false);
    expect(dialogRefMock.close).toHaveBeenCalledWith(['firmware', 'route']);
  });

  it('closes without saving when tags are unchanged', async () => {
    await component.apply();

    expect(dialogData.save).not.toHaveBeenCalled();
    expect(dialogRefMock.close).toHaveBeenCalledWith(null);
  });
});
