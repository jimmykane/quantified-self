import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { describe, expect, it, vi } from 'vitest';
import { AppHapticsService } from '../../services/app.haptics.service';
import { FEATURED_PRESS_REFERENCES, PRESS_FIELD_REFERENCES, PRESS_PROVIDER_REFERENCES } from './press-coverage.content';
import { PressPageComponent } from './press-page.component';

describe('PressPageComponent', () => {
  it('renders the editorial spotlight and direct source links with feedback only on activation', async () => {
    const selection = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PressPageComponent, MatIconTestingModule, NoopAnimationsModule],
      providers: [{ provide: AppHapticsService, useValue: { selection } }],
    }).compileComponents();
    const fixture: ComponentFixture<PressPageComponent> = TestBed.createComponent(PressPageComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('h1')?.textContent).toBe('Quantified Self in the wild');
    expect(page.querySelector('blockquote')?.textContent).toContain('the service we typically use to directly compare smartwatch fitness data.');
    const links = Array.from(page.querySelectorAll<HTMLAnchorElement>('a[href]'));
    expect(links.length).toBeGreaterThan(0);

    for (const reference of [...FEATURED_PRESS_REFERENCES, ...PRESS_PROVIDER_REFERENCES, ...PRESS_FIELD_REFERENCES]) {
      expect(links.some(link => link.getAttribute('href') === reference.url)).toBe(true);
    }

    expect(links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true);
    expect(selection).not.toHaveBeenCalled();
    links[0].addEventListener('click', event => event.preventDefault());
    links[0].click();
    expect(selection).toHaveBeenCalledOnce();
  });
});
