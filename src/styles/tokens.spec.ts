import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSource = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const declarations = (block: string) =>
  Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));

describe('shared design tokens', () => {
  const tokenStyles = readSource('src/styles/_tokens.scss');
  const globalStyles = readSource('src/styles.scss');
  const rootBlock = tokenStyles.match(/^:root\s*\{([^}]+)\}/m)![1];
  const filterHitBlock = tokenStyles.match(/@media \(max-width: bp\.\$bp-max-768\), \(pointer: coarse\)\s*\{\s*:root\s*\{([^}]+)\}/)![1];
  const phoneBlock = tokenStyles.match(/@media \(max-width: bp\.\$bp-max-640\)\s*\{\s*:root\s*\{([^}]+)\}/)![1];

  it('defines the documented spacing, radius, motion and text scales', () => {
    expect(declarations(rootBlock)).toEqual({
      '--space-0-5': '2px',
      '--space-1': '4px',
      '--space-2': '8px',
      '--space-3': '12px',
      '--space-4': '16px',
      '--space-5': '20px',
      '--space-6': '24px',
      '--space-8': '32px',
      '--space-12': '48px',
      '--radius-xs': '4px',
      '--radius-sm': '8px',
      '--radius-md': '12px',
      '--radius-lg': '16px',
      '--radius-pill': '999px',
      '--radius-circle': '50%',
      '--motion-duration-short': '120ms',
      '--motion-duration-medium': '200ms',
      '--motion-easing-standard': 'cubic-bezier(0.4, 0, 0.2, 1)',
      '--qs-safe-top': 'env(safe-area-inset-top, 0px)',
      '--qs-safe-right': 'env(safe-area-inset-right, 0px)',
      '--qs-safe-bottom': 'env(safe-area-inset-bottom, 0px)',
      '--qs-safe-left': 'env(safe-area-inset-left, 0px)',
      '--qs-tap-min': '48px',
      '--qs-control-height': '40px',
      '--qs-filter-hit-size': 'var(--qs-control-height)',
      '--qs-icon-size-xs': '14px',
      '--qs-icon-size-sm': '16px',
      '--qs-icon-size-md': '18px',
      '--qs-icon-size-lg': '20px',
      '--qs-icon-size-xl': '24px',
      '--qs-page-width-focused': '800px',
      '--qs-header-card-shadow': '0 4px 20px rgba(0, 0, 0, 0.05)',
      '--qs-font-numeric-face': "'Barlow Condensed'",
      '--qs-font-numeric': 'var(--qs-font-numeric-face), sans-serif',
      '--qs-text-base': '15px',
      '--qs-text-body': '14px',
      '--qs-text-caption': '13px',
      '--qs-text-micro': '12px',
      '--qs-text-fine': '11px',
    });
  });

  it('uses the full tap target for filter controls at narrow widths or with coarse pointers', () => {
    expect(declarations(filterHitBlock)).toEqual({ '--qs-filter-hit-size': 'var(--qs-tap-min)' });
  });

  it('steps the text ladder down one size on phones, matching the Training workspace', () => {
    expect(declarations(phoneBlock)).toEqual({
      '--qs-text-base': '14px',
      '--qs-text-body': '13px',
      '--qs-text-caption': '12px',
      '--qs-text-micro': '11px',
      '--qs-text-fine': '10px',
    });
  });

  it('leaves colour to the Material system and app theme tokens', () => {
    const declaredNames = [...tokenStyles.matchAll(/(--[a-z0-9-]+):/g)].map(([, name]) => name);
    expect(declaredNames.length).toBeGreaterThan(0);
    expect(declaredNames.filter((name) => /^--(mat-sys|qs-theme|qs-status)-/.test(name))).toEqual([]);
    expect(tokenStyles).not.toMatch(/^\.dark-theme/m);
  });

  it('loads the tokens before any shared partial that may consume them', () => {
    const uses = [...globalStyles.matchAll(/^@use '([^']+)'/gm)].map(([, path]) => path);
    const tokensIndex = uses.indexOf('styles/tokens');
    expect(tokensIndex).toBeGreaterThan(-1);

    for (const partial of ['styles/forms', 'styles/search', 'styles/segmented-buttons', 'styles/panels', 'styles/dashboard-charts']) {
      expect(uses.indexOf(partial)).toBeGreaterThan(tokensIndex);
    }
  });
});
