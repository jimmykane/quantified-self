import { describe, expect, it } from 'vitest';
import { readShellHeaderContext, type ShellHeaderRouteData } from './shell-header-context.helper';

type RouteFixture = NonNullable<Parameters<typeof readShellHeaderContext>[0]>;

function route(data: ShellHeaderRouteData & { title?: string } = {}, children: RouteFixture[] = [], section: string | null = null): RouteFixture {
  return { routeConfig: { data }, outlet: 'primary', children, queryParamMap: { get: () => section } };
}

describe('readShellHeaderContext', () => {
  it('uses the deepest explicit primary-route context and ignores arbitrary SEO data', () => {
    const root = route({}, [route({ shellHeader: ['Admin'] }, [
      { ...route({ shellHeader: ['Other outlet'] }), outlet: 'aux' },
      route({ shellHeader: ['Admin', 'Queues', 'Sleep sync'], title: 'SEO title' }),
    ])]);

    expect(readShellHeaderContext(root)).toEqual({ parents: ['Admin', 'Queues'], title: 'Sleep sync' });
  });

  it('inherits the parent location through lazy empty-path children', () => {
    expect(readShellHeaderContext(route({ shellHeader: ['Dashboard'] }, [route({ title: 'Different SEO title' })])))
      .toEqual({ parents: [], title: 'Dashboard' });
  });

  it('uses only configured settings sections and falls back on unknown query parameters', () => {
    const data = { shellHeader: ['Settings'], shellHeaderSections: { account: 'Profile' } };
    expect(readShellHeaderContext(route(data, [], 'account'))).toEqual({ parents: ['Settings'], title: 'Profile' });
    expect(readShellHeaderContext(route(data, [], 'unknown'))).toEqual({ parents: [], title: 'Settings' });
    expect(readShellHeaderContext(route(data, [], 'constructor'))).toEqual({ parents: [], title: 'Settings' });
  });

  it('does not expose missing, malformed or unresolved route context', () => {
    expect(readShellHeaderContext(undefined)).toBeNull();
    expect(readShellHeaderContext(route({ title: 'SEO title', shellHeader: [] }))).toBeNull();
    expect(readShellHeaderContext(route({ shellHeader: [''] }))).toBeNull();
    expect(readShellHeaderContext(route({ shellHeader: ['Valid', ' '] }))).toBeNull();
  });
});
