import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { describe, expect, it, vi } from 'vitest';
import { AppHapticsService } from '../../services/app.haptics.service';
import { FEATURED_PRESS_REFERENCES, PRESS_COVERAGE_GROUPS } from './press-coverage.content';
import { PressPageComponent } from './press-page.component';

describe('PressPageComponent', () => {
  it('renders the four editorial features and navigates them with feedback only when the story changes', async () => {
    const selection = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PressPageComponent, MatIconTestingModule, NoopAnimationsModule],
      providers: [{ provide: AppHapticsService, useValue: { selection } }],
    }).compileComponents();
    const fixture: ComponentFixture<PressPageComponent> = TestBed.createComponent(PressPageComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const features = Array.from(page.querySelectorAll<HTMLButtonElement>('.feature-logo'));
    expect(page.querySelector('h1')?.textContent).toBe('Quantified Self in the wild');
    expect(features.map(button => button.getAttribute('aria-label'))).toEqual([
      'Show the5krunner', 'Show DC Rainmaker', 'Show Android Central', 'Show Frag Fitty',
    ]);
    expect(page.querySelector('.feature-text')?.textContent).toBe(FEATURED_PRESS_REFERENCES[0].title);
    expect(selection).not.toHaveBeenCalled();
    features[0].click();
    expect(selection).not.toHaveBeenCalled();
    page.querySelector<HTMLButtonElement>('button[aria-label="Next story"]')!.click();
    fixture.detectChanges();
    expect(page.querySelector('blockquote')?.textContent).toContain('quick analysis comparison of GPS tracks');
    expect(features[1].getAttribute('aria-pressed')).toBe('true');
    features[2].click();
    fixture.detectChanges();
    expect(page.querySelector('blockquote')?.textContent).toContain('the service we typically use to directly compare smartwatch fitness data.');
    expect(selection).toHaveBeenCalledTimes(2);
    const link = page.querySelector<HTMLAnchorElement>('.feature-source a')!;
    link.addEventListener('click', event => event.preventDefault());
    link.click();
    expect(selection).toHaveBeenCalledTimes(3);
    features[2].focus();
    expect(document.activeElement).toBe(features[2]);
    features[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(features[1]);
    expect(page.querySelector('blockquote')?.textContent).toContain('quick analysis comparison of GPS tracks');
    expect(selection).toHaveBeenCalledTimes(4);
  });

  it('keeps all 28 direct sources and recommendations discoverable and filters the library without changing the feature', async () => {
    const selection = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PressPageComponent, MatIconTestingModule, NoopAnimationsModule],
      providers: [{ provide: AppHapticsService, useValue: { selection } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(PressPageComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const links = Array.from(page.querySelectorAll<HTMLAnchorElement>('.coverage-library a[href]'));
    const expected = PRESS_COVERAGE_GROUPS.flatMap(group => group.references.flatMap(reference => [reference.url, ...(reference.additionalLinks ?? []).map(link => link.url)]));
    expect(new Set(links.map(link => link.href))).toEqual(new Set(expected));
    expect(links).toHaveLength(28);
    expect(links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true);
    expect(page.querySelectorAll('.compact-field .reference-copy p')).toHaveLength(0);
    expect(page.querySelectorAll('.compact-field a[href]')).toHaveLength(10);
    const filters = Array.from(page.querySelectorAll<HTMLButtonElement>('.coverage-filters button'));
    filters[2].click();
    fixture.detectChanges();
    expect(page.querySelector('.coverage-library .section-heading .press-meta')?.textContent).toBe('10 links');
    expect(page.querySelectorAll('.coverage-group')).toHaveLength(1);
    expect(selection).toHaveBeenCalledOnce();
    filters[2].click();
    expect(selection).toHaveBeenCalledOnce();
    filters[0].click();
    fixture.detectChanges();
    const input = page.querySelector<HTMLInputElement>('input[aria-label="Search coverage"]')!;
    input.value = 'DC Rainmaker';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.querySelectorAll('.coverage-library a[href]')).toHaveLength(1);
    expect(page.querySelector('.coverage-library .section-heading .press-meta')?.textContent).toBe('1 link');
    input.value = 'no matching source';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.querySelector('.empty-coverage')?.textContent).toContain('No sources match that search.');
    expect(page.querySelector('.feature-text')?.textContent).toBe(FEATURED_PRESS_REFERENCES[0].title);
    expect(selection).toHaveBeenCalledTimes(2);
  });
});
