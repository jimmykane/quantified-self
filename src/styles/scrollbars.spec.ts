import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parse } from 'postcss';
import { describe, expect, it } from 'vitest';

describe('native scrollbars', () => {
  it('leaves visible scrollbars to the browser in the shared stylesheet', () => {
    const sass = createRequire(createRequire(import.meta.url).resolve('@angular/build/package.json'))('sass') as typeof import('sass');

    const css = sass.compile(resolve(process.cwd(), 'src/styles.scss'), {
      loadPaths: [resolve(process.cwd(), 'node_modules')],
      quietDeps: true,
    }).css;

    const stylesheet = parse(css);

    stylesheet.walkDecls('scrollbar-width', declaration => {
      expect(['auto', 'none'], declaration.toString()).toContain(declaration.value);
    });
    stylesheet.walkDecls('scrollbar-color', declaration => {
      expect(declaration.value, declaration.toString()).toBe('auto');
    });
    stylesheet.walkRules(/::-webkit-scrollbar/, rule => {
      expect(rule.selectors.every(selector => selector.endsWith('::-webkit-scrollbar')), rule.selector).toBe(true);
      rule.walkDecls(declaration => {
        expect(['display:none', 'width:0', 'height:0', 'width:0px', 'height:0px'], rule.selector)
          .toContain(`${declaration.prop}:${declaration.value}`);
      });
    });
  });

  it('keeps intentionally hidden scrollbars on navigation rails', () => {
    for (const file of [
      'src/app/app-shell.component.scss',
      'src/app/components/training/training-workspace.component.scss',
      'src/app/components/shared/workspace-section-navigation/workspace-section-navigation.component.scss',
      'src/app/components/press/press-page.component.scss',
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).toContain('scrollbar-width: none');
      expect(source).toContain('::-webkit-scrollbar');
    }
  });
});
