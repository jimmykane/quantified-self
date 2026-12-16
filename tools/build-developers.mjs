import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const source = fileURLToPath(new URL('../developers/', import.meta.url));
const template = readFileSync(join(source, 'index.html'), 'utf8');
const origin = 'https://developers.quantified-self.io';

// Use the portal's own renderers so the static catalog and interactive tools agree.
export function renderPage(url, html = template) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  dom.window.TextEncoder = TextEncoder;
  dom.window.staticPortalRender = true;

  for (const script of dom.window.document.querySelectorAll('script[src]')) {
    const filename = script.getAttribute('src');

    if (!/^[\w-]+\.js$/.test(filename)) throw new Error('Unexpected portal script: ' + filename);
    runInContext(readFileSync(join(source, filename), 'utf8'), dom.getInternalVMContext(), { filename });
  }

  return dom;
}

function writePage(output, dom) {
  const { document } = dom.window;
  const url = new URL(document.querySelector('link[rel="canonical"]').href);
  // Give static readers sample rows. The interactive playground opens in chart mode.
  document.querySelector('#playground:not([hidden]) [data-format="table"]')?.click();
  const inactive = document.createElement('template');
  inactive.id = 'other-views';

  for (const section of document.querySelectorAll('main > section[hidden]')) {
    inactive.content.append(section);
  }

  document.querySelector('main').append(inactive);
  const file = url.pathname === '/' ? 'index' : url.pathname.slice(1);
  writeFileSync(join(output, file + '.html'), dom.serialize());
  dom.window.close();
}

export function buildDevelopers(output) {
  mkdirSync(join(output, 'assets'), { recursive: true });

  const home = renderPage(origin + '/');
  const { document } = home.window;
  const scripts = Array.from(document.querySelectorAll('script[src]'), script => script.getAttribute('src'));

  // Publish the same static reference as the table. Live availability depends on each connection.
  const catalog = runInContext('catalog', home.getInternalVMContext());

  const reference = {
    description: 'Static MCP reference. Use tools/list to check availability for an authorized connection.',
    documentation: origin + '/docs',
    agentPreview: origin + '/a2a',
    tools: catalog.map(({ name, category, description, scopes, condition, example }) => ({
      name,
      category,
      description,
      scopes,
      condition,
      playgroundExample: Boolean(example),
    })),
  };

  writeFileSync(join(output, 'catalog.json'), JSON.stringify(reference, null, 2) + '\n');

  for (const file of ['site.css', ...scripts]) {
    copyFileSync(join(source, file), join(output, file));
  }

  for (const file of readdirSync(join(source, 'assets'), { withFileTypes: true })) {
    if (file.isFile() && /^(?:[\w-]+\.(?:png|svg|woff2)|licenses\.txt|echarts\.min\.js)$/.test(file.name)) {
      copyFileSync(join(source, 'assets', file.name), join(output, 'assets', file.name));
    }
  }

  const links = document.querySelectorAll('header a[data-concept]');
  const urls = [...new Set(Array.from(links, link => link.href))];

  for (const url of urls) {
    writePage(output, url === origin + '/' ? home : renderPage(url));
  }

  const entries = urls.map(url => '  <url><loc>' + url + '</loc></url>').join('\n');
  writeFileSync(join(output, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`);
  writeFileSync(join(output, 'robots.txt'), `User-agent: *
Allow: /

Sitemap: ${origin}/sitemap.xml
`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = fileURLToPath(new URL('../dist/developers/', import.meta.url));
  rmSync(output, { recursive: true, force: true });
  buildDevelopers(output);
}
