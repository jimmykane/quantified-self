import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * Ratchet for the shared design tokens (docs/design-system.md).
 * Counts, per stylesheet, hardcoded values that a token already covers and hardcoded colours.
 * A file may never exceed its committed baseline; when a file improves, the baseline must be lowered too.
 * Regenerate after an intentional change:
 *   UPDATE_DESIGN_TOKEN_BASELINE=1 npx vitest run --project=helpers-node src/styles/design-token-guardrail.spec.ts
 */

const root = process.cwd();
const baselinePath = resolve(root, 'src/styles/design-token-baseline.json');
const scannedRoots = ['src/app', 'src/styles'];
const scannedFiles = ['src/styles.scss'];

const SPACE_PX = new Set([2, 4, 8, 12, 16, 20, 24, 32, 48]);
const RADIUS_PX = new Set([4, 8, 12, 16, 999]);

const SPACING_PROPERTY =
  /^(?:gap|row-gap|column-gap|padding(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|margin(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?)$/;

const RADIUS_PROPERTY = /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/;
const DECLARATION = /(?<![-\w$])([a-z-]+)\s*:\s*([^;{}]+)(?=[;}\n])/g;
const PX = /(?<![-\w.$#])(\d+)px\b/g;
const COLOUR = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/g;
const LENGTH = /(?<![-\w.$#])(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem)\b/g;
const COMPUTED_LENGTH = /(?<![\w-])(?:calc|min|max|clamp|env)\(|math\.|#\{|\$/;
const SPACING_ALIAS = /--[\w-]*(?:gap|padding|margin|inset|spacing)(?:-[\w-]+)?$/;
const RADIUS_ALIAS = /--[\w-]*(?:radius|shape)(?:-[\w-]+)?$/;
const ALIAS_DECLARATION = /(--[\w-]+)\s*:\s*([^;{}]+)(?=[;}\n])/g;
const PANEL_RADIUS = /@include\s+(?:surfaces\.)?panel-(?:frame|surface)\(\s*((?:\d+(?:\.\d+)?|\.\d+)(?:px|rem))(?=\s*[,)])/g;
const INLINE_STYLE_ATTRIBUTE = /\sstyle\s*=\s*["']/g;

interface LiteralCounts {
  tokens: number;
  colours: number;
}

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function templateStyleCounts(source: string) {
  const fragments = source.split(/<!--[\s\S]*?-->/g);
  const inline = fragments.flatMap(fragment => fragment.match(INLINE_STYLE_ATTRIBUTE) ?? []);
  const literalColour = fragments.flatMap(fragment => fragment.match(/\[style\.[\w.-]+\]\s*=\s*"[^"]*#[0-9a-fA-F]{3,8}\b[^"]*"/g) ?? []);

  return { inline: inline.length, literalColour: literalColour.length };
}

function countLiterals(source: string): LiteralCounts {
  const css = stripComments(source);
  let tokens = 0;

  for (const [, property, value] of css.matchAll(DECLARATION)) {
    if (value.includes('#{') || value.includes('$') || value.includes('math.')) continue;

    if (SPACING_PROPERTY.test(property)) {
      tokens += [...value.matchAll(PX)].filter(([, n]) => SPACE_PX.has(Number(n))).length;
    } else if (RADIUS_PROPERTY.test(property)) {
      tokens += [...value.matchAll(PX)].filter(([, n]) => RADIUS_PX.has(Number(n))).length;
      tokens += (value.match(/(?<![\w.])50%/g) ?? []).length;
    } else if (property === 'transition') {
      tokens += (value.match(/(?<![\w.])(?:0?\.2s|200ms|120ms)(?=\s)/g) ?? []).length;
    }
  }

  const colours = (css.match(COLOUR) ?? []).length;

  return { tokens, colours };
}

function filesMatching(dir: string, extension: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) return filesMatching(path, extension);

    return extension.test(entry.name) ? [relative(root, path)] : [];
  });
}

function stylesheets(dir: string): string[] {
  return filesMatching(dir, /\.(scss|css)$/);
}

function inlinePresentation(file: string, source: string) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const templates: string[] = [];
  const styles: string[] = [];

  for (const statement of parsed.statements) {
    if (!ts.isClassDeclaration(statement)) continue;

    for (const decorator of ts.getDecorators(statement) ?? []) {
      const call = decorator.expression;

      if (!ts.isCallExpression(call) || call.expression.getText(parsed) !== 'Component') continue;

      const metadata = call.arguments[0];

      if (!metadata || !ts.isObjectLiteralExpression(metadata)) continue;

      for (const property of metadata.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;

        const value = property.initializer;

        if (property.name.text === 'template' && ts.isStringLiteralLike(value)) templates.push(value.text);

        if (property.name.text === 'styles') {
          const entries = ts.isArrayLiteralExpression(value) ? value.elements : [value];

          for (const entry of entries) {
            if (ts.isStringLiteralLike(entry)) styles.push(entry.text);
          }
        }
      }
    }
  }

  return { templates, styles };
}

function componentPresentation() {
  const app = resolve(root, 'src/app');
  const templates = filesMatching(app, /\.html$/).map(file => ({ file, source: readFileSync(resolve(root, file), 'utf8') }));
  const styles = [...scannedFiles, ...scannedRoots.flatMap(dir => stylesheets(resolve(root, dir)))].map(file => ({ file, source: readFileSync(resolve(root, file), 'utf8') }));

  for (const file of filesMatching(app, /\.component\.ts$/)) {
    const component = inlinePresentation(file, readFileSync(resolve(root, file), 'utf8'));

    templates.push(...component.templates.map(source => ({ file, source })));
    styles.push(...component.styles.map(source => ({ file, source })));
  }

  return { templates, styles };
}

function pixelLength(length: string): number {
  return length.endsWith('rem') ? Number.parseFloat(length) * 16 : Number.parseFloat(length);
}

function unmatchedRegularValues(file: string, source: string): string[] {
  const css = stripComments(source);
  const violations: string[] = [];

  for (const [, property, value] of [...css.matchAll(DECLARATION), ...css.matchAll(ALIAS_DECLARATION)]) {
    const radius = RADIUS_PROPERTY.test(property) || RADIUS_ALIAS.test(property);
    const spacing = SPACING_PROPERTY.test(property) || SPACING_ALIAS.test(property);

    if ((!radius && !spacing) || COMPUTED_LENGTH.test(value)) continue;

    if (file === 'src/styles/_tokens.scss' && /^--radius-/.test(property)) continue;

    if (file === 'src/styles/_panels.scss' && property === '--qs-glass-panel-radius') continue;

    for (const [length] of value.matchAll(LENGTH)) {
      const pixels = pixelLength(length);

      if (radius ? (pixels >= 1 && pixels <= 48) || pixels === 999 : pixels >= 2 && pixels <= 48) {
        violations.push(`${file}: ${property}: ${length}`);
      }
    }
  }

  for (const [, length] of css.matchAll(PANEL_RADIUS)) violations.push(`${file}: panel recipe radius: ${length}`);

  return violations;
}

function currentCounts(): Record<string, LiteralCounts> {
  const counts: Record<string, LiteralCounts> = {};

  for (const file of [...scannedFiles, ...scannedRoots.flatMap(dir => stylesheets(resolve(root, dir)))].sort()) {
    const result = countLiterals(readFileSync(resolve(root, file), 'utf8'));

    if (result.tokens || result.colours) counts[file] = result;
  }

  return counts;
}

describe('design token guardrail', () => {
  const presentation = componentPresentation();

  it('counts token-covered literals and colours, ignoring comments, tokens and Sass math', () => {
    expect(countLiterals('.a { gap: 8px; padding: 12px 6px; border-radius: 999px; }')).toEqual({ tokens: 3, colours: 0 });
    expect(countLiterals('.a { margin: -8px; padding: var(--space-2); width: 16px; --gap: 12px; }')).toEqual({ tokens: 0, colours: 0 });
    expect(countLiterals('.a { padding: $base * 2; margin: #{$x}px; transition: opacity 0.2s ease; }')).toEqual({ tokens: 1, colours: 0 });
    expect(countLiterals('// color: #fff;\n/* gap: 8px; */ .a { color: #333; background: rgba(0, 0, 0, 0.1); }')).toEqual({ tokens: 0, colours: 2 });
    expect(countLiterals('.a { background: rgba(var(--mat-sys-error-rgb), 0.1); color: var(--mat-sys-primary); }')).toEqual({ tokens: 0, colours: 0 });
  });

  it('never adds hardcoded token values or colours beyond the committed baseline', () => {
    const current = currentCounts();

    if (process.env['UPDATE_DESIGN_TOKEN_BASELINE'] === '1') {
      writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    }

    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, LiteralCounts>;
    const regressions: string[] = [];
    const improvements: string[] = [];

    for (const file of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
      const now = current[file] ?? { tokens: 0, colours: 0 };
      const allowed = baseline[file] ?? { tokens: 0, colours: 0 };

      for (const kind of ['tokens', 'colours'] as const) {
        if (now[kind] > allowed[kind]) regressions.push(`${file}: ${now[kind]} ${kind} (baseline ${allowed[kind]})`);

        if (now[kind] < allowed[kind]) improvements.push(`${file}: ${now[kind]} ${kind} (baseline ${allowed[kind]})`);
      }
    }

    expect(regressions, 'Use the shared tokens (src/styles/_tokens.scss, --mat-sys-*, --qs-*) instead of new literals').toEqual([]);
    expect(improvements, 'Literals were removed: lower the baseline with UPDATE_DESIGN_TOKEN_BASELINE=1').toEqual([]);
  });

  it('limits deep selectors to the remaining scoped integration requirements', () => {
    const expected = {
      // Rendered markdown is inserted outside Angular's component style scope.
      'src/app/components/whats-new/whats-new-item.component.scss': 2,
      // Material has no public token for the toggle label's horizontal inset.
      'src/app/components/event-search/event-search.component.scss': 1,
      // Sticky tab headers and scroll restoration depend on Material's inner elements.
      'src/app/components/shared/material-pill-tabs/material-pill-tabs.component.scss': 2,
      'src/app/components/event/stats-grid/event.card.stats-grid.component.scss': 2,
    };

    const actual: Record<string, number> = {};

    for (const file of [...scannedFiles, ...scannedRoots.flatMap(dir => stylesheets(resolve(root, dir)))]) {
      const count = (stripComments(readFileSync(resolve(root, file), 'utf8')).match(/::ng-deep\b/g) ?? []).length;

      if (count) actual[file] = count;
    }

    expect(actual).toEqual(expected);
  });

  it('uses shared Sass variables for matching responsive widths', () => {
    const matchingWidth = /@media[^{};]*?\((?:max-width:\s*(?:480|599\.98|640|768|900|959\.98|1024|1279\.98|1919\.98)|min-width:\s*(?:600|768|960|1280|1920))px\)/g;

    const matches = [...scannedFiles, ...scannedRoots.flatMap(dir => stylesheets(resolve(root, dir)))]
      .filter(file => file.endsWith('.scss'))
      .flatMap(file => (stripComments(readFileSync(resolve(root, file), 'utf8')).match(matchingWidth) ?? [])
        .map(width => `${file}: ${width}`));

    expect(matches, 'Use variables or mixins from src/styles/_breakpoints.scss').toEqual([]);
  });

  it('keeps static component templates free of inline style declarations and literal bound colours', () => {
    const { templates } = presentation;
    const violations: string[] = [];

    for (const { file, source } of templates) {
      const { inline, literalColour } = templateStyleCounts(source);

      if (inline || literalColour) violations.push(`${file}: ${inline} inline styles, ${literalColour} literal style colours`);
    }

    expect(violations).toEqual([]);
  });

  it('audits template fragments independently without reading or joining commented markup', () => {
    const source = '<div style="gap: 6px"></div><!-- <i style="color: red" [style.color]="\'#ddd\'"></i> -->' +
      '<span [style.color]="\'#aaa\'"></span><div sty<!-- comment -->le="gap: 6px"></div>';

    expect(templateStyleCounts(source)).toEqual({ inline: 1, literalColour: 1 });
  });

  it('uses shared icon dimensions for matching component inputs', () => {
    const { templates } = presentation;

    const violations = templates.flatMap(({ file, source }) => (source.match(/\bsize="(?:14|16|18|20|22|24)px"/g) ?? [])
      .map(value => `${file}: ${value}`));

    expect(violations).toEqual([]);
  });

  it('reuses spacing and radius tokens for regular content values and aliases', () => {
    const { styles } = presentation;
    const violations = styles.flatMap(({ file, source }) => unmatchedRegularValues(file, source));

    expect(violations).toEqual([]);
  });

  it('keeps component-level styles free of important overrides', () => {
    const { styles } = presentation;

    const actual = styles.filter(({ file }) => file.startsWith('src/app/')).flatMap(({ file, source }) => {
      const matches = stripComments(source).match(/[^\s{};]+\s*:\s*[^;{}]*!important\b/g) ?? [];

      return matches.map(match => `${file}: ${match.trim()}`);
    });

    expect(actual).toEqual([]);
  });

  it('keeps custom property declarations free of direct self-reference', () => {
    const { styles } = presentation;

    const violations = styles.flatMap(({ file, source }) => [...stripComments(source).matchAll(/(--[\w-]+)\s*:\s*var\(\1\)/g)]
      .map(([, property]) => `${file}: ${property}`));

    expect(violations).toEqual([]);
  });

  it('audits both inline template literals and quoted component styles', () => {
    const source = `@Component({ template: '<div style="gap: 6px"></div>', styles: ['div { gap: 6px; }', \`p { margin: 0.5rem; }\`] }) class Example {}`;
    const result = inlinePresentation('example.component.ts', source);

    expect(result.templates.join('').match(INLINE_STYLE_ATTRIBUTE)).toHaveLength(1);
    expect(result.styles.flatMap(style => unmatchedRegularValues('example.component.ts', style))).toEqual([
      'example.component.ts: gap: 6px',
      'example.component.ts: margin: 0.5rem',
    ]);
  });
});
