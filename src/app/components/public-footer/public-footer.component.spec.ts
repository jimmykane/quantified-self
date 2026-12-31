import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { AppHapticsService } from '../../services/app.haptics.service';
import { PublicFooterComponent } from './public-footer.component';
import { optionalTestElement } from '../../test-support/dom-elements';

describe('PublicFooterComponent', () => {
  let fixture: ComponentFixture<PublicFooterComponent>;
  const selection = vi.fn();

  beforeEach(async () => {
    selection.mockClear();
    await TestBed.configureTestingModule({
      declarations: [PublicFooterComponent],
      imports: [RouterTestingModule.withRoutes([]), MatButtonModule],
      providers: [{ provide: AppHapticsService, useValue: { selection } }],
    }).compileComponents();

    fixture = TestBed.createComponent(PublicFooterComponent);
    fixture.detectChanges();
  });

  it('links directly to the developer portal and gives feedback only on activation', () => {
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a[href="https://developers.quantified-self.io/"]');
    expect(link.textContent).toBe('Developers');
    expect(selection).not.toHaveBeenCalled();
    link.addEventListener('click', event => event.preventDefault());
    link.click();
    expect(selection).toHaveBeenCalledTimes(1);
  });

  it('shows the EU privacy statement and links to public data and privacy Help', () => {
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const trust: HTMLElement = fixture.nativeElement.querySelector('.public-footer__brand .public-footer__trust');
    expect(trust.textContent).toContain('Independently built. EU-hosted activity and health data.');
    expect(trust.textContent).toContain('We never sell your data.');
    const link = trust.querySelector<HTMLAnchorElement>('a[href="/help#data-and-privacy"]')!;
    expect(selection).not.toHaveBeenCalled();
    link.click();
    expect(selection).toHaveBeenCalledExactlyOnceWith();
  });

  it('renders product, support, legal, and company information', () => {
    const footer = optionalTestElement(fixture.nativeElement.querySelector('.public-footer'), HTMLElement);
    const text = footer?.textContent ?? '';

    expect(footer).toBeTruthy();
    expect(footer?.querySelector('a[href="/pricing"]')?.textContent).toContain('Explore membership');
    expect(footer?.querySelector('a[href="/press"]')?.textContent).toBe('Press & recognition');
    expect(text).toContain('Activity calendar');
    expect(text).toContain('Training analysis');
    expect(text).toContain('Training plans');
    expect(text).toContain('Training dashboard');
    expect(text).toContain('Activity map');
    expect(text).toContain('MCP server');
    expect(text).toContain('Wahoo integration');
    expect(footer?.querySelector('a[href="/features/activity-calendar"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/features/training-dashboard"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/features/training-plans"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/features/health"]')?.textContent).toBe('Health');
    expect(footer?.querySelector('a[href="/features/activity-map"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/features/mcp-server"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/integrations/wahoo"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/privacy"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/terms"]')).toBeTruthy();
    expect(footer?.querySelector('a[href="/policies"]')).toBeTruthy();
    const statusLink = optionalTestElement(footer?.querySelector('a[href="https://status.quantified-self.io"]'), HTMLAnchorElement);
    expect(statusLink).toBeTruthy();
    expect(statusLink?.textContent).toContain('System status');
    expect(statusLink?.target).toBe('_blank');
    expect(statusLink?.rel).toBe('noopener noreferrer');
    expect(text).not.toContain('contributors.');
    expect(text).not.toContain('provided without warranty');
    expect(text).toContain('AGPL-3.0-only');
    expect(
      footer?.querySelector('a[href="https://github.com/jimmykane/quantified-self"]'),
    ).toBeTruthy();
    expect(
      footer?.querySelector('a[href="https://github.com/jimmykane/quantified-self/blob/main/LICENSE"]'),
    ).toBeTruthy();
    expect(text).toContain('Help & support');
    expect(footer?.querySelector('.public-footer__operator')?.textContent).toBe('Quantified Self');
    expect(text).toContain('Kaloudi 15');
    expect(text).toContain('45500 Ioannina');
    expect(text).toContain('Greece');
    expect(text).toContain('support@quantified-self.io');
    expect(text).toContain('contact@quantified-self.io');
    expect(text).not.toMatch(/\bprivate\b/i);
    const supportLink = footer?.querySelector('a[href="mailto:support@quantified-self.io"]');
    const contactLink = footer?.querySelector('a[href="mailto:contact@quantified-self.io"]');
    expect(supportLink).toBeTruthy();
    expect(supportLink?.getAttribute('target')).toBeNull();
    expect(contactLink).toBeTruthy();
    expect(contactLink?.getAttribute('target')).toBeNull();
  });
});
