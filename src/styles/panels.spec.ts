import { compile } from 'sass';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('shared panel elevation styles', () => {
  const panelStyles = readFileSync(resolve(process.cwd(), 'src/styles/_panels.scss'), 'utf8');
  const overlayStyles = readFileSync(resolve(process.cwd(), 'src/styles/_overlays.scss'), 'utf8');
  const surfaceStyles = readFileSync(resolve(process.cwd(), 'src/styles/_surface-primitives.scss'), 'utf8');

  it('keeps glass panels and default Material cards flat', () => {
    expect(panelStyles).toContain('--qs-card-shadow: none;');
    expect(panelStyles).toContain('--qs-overlay-shadow:');
    expect(panelStyles).toMatch(/\.qs-glass-card-panel\s*\{[^}]*box-shadow:\s*var\(--qs-card-shadow\)/s);
    expect(surfaceStyles).toMatch(/--mat-card-elevated-container-elevation:\s*var\(--qs-card-shadow\)/);
    expect(surfaceStyles).toMatch(/--mat-card-filled-container-elevation:\s*var\(--qs-card-shadow\)/);
    expect(surfaceStyles).toMatch(/--mat-card-outlined-container-elevation:\s*var\(--qs-card-shadow\)/);
    expect(panelStyles).not.toContain('--qs-glass-panel-shadow');
  });

  it('keeps recommended pricing accents independent of a panel-outline theme override', () => {
    const pricing = compile(resolve(process.cwd(), 'src/app/components/pricing/pricing.component.scss')).css;
    const publicPricing = compile(resolve(process.cwd(), 'src/app/components/public-pricing/public-pricing.component.scss')).css;
    const card = pricing.match(/\.products-grid \.product-card\s*\{([^}]+)\}/)?.[1];
    const proCard = pricing.match(/\.products-grid \.product-card\.pro-card\s*\{([^}]+)\}/)?.[1];

    expect(card).toContain('border: 1px solid var(--qs-panel-outline-color, var(--qs-section-edge));');
    expect(card).toContain('background: var(--qs-section-surface);');
    expect(proCard).toContain('border: 2px solid var(--mat-sys-primary);');
    expect(proCard).not.toContain('--qs-panel-outline-color');
    expect(publicPricing).toMatch(/\.pro-card\s*\{[^}]*border-color: var\(--mat-sys-primary\);/);
  });

  it('lets shared statistic cards retain their semantic accent under both panel themes', () => {
    const cards = readFileSync(resolve(process.cwd(), 'src/styles/_cards.scss'), 'utf8');

    expect(cards).toContain('--qs-card-bottom-border: var(--space-1) solid var(--app-stat-status-color);');
    expect(panelStyles.match(/&\.app-stat-card\s*\{[^}]*border-bottom:\s*var\(--qs-card-bottom-border,/g)).toHaveLength(2);
  });

  it('reserves the stronger token for floating overlay surfaces', () => {
    for (const selector of [
      '.mat-bottom-sheet-container',
      '.mat-mdc-dialog-surface',
      '.mat-mdc-menu-panel.qs-menu-panel',
      '.mat-datepicker-content',
      '.mat-mdc-select-panel.qs-config-submenu',
    ]) {
      const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(overlayStyles).toMatch(
        new RegExp(`${escapedSelector}\\s*\\{[^}]*box-shadow:\\s*var\\(--qs-overlay-shadow\\)`, 's'),
      );
    }
  });

  it('keeps long menus inside the viewport with one scroll owner instead of clipping their controls', () => {
    const panel = overlayStyles.match(/\.mat-mdc-menu-panel\.qs-menu-panel\s*\{([^}]+)\}/s)![1];
    const content = overlayStyles.match(/\.mat-mdc-menu-panel\.qs-menu-panel \.mat-mdc-menu-content\s*\{([^}]+)\}/s)![1];
    expect(panel).toContain('max-height: calc(100dvh - 16px)');
    expect(panel).toContain('overflow-y: auto !important');
    expect(panel).toContain('overscroll-behavior-y: contain');
    expect(panel).not.toContain('overflow: hidden');
    expect(content).toContain('overflow: visible');
    expect(content).toContain('max-height: none');
  });
});
