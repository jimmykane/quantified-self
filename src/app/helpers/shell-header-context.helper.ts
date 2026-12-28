import type { ParamMap } from '@angular/router';

export interface ShellHeaderContext {
  readonly parents: readonly string[];
  readonly title: string;
}

export interface ShellHeaderRouteData {
  readonly shellHeader?: readonly string[];
  readonly shellHeaderSections?: Readonly<Record<string, string>>;
}

interface HeaderRouteSnapshot {
  readonly routeConfig: { readonly data?: ShellHeaderRouteData } | null;
  readonly outlet: string;
  readonly queryParamMap: Pick<ParamMap, 'get'>;
  readonly children: readonly HeaderRouteSnapshot[];
}

/** Use static route metadata, never a URL, route parameter or SEO title as a toolbar label. */
export function readShellHeaderContext(root: HeaderRouteSnapshot | undefined): ShellHeaderContext | null {
  let context: ShellHeaderContext | null = null;
  let route = root;

  while (route) {
    const data = route.routeConfig?.data;
    const path = data?.shellHeader;

    if (path?.length && path.every(label => label.trim())) {
      const section = route.queryParamMap.get('section');
      const sections = data.shellHeaderSections;
      const sectionTitle = section && sections && Object.hasOwn(sections, section) ? sections[section] : null;
      context = {
        parents: sectionTitle ? [...path] : path.slice(0, -1),
        title: sectionTitle || path[path.length - 1],
      };
    }

    route = route.children.find(child => child.outlet === 'primary');
  }

  return context;
}
