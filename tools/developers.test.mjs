import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { QUANTIFIED_SELF_OPERATOR } from '../src/app/shared/company-contact.ts';
import { QUANTIFIED_SELF_STATUS_PAGE_URL } from '../src/app/shared/status-page-url.ts';
import { buildDevelopers, renderPage } from './build-developers.mjs';

const origin = 'https://developers.quantified-self.io';

function portalPage(t, view = 'playground') {
  const { window } = renderPage(origin + '/#' + view);
  t.after(() => window.close());
  const get = selector => window.document.querySelector(selector);
  get('#dialog').showModal = () => get('#dialog').setAttribute('open', '');
  get('#dialog').close = () => get('#dialog').removeAttribute('open');

  return get;
}

// Exercise the event contract between the standalone Material menus and the static pages.
function choose(field, value) {
  assert.ok(Array.from(field.querySelectorAll('[data-option]')).some(option => option.dataset.option === value));
  field.dataset.value = value;
  field.dispatchEvent(new field.ownerDocument.defaultView.Event('change', { bubbles: true }));
}

function checkCompanyFooter(footer) {
  const site = 'https://quantified-self.io';
  const company = footer.querySelector('.company-name');
  assert.equal(company.href, site + '/');
  assert.equal(company.textContent, QUANTIFIED_SELF_OPERATOR.brandName);
  assert.equal(footer.querySelector('address span').textContent, 'Ioannina, Greece');
  assert.equal(footer.querySelector('address a[href^="mailto:"]').href, 'mailto:contact@quantified-self.io');
  const privacy = footer.querySelector('address .footer-privacy');
  assert.match(privacy.textContent, /Independently built\. EU-hosted activity and health data\. We never sell athlete data\./);
  assert.equal(privacy.querySelector('img').getAttribute('src'), 'assets/eu-flag.svg');
  assert.equal(footer.querySelector('#year').textContent, String(new Date().getFullYear()));
  const details = footer.querySelector('#business-details');
  assert.ok(details.querySelector('address').textContent.includes(QUANTIFIED_SELF_OPERATOR.addressLines.join(', ')));
  assert.equal(details.querySelector('a').href, site + '/privacy#policy-gdpr');
  assert.equal(details.querySelector('a[href^="mailto:"]').href, 'mailto:' + QUANTIFIED_SELF_OPERATOR.privacyEmail);
  assert.ok(!footer.textContent.includes(QUANTIFIED_SELF_OPERATOR.name));
  assert.deepEqual(Array.from(footer.querySelectorAll('nav a'), link => link.href), [
    origin + '/docs',
    origin + '/catalog',
    origin + '/playground',
    origin + '/a2a',
    origin + '/partners',
    QUANTIFIED_SELF_STATUS_PAGE_URL + '/',
    origin + '/security',
    site + '/privacy',
    site + '/terms',
    site + '/policies',
  ]);
  assert.equal(footer.querySelector('[data-privacy]').href, site + '/policies#mcp-clients');
}

test('the sitemap lists exactly the crawlable, self-canonical pages served without JavaScript', t => {
  const output = mkdtempSync(join(tmpdir(), 'qs-developers-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  buildDevelopers(output);
  const read = file => readFileSync(join(output, file), 'utf8');

  // Inactive views ship in templates and copy actions live in the JavaScript.
  for (const file of readdirSync(output).filter(name => /\.(html|js|json)$/.test(name))) {
    assert.doesNotMatch(read(file), /quantified-self\.io\/mcp|oauth-protected-resource\/mcp|docs\/mcp-server\.md/, file);
  }

  const urls = ['/', '/playground', '/a2a', '/partners', '/catalog', '/docs', '/security'].map(path => origin + path);
  const sitemap = new JSDOM(read('sitemap.xml'), { contentType: 'text/xml' });
  t.after(() => sitemap.window.close());
  assert.deepEqual(Array.from(sitemap.window.document.querySelectorAll('url > loc'), el => el.textContent), urls);
  assert.equal(read('robots.txt').trim(), 'User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml');
  const image = readFileSync(join(output, 'assets/social.png'));
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
  assert.equal(read('assets/eu-flag.svg'), readFileSync(new URL('../src/assets/icons/eu-flag.svg', import.meta.url), 'utf8'));

  const titles = new Set();
  const descriptions = new Set();

  for (const url of urls) {
    const path = new URL(url).pathname.slice(1);
    const { window } = new JSDOM(read((path || 'index') + '.html'), { url });
    const { document } = window;
    const get = selector => document.querySelector(selector);
    assert.equal(get('meta[name="color-scheme"]').content, 'light');
    assert.equal(get('#theme, html.dark-theme'), null);
    assert.equal(get('select'), null);
    const description = get('meta[name=description]').content;
    assert.ok(description && document.title);
    titles.add(document.title);
    descriptions.add(description);
    assert.equal(get('link[rel=canonical]').href, url);
    assert.equal(get('meta[property="og:url"]').content, url);
    assert.equal(get('meta[property="og:title"]').content, document.title);
    assert.equal(get('meta[property="og:description"]').content, description);
    assert.equal(get('meta[property="og:image"]').content, origin + '/assets/social.png');
    assert.equal(get('meta[name="twitter:card"]').content, 'summary_large_image');
    assert.equal(JSON.parse(get('script[type="application/ld+json"]').textContent).url, url);
    assert.equal(document.querySelectorAll('h1').length, 1);
    assert.ok(get('#' + (path || 'platform') + ':not([hidden]) h1'));
    assert.equal(get('header a[aria-current=page]').href, url);
    assert.equal(get('header .brand b').textContent, QUANTIFIED_SELF_OPERATOR.brandName);
    assert.deepEqual(Array.from(document.querySelectorAll('header a[data-concept]:not(.brand)'), el => el.href), urls);
    assert.equal(get('script[src*="echarts"],meta[name="robots"][content*="noindex"]'), null);
    checkCompanyFooter(get('footer'));

    if (path === 'catalog') {
      const { tools, agentPreview } = JSON.parse(read('catalog.json'));
      assert.equal(tools.length, 82);
      assert.equal(agentPreview, origin + '/a2a');
      assert.equal(get('#catalog a[download]').href, origin + '/catalog.json');
      const displayed = Array.from(document.querySelectorAll('#inventory-rows th code'), el => el.textContent);
      assert.deepEqual(tools.map(tool => tool.name), displayed);
      const chart = tools.find(tool => tool.name === 'get_activity_chart_data');
      assert.deepEqual(chart.scopes, ['activity-details:read']);
      assert.match(chart.condition, /activity-location:read/);
      assert.equal(tools.filter(tool => tool.playgroundExample).length, 6);
    }

    if (path === 'playground') assert.ok(get('#table:not([hidden]) tr'));

    if (path === 'a2a') {
      assert.match(get('#a2a .lede').textContent, /simulation.*synthetic workouts/);
      assert.match(get('#agent-finding').textContent, /Lap 3/);
      assert.equal(document.querySelectorAll('#agent-chart li').length, 6);
      assert.match(get('#a2a a[href^="mailto:"]').href, /^mailto:partners@quantified-self\.io\?subject=A2A/);
      assert.match(get('#a2a').textContent, /by invitation only/);
    }

    if (path === 'docs') {
      assert.match(description, /invitation.*production access/i);
      assert.match(get('#docs').textContent, /by invitation only/);
      assert.equal(get('[data-copy="endpoint"]'), null);
      assert.equal(get('#docs [data-preset="chart"]').href, origin + '/playground');
    }

    if (path === 'security') {
      assert.match(get('#security').textContent, /Google Cloud/);
      assert.match(get('#security').textContent, /Frankfurt, Germany/);
      assert.match(get('#security').textContent.replace(/\s+/g, ' '), /We never sell athletes’ personal, activity or health data\./);
      assert.match(get('#security').textContent, /Revocation and retention/);
      assert.ok(get('#security a[href="https://quantified-self.io/privacy#ai-and-third-party-processing"]'));
      assert.equal(get('#security a[data-concept="catalog"]').href, origin + '/catalog');
      assert.equal(get('#security a[href^="mailto:partners"]').href, 'mailto:partners@quantified-self.io');
    }

    window.close();
  }

  assert.equal(titles.size, urls.length);
  assert.equal(descriptions.size, urls.length);

  const { window } = renderPage(origin + '/?ref=partners#catalog', read('index.html'));
  t.after(() => window.close());
  const { document } = window;
  assert.equal(window.location.href, origin + '/catalog?ref=partners');
  assert.equal(document.querySelectorAll('#inventory-rows tr').length, 82);
  document.querySelector('header a[data-concept=docs]').click();
  assert.equal(window.location.href, origin + '/docs');
  assert.equal(document.querySelector('link[rel=canonical]').href, window.location.href);
  assert.ok(!document.querySelector('#docs').hidden);
});

test('category choices filter the catalog and clearing filters restores the full list', t => {
  const get = portalPage(t, 'catalog');
  const category = get('#category');
  const rows = get('#inventory-rows');
  const total = rows.childElementCount;
  choose(category, 'Measurements');
  assert.ok(rows.childElementCount > 0 && rows.childElementCount < total);

  for (const row of rows.children) assert.equal(row.querySelector('th small').textContent, 'Measurements');

  get('#clear-filters').click();
  assert.equal(category.dataset.value, '');
  assert.equal(rows.childElementCount, total);
});

test('the playground keeps a readable label and selected value when the parameter fields are rebuilt', t => {
  const get = portalPage(t);
  get('#library [data-preset=list]').click();
  choose(get('#field-period'), '7');
  choose(get('#field-sport'), 'Running');
  assert.equal(get('#field-period [data-option]:not([hidden])').textContent, '7–13 Dec 2026');
  assert.equal(get('#field-sport').dataset.value, 'Running');
  get('#library [data-preset=samples]').click();
  choose(get('#field-lap'), '2');
  choose(get('#field-id'), '1');
  assert.equal(get('#field-lap').dataset.value, '0');
  assert.equal(get('#field-id').dataset.value, '1');
  assert.equal(get('select'), null);
});

test('opening the playground keeps the light theme and preserves the last query on return', t => {
  const get = portalPage(t, 'platform');
  const open = view => get(`header a[data-concept="${view}"]`).click();
  open('playground');
  assert.equal(get('html.dark-theme'), null);
  get('[data-num="60"]').click();
  get('#run').click();
  get('[data-format=json]').click();
  open('docs');
  open('playground');
  assert.equal(get('html.dark-theme'), null);
  assert.equal(get('#json').hidden, false);
  assert.equal(JSON.parse(get('#result').textContent).series[0].values.length, 60);
});

test('the mobile menu exposes every page and marks the current one after navigation', t => {
  const get = portalPage(t, 'platform');
  const document = get('#menu').ownerDocument;
  get('#menu').click();
  assert.equal(document.querySelectorAll('.navlist a[data-concept]').length, 7);
  get('.navlist a[data-concept=docs]').click();
  assert.ok(!get('#dialog').open);
  assert.ok(!get('#docs').hidden);
  get('#menu').click();
  assert.equal(get('.navlist a[aria-current=page]').dataset.concept, 'docs');
});

test('A2A reports and JSON use the same sample lap readings as the playground', t => {
  const get = portalPage(t);
  get('#playground a[data-concept=a2a]').click();
  const request = JSON.parse(get('#agent-request').textContent);
  assert.equal(request.message.parts[0].text, get('#agent-prompt').textContent);
  get('[data-agent-view=response]').click();
  assert.ok(!get('#agent-response').hidden);
  const response = JSON.parse(get('#agent-response').textContent);
  assert.equal(response.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(response.task.metadata.synthetic, true);
  const [summary, chart] = response.task.artifacts[0].parts;
  assert.equal(summary.text, get('#agent-finding').textContent);
  assert.equal(chart.data.metric, 'power');
  const download = JSON.parse(decodeURIComponent(get('#agent-download').href.split(',')[1]));
  assert.deepEqual(download, { request, response });
  get('#agent-source').click();
  assert.ok(!get('#playground').hidden);
  assert.equal(get('#tool-name').textContent, 'list_activity_laps');
  get('[data-format=json]').click();
  const { items } = JSON.parse(get('#result').textContent);
  assert.deepEqual(chart.data.values.map(row => row.value), items.map(lap => lap.stats.averagePowerWatts));
});

test('changing the agent task clears stale output and compares the selected sport and metric', t => {
  const get = portalPage(t, 'a2a');
  choose(get('#agent-task'), 'compare');
  choose(get('#agent-sport'), 'Running');
  assert.equal(get('#agent-chart').childElementCount, 0);
  assert.equal(get('#agent-response').textContent, '');
  assert.ok(!get('#agent-download').hasAttribute('href'));
  get('#agent-inputs button[type=submit]').click();
  assert.match(get('#agent-finding').textContent, /same in both/);
  choose(get('#agent-metric'), 'heart_rate');
  get('#agent-inputs button[type=submit]').click();
  const { task } = JSON.parse(get('#agent-response').textContent);
  const { data } = task.artifacts[0].parts[1];
  assert.equal(data.sport, 'Running');
  assert.equal(data.metric, 'heart_rate');
  assert.equal(data.unit, 'beats_per_minute');
  assert.deepEqual(data.values.map(row => row.value), [144, 145]);
  assert.match(get('#agent-finding').textContent, /lower/);
  get('#agent-source').click();
  assert.equal(get('#field-sport').dataset.value, 'Running');
});

test('withdrawing simulated activity access removes A2A evidence and blocks subsequent tasks', t => {
  const get = portalPage(t, 'a2a');

  const toggle = () => {
    get('#a2a [data-grants]').click();
    get('input[name="activity-details:read"]').click();
    get('.sim button').click();
  };

  toggle();
  assert.equal(get('#agent-chart').childElementCount, 0);
  assert.ok(!get('#agent-download').hasAttribute('href'));
  get('#agent-inputs button[type=submit]').click();
  const { task } = JSON.parse(get('#agent-response').textContent);
  assert.equal(task.status.state, 'TASK_STATE_AUTH_REQUIRED');
  assert.equal(task.artifacts, undefined);
  assert.ok(get('.agent-links').hidden);
  get('header [data-concept=playground]').click();
  assert.equal(get('#state').textContent, 'Access denied');
  get('header [data-concept=a2a]').click();
  toggle();
  assert.equal(get('#agent-chart').childElementCount, 6);
  assert.ok(get('#agent-download').hasAttribute('href'));
});

test('business details expand in place and the footer links to the security page', t => {
  const get = portalPage(t);
  const toggle = get('#business-toggle');
  const details = get('#' + toggle.getAttribute('aria-controls'));
  details.scrollIntoView = () => {};

  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.ok(details.hidden);
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(!details.hidden);
  toggle.click();
  assert.ok(details.hidden);
  get('footer [data-concept="security"]').click();
  assert.ok(!get('#security').hidden);
  assert.equal(get('link[rel="canonical"]').href, origin + '/security');
  assert.equal(get('header a[aria-current=page]').dataset.concept, 'security');
});

test('the footer opens the permissions dialog without navigating away from the playground', t => {
  const get = portalPage(t);
  const link = get('footer [data-privacy]');
  const window = link.ownerDocument.defaultView;
  const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  link.dispatchEvent(click);
  assert.ok(click.defaultPrevented);
  assert.ok(get('#dialog').open);
  assert.equal(get('#dialog-body a').href, link.href);
  get('#close').click();
  assert.ok(!get('#dialog').open);
  assert.equal(window.location.pathname, '/playground');
});

test('a failed chart download falls back to a usable table and can be retried', t => {
  const get = portalPage(t);
  const graph = get('#graph');
  Object.defineProperty(graph, 'clientWidth', { value: 420 });
  get('#run').click();
  const script = get('#chart-library');
  assert.equal(script.src, origin + '/assets/echarts.min.js');
  script.onerror();
  assert.ok(graph.hidden);
  assert.ok(!get('#table').hidden);
  assert.ok(get('#table tr'));
  get('[data-format=chart]').click();
  assert.ok(get('#chart-library'));
  assert.notEqual(get('#chart-library'), script);
});

test('partner invitations open email while the playground stays public', t => {
  const get = portalPage(t, 'platform');
  const address = 'partners@quantified-self.io';
  const invite = new URL(get('#platform .actions a[href^="mailto:"]').href);
  assert.equal(invite.pathname, address);
  assert.equal(invite.searchParams.get('subject'), 'MCP production access request');

  for (const section of ['#platform', '#partners', '#docs']) {
    const request = get(section + ' a[href*="subject="]');
    assert.equal(request.href, invite.href);
    assert.match(request.textContent, /Request access/);
    assert.match(get(section).textContent, /by invitation only/i);
  }

  assert.equal(get('#partners .actions a.link').textContent, address);
  assert.equal(get('.bar a[href^="mailto:"]').href, 'mailto:' + address);

  const example = get('#platform a[data-preset="chart"]');
  assert.equal(example.href, origin + '/playground');
  example.click();
  assert.equal(get('#playground').hidden, false);
  assert.equal(get('#tool-name').textContent, 'get_activity_chart_data');
  assert.equal(get('#run').disabled, false);
});

test('the quickstart offers a public sample and explains partner approval separately from athlete consent', t => {
  const get = portalPage(t, 'docs');
  get('#docs [data-concept="partners"]').click();
  get('#partners [data-stage="0"]').click();
  assert.match(get('#stage').textContent, /approved teams/);
  assert.match(get('#stage').textContent, /Each user approves/);
  get('.navlinks [data-concept="docs"]').click();
  get('#docs [data-preset="chart"]').click();
  assert.equal(get('#playground').hidden, false);
  assert.equal(get('#run').disabled, false);
});

test('developer portal keeps the workout average stable at every chart resolution', t => {
  const get = portalPage(t);
  const summary = get('#summary').textContent;

  for (const points of [60, 120, 240]) {
    get(`[data-num="${points}"]`).click();
    get('#run').click();
    assert.equal(get('#summary').textContent, summary);
    get('[data-format=json]').click();
    assert.equal(JSON.parse(get('#result').textContent).series[0].values.length, points);
    get('[data-format=chart]').click();
  }

  get('#library [data-preset=list]').click();
  get('[data-format=json]').click();
  const first = JSON.parse(get('#result').textContent).activities[0];
  assert.ok(summary.includes(String(first.stats.averagePowerWatts)));
});

test('changing grants preserves drafts and immediately hides revoked results', t => {
  const get = portalPage(t);

  function toggleGrant(scope) {
    get('#manage').click();
    get(`input[name="${scope}"]`).click();
    get('.sim button').click();
  }

  toggleGrant('activity-details:read');
  assert.equal(get('#state').textContent, 'Access denied');
  assert.ok(get('#graph').hidden);
  assert.ok(get('[data-copy=result]').disabled);
  toggleGrant('activity-details:read');
  assert.ok(!get('#graph').hidden);

  get('[data-field=power]').click();
  toggleGrant('sleep:read');
  assert.equal(get('#state').textContent, 'Awaiting query');
  get('[data-field=hr]').click();
  toggleGrant('sleep:read');
  assert.ok(get('#run').disabled);
  assert.equal(get('[data-field=hr]').checked, false);
  assert.equal(get('[data-field=power]').checked, false);
});

test('drilling from a lap row preserves the selected workout and stream', t => {
  const get = portalPage(t);
  choose(get('#field-id'), '1');
  get('[data-field=power]').click();
  get('#run').click();
  const workout = JSON.parse(get('#request').textContent).arguments.activityRef;
  get('[data-drill=laps]').click();
  get('[data-lap="2"]').click();
  const request = JSON.parse(get('#request').textContent);
  assert.equal(request.name, 'get_activity_samples');
  assert.equal(request.arguments.activityRef, workout);
  assert.deepEqual(request.arguments.metrics, ['heart_rate']);
  assert.equal(get('#field-lap').dataset.value, '2');
});
