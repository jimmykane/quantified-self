import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';
import { SupportedActivitiesPageComponent } from './supported-activities-page.component';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

describe('SupportedActivitiesPageComponent', () => {
  it('renders all activity families and filters the expanded catalog by activity type', () => {
    TestBed.configureTestingModule({
      imports: [
        SupportedActivitiesPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
    });

    const fixture: ComponentFixture<SupportedActivitiesPageComponent> = TestBed.createComponent(SupportedActivitiesPageComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Quantified Self recognizes 284 activity types.');
    expect(fixture.nativeElement.querySelectorAll('.family-card')).toHaveLength(18);
    expect(fixture.nativeElement.querySelector('[data-family-id="motorized_group"]')?.textContent).toContain('Boating');

    const activityTypeList = requireTestElement(fixture.nativeElement.querySelector('.activity-type-list'), HTMLElement);
    const activityTypeChip = requireTestElement(activityTypeList.querySelector('mat-chip'), HTMLElement);
    expect(activityTypeList.getAttribute('role')).toBe('list');
    expect(activityTypeChip.getAttribute('role')).toBe('listitem');
    expect(activityTypeChip.hasAttribute('disableRipple')).toBe(true);

    fixture.componentInstance.onSearchQueryChange('wheel chair');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.family-card')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('[data-family-id="adaptive_mobility_group"]')?.textContent).toContain('Wheel Chair');
    expect(fixture.nativeElement.textContent).toContain('Showing 1 activity type in 1 matching group.');

    fixture.componentInstance.onSearchQueryChange('cycling');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-family-id="cycling_group"]')?.textContent).toContain('Hand Cycle');
    expect(fixture.componentInstance.searchResultSummary()).toMatch(
      /^Showing \d+ activity types in \d+ matching groups\.$/,
    );
    expect(fixture.nativeElement.textContent).not.toContain('activity types match your search.');
  });

  it('puts the catalog before concise, app-native supporting details', () => {
    TestBed.configureTestingModule({
      imports: [
        SupportedActivitiesPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
    });

    const fixture: ComponentFixture<SupportedActivitiesPageComponent> = TestBed.createComponent(SupportedActivitiesPageComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    const heroSection = requireTestElement(fixture.nativeElement.querySelector('.hero-section'), HTMLElement);
    const catalogSection = requireTestElement(fixture.nativeElement.querySelector('#activity-catalog'), HTMLElement);
    const specializedSection = optionalTestElement(fixture.nativeElement.querySelector('#specialized-surfaces-title')?.closest('section'), HTMLElement);
    const divingDetails = requireTestElement(fixture.nativeElement.querySelector('.diving-details-section'), HTMLElement);

    const helpLink = Array.from(divingDetails.querySelectorAll('a')).find(
      (link: HTMLAnchorElement) => link.textContent?.includes('Read dive details in Help'),
    ) as HTMLAnchorElement | undefined;

    expect(heroSection.querySelector('.hero-actions')).toBeNull();
    expect(
      heroSection.compareDocumentPosition(catalogSection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(catalogSection.compareDocumentPosition(specializedSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#event-details-title')).toBeNull();
    expect(fixture.nativeElement.querySelector('mat-expansion-panel')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.presentation-avatar')).toHaveLength(3);
    expect(divingDetails.querySelector('mat-card')).toBeTruthy();
    expect(divingDetails.querySelector('h2#diving-support-title')).toBeTruthy();
    expect(text).toContain('When you open an activity, you can see laps');
    expect(text).toContain('Laps appear when the activity includes lap data');
    expect(text).toContain('Swim Lengths when the data includes individual pool lengths');
    expect(text).toContain('Jumps appear when the activity includes jump events');
    expect(text).toContain('We do not estimate missing dive data');
    expect(helpLink).toBeTruthy();
    expect(helpLink?.getAttribute('href')).toContain('/help#supported-activities');
  });

  it('keeps a compact support card at the bottom after provider and dive details', () => {
    TestBed.configureTestingModule({
      imports: [
        SupportedActivitiesPageComponent,
        RouterTestingModule.withRoutes([]),
        NoopAnimationsModule,
        MatIconTestingModule,
      ],
    });

    const fixture: ComponentFixture<SupportedActivitiesPageComponent> = TestBed.createComponent(SupportedActivitiesPageComponent);
    fixture.detectChanges();

    const providerSection = requireTestElement(fixture.nativeElement.querySelector('.provider-section'), HTMLElement);
    const divingDetails = requireTestElement(fixture.nativeElement.querySelector('.diving-details-section'), HTMLElement);
    const supportDetails = requireTestElement(fixture.nativeElement.querySelector('.support-details-section'), HTMLElement);

    expect(supportDetails.querySelector('mat-card')).toBeTruthy();
    expect(supportDetails.querySelector('.support-level-grid')).toBeNull();
    expect(supportDetails.querySelector('h2#support-levels-title')).toBeTruthy();
    expect(supportDetails.textContent).toContain('What “supported” means');
    expect(providerSection.compareDocumentPosition(supportDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divingDetails.compareDocumentPosition(supportDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
