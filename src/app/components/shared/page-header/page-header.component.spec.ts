import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { PageHeaderComponent } from './page-header.component';
import { requireTestElement } from '../../../test-support/dom-elements';

@Component({
  standalone: true,
  imports: [PageHeaderComponent],
  template: `
    <app-page-header
      [title]="title"
      titleId="test-page-title"
      [eyebrow]="eyebrow"
      [subtitle]="subtitle"
      [headingLevel]="headingLevel"
      [variant]="variant"
      [status]="status"
      [leadingIcon]="leadingIcon"
      [leadingAction]="leadingAction">
      @if (showProjectedLeading) {
        <button pageHeaderLeading type="button">Open calendar</button>
      }
      @if (showActions) {
        <button pageHeaderActions type="button">Action</button>
      }
      @if (showTitleActions) {
        <button pageHeaderTitleActions type="button">Sources</button>
      }
    </app-page-header>
  `,
})
class PageHeaderHostComponent {
  title: string | null = 'Training';
  eyebrow: string | null = '28-day training analysis';
  subtitle: string | null = 'Data through Thursday, 6 August 2026';
  headingLevel: 1 | 2 = 1;
  variant: 'route' | 'compact' = 'route';
  status: 'pending' | 'warning' | null = null;
  leadingIcon: string | null = null;
  leadingAction = false;
  showProjectedLeading = true;
  showTitleActions = false;
  showActions = true;
}

describe('PageHeaderComponent', () => {
  async function createFixture(): Promise<ComponentFixture<PageHeaderHostComponent>> {
    await TestBed.configureTestingModule({ imports: [PageHeaderHostComponent] }).compileComponents();
    const fixture = TestBed.createComponent(PageHeaderHostComponent);
    fixture.detectChanges();

    return fixture;
  }

  it('projects optional title actions beside the heading without moving the main actions', async () => {
    const fixture = await createFixture();
    expect(fixture.nativeElement.querySelector('[pageHeaderTitleActions]')).toBeNull();
    fixture.componentInstance.showTitleActions = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.qs-page-header__title-row [pageHeaderTitleActions]')?.textContent)
      .toBe('Sources');
    expect(fixture.nativeElement.querySelector('.qs-page-header__actions [pageHeaderActions]')?.textContent)
      .toBe('Action');
  });

  it('leaves the main action area empty when controls belong to the title row', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.showActions = false;
    fixture.componentInstance.showTitleActions = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.qs-page-header__actions')?.textContent?.trim()).toBe('');
    expect(fixture.nativeElement.querySelector('.qs-page-header__title-actions button')?.textContent).toBe('Sources');
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toBe('Training');
    expect(fixture.nativeElement.querySelector('.qs-page-header__subtitle')?.textContent)
      .toBe('Data through Thursday, 6 August 2026');
  });

  it('renders a route heading with contextual copy and projected controls', async () => {
    const fixture = await createFixture();
    const header = requireTestElement(fixture.nativeElement.querySelector('.qs-page-header'), HTMLElement);

    expect(header.getAttribute('aria-labelledby')).toBe('test-page-title');
    expect(header.querySelector('.qs-page-header__eyebrow')?.textContent?.trim()).toBe('28-day training analysis');
    const title = header.querySelector('h1#test-page-title');
    expect(title?.textContent?.trim()).toBe('Training');
    expect(title?.classList).toContain('qs-page-header__title');
    expect(header.querySelector('.qs-page-header__subtitle')?.textContent?.trim())
      .toBe('Data through Thursday, 6 August 2026');
    expect(header.querySelector('[pageHeaderLeading]')?.textContent?.trim()).toBe('Open calendar');
    expect(header.querySelector('[pageHeaderActions]')?.textContent?.trim()).toBe('Action');
  });

  it('renders compact warning status as an alert with a level-two heading', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.title = 'Derived metrics update failed';
    fixture.componentInstance.eyebrow = null;
    fixture.componentInstance.subtitle = 'Some values may be out of date.';
    fixture.componentInstance.headingLevel = 2;
    fixture.componentInstance.variant = 'compact';
    fixture.componentInstance.status = 'warning';
    fixture.detectChanges();

    const header = requireTestElement(fixture.nativeElement.querySelector('.qs-page-header'), HTMLElement);
    expect(header.getAttribute('role')).toBe('alert');
    expect(header.classList).toContain('qs-page-header--compact');
    expect(header.querySelector('.qs-page-header__status-icon')?.textContent?.trim()).toBe('error_outline');
    const title = header.querySelector('h2#test-page-title');
    expect(title?.textContent?.trim()).toBe('Derived metrics update failed');
    expect(title?.classList).toContain('qs-page-header__title');
  });

  it('tightens the title-row gap for a leading action without changing the projected control', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.leadingAction = true;
    fixture.detectChanges();

    const titleRow = requireTestElement(fixture.nativeElement.querySelector('.qs-page-header__title-row'), HTMLElement);
    expect(titleRow.classList).toContain('qs-page-header__title-row--leading-action');
    expect(titleRow.querySelector('[pageHeaderLeading]')?.textContent?.trim()).toBe('Open calendar');
  });

  it('renders a shared static leading icon independently from heading semantics', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.leadingIcon = 'monitoring';
    fixture.componentInstance.headingLevel = 2;
    fixture.componentInstance.showProjectedLeading = false;
    fixture.detectChanges();

    const header = requireTestElement(fixture.nativeElement.querySelector('.qs-page-header'), HTMLElement);
    expect(header.querySelector('.qs-page-header__leading-icon')?.textContent?.trim()).toBe('monitoring');
    expect(header.querySelector('h2#test-page-title')?.textContent?.trim()).toBe('Training');
  });
});
