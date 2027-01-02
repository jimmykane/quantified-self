import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { requireTestElement } from '../../../test-support/dom-elements';
import { SectionComponent } from './section.component';

@Component({
  standalone: true,
  imports: [SectionComponent],
  template: `
    <app-section [heading]="heading" headingId="example-title" aria-label="Example"
      [emphasis]="emphasis" icon="calendar_month" note="This month" flush>
      <a sectionTitleActions href="/calendar">Open calendar</a>
      <button sectionActions type="button" (click)="open = !open">{{ open ? 'Hide' : 'Show' }}</button>
      @if (open) { <p>Contents</p> }
      <span sectionFooter>Updated today</span>
    </app-section>
  `,
})
class SectionHost {
  heading: string | null = 'Calendar';
  emphasis: 'primary' | 'minimal' = 'primary';
  open = true;
}

describe('SectionComponent', () => {
  async function render() {
    await TestBed.configureTestingModule({ imports: [SectionHost] }).compileComponents();
    const fixture = TestBed.createComponent(SectionHost);
    fixture.detectChanges();

    return { fixture, root: requireTestElement(fixture.nativeElement, HTMLElement) };
  }

  it('keeps projected controls in the shared heading and outside the collapsible body', async () => {
    const { fixture, root } = await render();
    const section = requireTestElement(root.querySelector('app-section'), HTMLElement);
    const title = requireTestElement(section.querySelector('h2'), HTMLHeadingElement);
    expect(section.getAttribute('role')).toBe('region');
    expect(section.getAttribute('aria-labelledby')).toBe(title.id);
    expect(title.textContent).toBe('Calendar');
    expect(section.querySelector('header mat-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(section.querySelector('header .section-note')?.textContent).toBe('This month');
    expect(section.querySelector('.qs-page-header__title-row a')?.textContent).toBe('Open calendar');
    expect(section.querySelector('footer span')?.textContent).toBe('Updated today');
    const body = requireTestElement(section.querySelector('.qs-section-body--flush'), HTMLElement);
    expect(body.textContent?.trim()).toBe('Contents');
    const action = requireTestElement(section.querySelector('header button'), HTMLButtonElement);
    action.click();
    fixture.detectChanges();
    expect(body.matches(':empty')).toBe(true);
    expect(action.textContent).toBe('Show');
    action.click();
    fixture.detectChanges();
    expect(body.querySelector('p')).not.toBeNull();
  });

  it('changes emphasis without recreating the body or exposing a missing heading', async () => {
    const { fixture, root } = await render();
    const section = requireTestElement(root.querySelector('app-section'), HTMLElement);
    const content = section.querySelector('p');
    expect(section.dataset.emphasis).toBe('primary');
    fixture.componentInstance.emphasis = 'minimal';
    fixture.componentInstance.heading = null;
    fixture.detectChanges();
    expect(section.dataset.emphasis).toBe('minimal');
    expect(section.querySelector('header')).toBeNull();
    expect(section.hasAttribute('aria-labelledby')).toBe(false);
    expect(section.getAttribute('aria-label')).toBe('Example');
    expect(section.querySelector('p')).toBe(content);
  });
});
