import { FullscreenOverlayContainer, OverlayContainer } from '@angular/cdk/overlay';
import { MAT_DIALOG_DEFAULT_OPTIONS } from '@angular/material/dialog';
import { MAT_MENU_DEFAULT_OPTIONS } from '@angular/material/menu';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppModule, QS_MENU_DEFAULT_OPTIONS } from './app.module';

describe('AppModule menu defaults', () => {
  it('exports the expected default menu options', () => {
    expect(QS_MENU_DEFAULT_OPTIONS).toEqual({
      overlayPanelClass: 'qs-menu-panel',
      hasBackdrop: true,
      overlapTrigger: false,
      xPosition: 'after',
      yPosition: 'below',
      backdropClass: 'cdk-overlay-transparent-backdrop'
    });
  });

  it('registers MAT_MENU_DEFAULT_OPTIONS in AppModule providers', () => {
    const providers = ((AppModule as any).ɵinj?.providers ?? []) as Array<any>;
    const menuProvider = providers.find((provider) => provider?.provide === MAT_MENU_DEFAULT_OPTIONS);

    expect(menuProvider).toBeTruthy();
    expect(menuProvider.useValue).toEqual(QS_MENU_DEFAULT_OPTIONS);
  });

  it('registers the fullscreen-aware overlay container in AppModule providers', () => {
    const providers = ((AppModule as any).ɵinj?.providers ?? []) as Array<any>;
    const overlayProvider = providers.find((provider) => provider?.provide === OverlayContainer);

    expect(overlayProvider).toBeTruthy();
    expect(overlayProvider.useClass).toBe(FullscreenOverlayContainer);
  });

  it('does not install a global dialog panel class that overrides Material dialog motion', () => {
    const providers = ((AppModule as any).ɵinj?.providers ?? []) as Array<any>;
    const dialogProvider = providers.find((provider) => provider?.provide === MAT_DIALOG_DEFAULT_OPTIONS);
    const stylesPath = resolve(process.cwd(), 'src/styles.scss');
    const styles = readFileSync(stylesPath, 'utf8');
    const overlays = readFileSync(resolve(process.cwd(), 'src/styles/_overlays.scss'), 'utf8');

    expect(dialogProvider).toBeFalsy();
    expect(styles + overlays).not.toContain('qs-dialog-container');
  });

  it('routes Material overlay surfaces through the shared app overlay token', () => {
    const stylesPath = resolve(process.cwd(), 'src/styles.scss');
    const styles = readFileSync(stylesPath, 'utf8') + readFileSync(resolve(process.cwd(), 'src/styles/_overlays.scss'), 'utf8');

    expect(styles).toContain('--qs-overlay-surface:');
    expect(styles).toContain('--mat-autocomplete-background-color: var(--qs-overlay-surface);');
    expect(styles).toContain('--mat-bottom-sheet-container-background-color: var(--qs-overlay-surface);');
    expect(styles).toContain('--mat-datepicker-calendar-container-background-color: var(--qs-overlay-surface);');
    expect(styles).toContain('--mat-dialog-container-color: var(--qs-overlay-surface);');
    expect(styles).toContain('--mat-menu-container-color: var(--qs-overlay-surface);');
    expect(styles).toContain('--mat-select-panel-background-color: var(--qs-overlay-surface);');
    expect(styles).toMatch(/@media \(max-width: bp\.\$bp-small-max\)\s*\{[^}]*\.cdk-overlay-pane\.qs-bottom-sheet-container \.mat-bottom-sheet-container\s*\{[^}]*width:\s*calc\(100vw - 16px\);/s);
    expect(styles).toMatch(/\.mat-mdc-dialog-surface\s*{[^}]*Documented Material overlay exception/s);
    expect(styles).toMatch(/\.mat-mdc-dialog-surface\s*{[^}]*border:\s*1px solid var\(--qs-glass-panel-border\);/s);
    expect(styles).toMatch(/\.mat-mdc-dialog-surface\s*{[^}]*box-shadow:\s*var\(--qs-overlay-shadow\) !important;/s);

    for (const selector of ['.mat-mdc-dialog-surface', '.mat-bottom-sheet-container']) {
      const surface = styles.slice(styles.indexOf(selector + ' {')).split('}')[0];

      expect(surface).toContain('--qs-overlay-surface: var(--qs-section-surface);');
      expect(surface).toContain('var(--qs-section-edge)');
    }

    expect(styles).toContain('--qs-overlay-section-bg: var(--mat-sys-surface-container-high);');
    expect(styles).toContain('--qs-overlay-section-border: var(--mat-sys-outline-variant);');
  });

  it('paints an opaque dark page background and keeps the CDK overlay container transparent', () => {
    const stylesPath = resolve(process.cwd(), 'src/styles.scss');
    const styles = readFileSync(stylesPath, 'utf8');

    expect(styles).toMatch(/body\.dark-theme\s*{[^}]*background-color:\s*var\(--mat-sys-surface\);/s);
    expect(styles).toMatch(/\.cdk-overlay-container\.dark-theme\s*{[^}]*background-color:\s*transparent;/s);

    const topLevelDarkThemeBlocks = Array.from(
      styles.matchAll(/^\.dark-theme\s*\{([\s\S]*?)^\}/gm),
      (match) => match[1]
    );

    expect(topLevelDarkThemeBlocks).toEqual(expect.arrayContaining([
      expect.stringMatching(/--mat-sys-surface:\s*#[\da-f]{6};/i),
    ]));
    expect(topLevelDarkThemeBlocks.some((block) => /(?:^|\n)\s*background-color\s*:/.test(block))).toBe(false);
  });
});
