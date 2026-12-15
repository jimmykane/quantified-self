import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const portal = new URL('../developers/', import.meta.url);

function portalPage(t, view = 'playground') {
  const page = new JSDOM(readFileSync(new URL('index.html', portal)), {
    url: `https://developers.quantified-self.io/#${view}`,
    runScripts: 'outside-only',
  });

  const { window } = page;
  const { document } = window;
  const get = selector => document.querySelector(selector);
  t.after(() => window.close());

  // jsdom has no layout, font loading or modal dialog implementation.
  window.TextEncoder = TextEncoder;
  document.fonts = { ready: Promise.resolve() };
  get('#site').scrollTo = () => {};

  get('#dialog').showModal = () => get('#dialog').setAttribute('open', '');
  get('#dialog').close = () => get('#dialog').removeAttribute('open');

  for (const script of document.scripts) {
    const filename = script.getAttribute('src');
    const source = readFileSync(new URL(filename, portal), 'utf8');
    runInContext(source, page.getInternalVMContext(), { filename });
  }

  return get;
}

test('partner invitations open email while the playground stays public', t => {
  const get = portalPage(t, 'platform');
  const address = 'contact@quantified-self.io';
  const invite = new URL(get('#platform .actions a[href^="mailto:"]').href);
  assert.equal(invite.pathname, address);
  assert.match(invite.searchParams.get('subject'), /invitation.*MCP partner pilot/i);
  assert.equal(get('#partners .actions a[href*="subject="]').href, invite.href);
  assert.equal(get('#partners .actions a.link').textContent, address);
  assert.equal(get('.bar a[href^="mailto:"]').href, 'mailto:' + address);

  get('#platform .actions [data-concept="playground"]').click();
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
  const activity = get('#field-id');
  activity.value = '1';
  activity.dispatchEvent(new activity.ownerDocument.defaultView.Event('change', { bubbles: true }));
  get('[data-field=power]').click();
  get('#run').click();
  const workout = JSON.parse(get('#request').textContent).arguments.activityRef;
  get('[data-drill=laps]').click();
  get('[data-lap="2"]').click();
  const request = JSON.parse(get('#request').textContent);
  assert.equal(request.name, 'get_activity_samples');
  assert.equal(request.arguments.activityRef, workout);
  assert.deepEqual(request.arguments.metrics, ['heart_rate']);
  assert.equal(get('#field-lap').value, '2');
});
