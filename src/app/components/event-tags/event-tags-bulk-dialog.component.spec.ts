import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TestBed } from '@angular/core/testing';
import { ComponentFixture } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppHapticsService } from '../../services/app.haptics.service';
import { EventTagCatalogService } from '../../services/event-tag-catalog.service';
import { Auth } from 'app/firebase/auth';
import { describe, beforeEach, expect, it, vi } from 'vitest';

import { EventTagsBulkDialogComponent } from './event-tags-bulk-dialog.component';
import { requireTestElement, queryTestElements } from '../../test-support/dom-elements';

function autocompleteEvent(value: string): any {
  return { option: { value } };
}

describe('EventTagsBulkDialogComponent', () => {
  let component: EventTagsBulkDialogComponent;
  let fixture: ComponentFixture<EventTagsBulkDialogComponent>;
  let save: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;
  let snackbar: ReturnType<typeof vi.fn>;
  let dialogRef: { close: ReturnType<typeof vi.fn>; disableClose: boolean };
  let hapticsService: any;
  let listAllTags: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    save = vi.fn().mockResolvedValue({});
    close = vi.fn();
    snackbar = vi.fn();
    dialogRef = { close, disableClose: false };
    hapticsService = {
      selection: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };
    listAllTags = vi.fn().mockResolvedValue(['Historical', 'Race']);
    TestBed.configureTestingModule({
      imports: [EventTagsBulkDialogComponent, NoopAnimationsModule],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { selectedCount: 3, addSuggestions: ['Race'], removeSuggestions: ['Old'], save } },
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MatSnackBar, useValue: { open: snackbar } },
        { provide: AppHapticsService, useValue: hapticsService },
        { provide: EventTagCatalogService, useValue: { listAllTags } },
        { provide: Auth, useValue: { currentUser: { uid: 'owner-1' } } },
      ],
    });
    fixture = TestBed.createComponent(EventTagsBulkDialogComponent);
    component = fixture.componentInstance;
    (component as unknown as { snackBar: { open: typeof snackbar } }).snackBar = { open: snackbar };
    fixture.detectChanges();
  });

  it('gives one selection feedback on cancel and none while disabled', () => {
    component.isSaving.set(true); fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('button[mat-button]'), HTMLButtonElement);
    button.click();
    expect(hapticsService.selection).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    component.isSaving.set(false); fixture.detectChanges(); button.click();
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('uses activity language for the selected rows', () => {
    expect(fixture.nativeElement.textContent).toContain('Update activity tags');
    expect(fixture.nativeElement.textContent).toContain('3 selected activities');
  });

  it('includes saved tags among add suggestions without extra haptics', async () => {
    await fixture.whenStable();
    expect(listAllTags).toHaveBeenCalledWith('owner-1');
    expect(component.addSuggestions()).toEqual(['Historical', 'Race']);
    expect(component.removeSuggestions()).toEqual(['Old']);
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('stages separate add and remove changes and applies them', async () => {
    component.selectSuggestion('add', autocompleteEvent('Race'));
    component.selectSuggestion('remove', autocompleteEvent('Old'));

    await component.apply();

    expect(save).toHaveBeenCalledWith({ add: ['Race'], remove: ['Old'] });
    expect(close).toHaveBeenCalledWith(true);
    expect(hapticsService.success).toHaveBeenCalledOnce();
  });

  it('prevents the same tag from being added and removed', () => {
    component.selectSuggestion('add', autocompleteEvent('Race'));
    component.selectSuggestion('remove', autocompleteEvent('race'));

    expect(component.addTags()).toEqual(['Race']);
    expect(component.removeTags()).toEqual([]);
    expect(snackbar).toHaveBeenCalledWith(
      'A tag cannot be added and removed in the same update.', undefined, { duration: 2500 },
    );
  });

  it('clears the native autocomplete input after selecting a suggestion', () => {
    const input = requireTestElement(fixture.nativeElement.querySelector('input[placeholder="Add tag"]'), HTMLInputElement);
    input.value = 'Race';

    component.selectSuggestion('add', autocompleteEvent('Race'));

    expect(input.value).toBe('');
    expect(component.addInput()).toBe('');
  });

  it('applies the persisted tag length limit to both inputs', () => {
    const inputs = queryTestElements(fixture.nativeElement, 'input', HTMLInputElement);

    expect(inputs.map(input => input.maxLength)).toEqual([32, 32]);
  });

  it('prevents escape and backdrop close while applying bulk changes', async () => {
    let resolveSave!: (value: unknown) => void;
    save.mockImplementationOnce(() => new Promise(resolve => {
      resolveSave = resolve;
    }));
    component.selectSuggestion('add', autocompleteEvent('Race'));

    const applyPromise = component.apply();
    expect(component.isSaving()).toBe(true);
    expect(dialogRef.disableClose).toBe(true);

    resolveSave({});
    await applyPromise;

    expect(dialogRef.disableClose).toBe(false);
    expect(close).toHaveBeenCalledWith(true);
  });
});
