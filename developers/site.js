const modal = $('#dialog');
const businessToggle = $('#business-toggle');
const businessDetails = $('#business-details');

$('#year').textContent = new Date().getFullYear();

businessToggle.onclick = () => {
  businessDetails.hidden = !businessDetails.hidden;
  businessToggle.setAttribute('aria-expanded', String(!businessDetails.hidden));

  if (!businessDetails.hidden) businessDetails.scrollIntoView({ block: 'nearest' });
};

function dialog(title, content) {
  $('#dialog-title').textContent = title;
  $('#dialog-body').innerHTML = content;

  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  $('#close').focus({ preventScroll: true });
}

function privacy() {
  dialog(
    'How access works',
    '<p>This playground simulates read access. In a live connection, the athlete decides which permissions to grant.</p>' +
      [
        [
          'login',
          'Connect an account',
          'Your app starts the OAuth flow. The athlete signs in to Quantified Self and reviews the requested permissions.',
        ],
        [
          'tune',
          'Choose what to share',
          'An athlete can allow activity metrics and decline sleep access. Exact locations and private text require extra permissions.',
        ],
        [
          'link_off',
          'Disconnect at any time',
          'Disconnecting in Connections → MCP stops future access. Data already received is subject to the partner’s retention policy.',
        ],
      ]
        .map(([sym, title, p]) => '<section><h3>' + symbol(sym) + title + '</h3><p>' + p + '</p></section>')
        .join('') +
      '<div class="actions"><a class="link" target="_blank" rel="noopener noreferrer" href="https://quantified-self.io/policies#mcp-clients">Read the MCP policy ' +
      symbol('open_in_new') +
      '</a></div>',
  );
}

$('#close').onclick = () => modal.close();

modal.onclose = () => {
  if (!modal.open) $('#dialog-body').replaceChildren();
};

modal.onclick = (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();

    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) modal.close();
  }
};

$('#menu').onclick = () =>
  dialog(
    'Developers',
    '<div class="navlist">' + $('.navlinks').innerHTML + $('.bar .btn').outerHTML + '</div>',
  );

function filterTools() {
  const terms = $('#query').value.toLowerCase().trim().split(/\s+/);
  const category = $('#category').dataset.value;
  const examplesOnly = $('#runnable').checked;

  const hits = catalog.filter((t) => {
    const text = [t.name, t.name.replaceAll('_', ' '), t.category, t.description, ...t.scopes, t.condition]
      .join(' ')
      .toLowerCase();

    return (
      (!category || t.category === category) &&
      (!examplesOnly || t.example) &&
      terms.every((term) => text.includes(term))
    );
  });

  // Render only the fixed catalog entries. Search text stays in the input.
  $('#inventory-rows').innerHTML = hits
    .map((t) => {
      const permissions = t.scopes.map((scope) => '<code>' + scope + '</code>').join('') || 'No data scope';

      return (
        '<tr><th scope="row"><code>' +
        t.name +
        '</code><small>' +
        t.category +
        '</small></th><td>' +
        t.description +
        '</td><td>' +
        permissions +
        (t.condition ? '<small>' + t.condition + '</small>' : '') +
        '</td><td>' +
        (t.example
          ? '<button class="link" data-preset="' +
            t.example +
            '" aria-label="Run ' +
            t.name +
            ' in the playground">Try tool</button>'
          : '') +
        '</td></tr>'
      );
    })
    .join('');
  $('#matches').textContent = hits.length + ' of ' + catalog.length + ' tools';
  $('#no-tools').hidden = hits.length > 0;
}

const categories = [...new Set(catalog.map((t) => t.category))].sort();

$('#category').innerHTML = choiceOptions([['', 'All categories'], ...categories.map(label => [label, label])], '');

$('#query').oninput = filterTools;

$('#category').onchange = filterTools;

$('#runnable').onchange = filterTools;

$('#clear-filters').onclick = () => {
  $('#query').value = '';
  $('#category').dataset.value = '';
  $('#runnable').checked = false;
  filterTools();
  $('#query').focus();
};

function grants() {
  const descriptions = [
    'Activity details, laps and time series',
    'Distance trends by sport and date',
    'Sleep duration and score summaries',
  ];

  dialog(
    'Playground permissions',
    '<p>Simulate the data a user allows your application to read. These choices apply only to this page until you reload it.</p>' +
      '<form class="sim">' +
      Object.entries(settings)
        .map(
          ([k, v], i) =>
            '<section><label><code>' +
            k +
            '</code><input type="checkbox" name="' +
            k +
            '" ' +
            (v ? 'checked' : '') +
            '></label><p>' +
            descriptions[i] +
            '</p></section>',
        )
        .join('') +
      '<button type="submit" class="btn primary">Apply permissions</button></form>',
  );
  $('.sim').onsubmit = (e) => {
    e.preventDefault();
    const scope = tools[tool].scope;
    const hadAccess = settings[scope];
    Object.keys(settings).forEach((k) => (settings[k] = e.target.elements.namedItem(k).checked));
    modal.close();

    if (response) {
      renderParams();
      renderLibrary();

      if (!draft && settings[scope] !== hadAccess) run(false);
    }

    if (concept === 'a2a' || !settings[read]) renderAgentPreview();
  };
}

function stage(n) {
  const flows = [
    {
      rows: [
        [
          'Partner onboarding',
          'Request production access and specify the data your product needs.',
          'Share connection details and setup instructions with approved teams.',
        ],
        [
          'Request user consent',
          'Start OAuth with PKCE and request the scopes your integration needs.',
          'Show the user which data your application wants to read.',
        ],
        [
          'Exchange the code',
          'Send the authorization code and PKCE verifier to the token endpoint.',
          'Issue credentials tied to the user, client and approved scopes.',
        ],
      ],
      label: 'Review permissions',
      attr: 'data-privacy',
      note: 'Each user approves your application separately.',
    },
    {
      rows: [
        [
          'Find a workout',
          'Call <code>list_activities</code> for a sport and date range.',
          'Return matching summaries and a reference for each activity.',
        ],
        [
          'Request a series',
          'Pass the reference and metrics to <code>get_activity_chart_data</code>.',
          'Return the selected series with timestamps relative to the start or distances along the route.',
        ],
        [
          'Display the result',
          'Render the series in your interface. Use <code>get_activity_samples</code> to inspect an interval.',
          'Return paginated readings for the requested interval, including gaps.',
        ],
      ],
      label: 'Try the request',
      attr: 'data-preset="chart"',
      note: 'The response contains values and units. Your application draws the chart.',
    },
    {
      rows: [
        [
          'Disconnect',
          'Stop scheduled requests when a user removes the connection.',
          'Users can revoke the connection directly in Connections → MCP.',
        ],
        [
          'Invalidate access',
          'Revoke the current grant when a user disconnects in your product.',
          'Reject new requests that use revoked credentials. Other clients keep their own grants.',
        ],
        [
          'Handle retained data',
          'Apply your retention and deletion policies to records already received.',
          'Require a new authorization before resuming access.',
        ],
      ],
      label: 'Test permissions',
      attr: 'data-simulate',
      note: 'Revocation stops future reads. It cannot erase copies already held by the partner.',
    },
  ];

  const flow = flows[n];
  $('#stage').innerHTML =
    '<table class="matrix"><thead><tr><th>Step</th><th>Partner application</th><th>Quantified Self</th></tr></thead><tbody>' +
    flow.rows
      .map(
        ([step, partner, qs]) =>
          '<tr><th scope="row">' + step + '</th><td>' + partner + '</td><td>' + qs + '</td></tr>',
      )
      .join('') +
    '</tbody></table><div class="matrix-foot"><p>' +
    flow.note +
    '</p>' +
    link(flow.label, flow.attr) +
    '</div>';
  all('[data-stage]').forEach((el, i) => el.setAttribute('aria-pressed', String(i === n)));
}

// The preview is abbreviated for reading. Copy always gives the full JSON.
let exampleJson;

function compactJson(value) {
  return JSON.stringify(value, null, 2).replace(
    /\[\s+((?:"(?:heart_rate|power)"|\d+)(?:,\s*(?:"(?:heart_rate|power)"|\d+))*)\s+\]/g,
    (_, items) => '[' + items.replace(/,\s+/g, ', ') + ']',
  );
}

const chartCall = compactJson(request('chart', defaults('chart')));

function landingSample(kind) {
  const isRequest = kind === 'request';
  const output = isRequest ? null : execute('chart', defaults('chart')).json;
  exampleJson = isRequest ? chartCall : JSON.stringify(output, null, 2);

  const excerpt = output?.series
    ? {
        ...output,
        series: output.series.map((s) => ({
          metric: s.metric,
          canonicalUnit: s.canonicalUnit,
          xValues: s.xValues.slice(0, 4),
          values: s.values.slice(0, 4),
        })),
      }
    : output;

  $('#snippet').innerHTML = highlight(isRequest ? chartCall : compactJson(excerpt));
  $('#snippet').scrollTop = 0;
  $('#example-label').textContent = isRequest
    ? 'Sample tool call'
    : output.series
      ? 'First 4 of 240 points'
      : 'Permission required';
  const copyButton = $('[data-copy=example]');
  copyButton.title = isRequest ? 'Copy tool parameters' : 'Copy full sample response';
  copyButton.setAttribute('aria-label', copyButton.title);
  all('[data-sample]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sample === kind)));
}

async function loadMenus() {
  if (window.staticPortalRender || $('#menu-theme')) return;

  const theme = document.createElement('link');
  theme.id = 'menu-theme';
  theme.rel = 'stylesheet';
  theme.href = 'menus/styles.css';

  const styles = new Promise((resolve, reject) => {
    theme.onload = resolve;
    theme.onerror = reject;
  });

  document.head.append(theme);

  try {
    const [{ registerMenus }] = await Promise.all([import('./menus/main.js'), styles]);
    await registerMenus();
  } catch {
    dialog('Menus unavailable', '<p>Reload the page to try loading the selection menus again.</p>');
  }
}

function show(next) {
  // A Material overlay lives outside the page section hidden by history navigation.
  $('qs-choice button[aria-expanded="true"]')?.click();
  concept = next;

  if (concept === 'platform') landingSample('request');

  if (concept === 'catalog') filterTools();

  if (concept === 'a2a') renderAgentPreview();

  all('.concept').forEach((el) => (el.hidden = el.id !== concept));
  all('.navlinks a').forEach((el) => {
    if (el.dataset.concept === concept) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  updateMetadata(concept);

  if (modal.open) modal.close();

  if (concept === 'playground') {
    if (response) renderResult();
    else load('chart');
  }

  if ($('#' + concept + ' qs-choice')) loadMenus();
  $('#site').scrollTop = 0;
}

function go(next) {
  if (concept !== next) history.pushState(null, '', pageUrl(next));
  show(next);
  const heading = $('#' + concept + ' h1');
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function notify(text) {
  clearTimeout(timer);
  $('#status').textContent = text;
  $('#status').hidden = false;
  timer = setTimeout(() => ($('#status').hidden = true), 1800);
}

async function copy(which) {
  let str;

  switch (which) {
    case 'agent':
      str = $('.agent-output pre:not([hidden])').textContent;
      break;
    case 'example':
      str = exampleJson;
      break;
    case 'docs':
      str = chartCall;
      break;
    case 'mapping':
      str = $('#mapping').textContent;
      break;
    case 'request':
      str = JSON.stringify(request(tool, params), null, 2);
      break;
    case 'result':
      str = JSON.stringify(response.json, null, 2);
      break;
    default:
      return;
  }

  try {
    await navigator.clipboard.writeText(str);
    notify(which === 'mapping' ? 'Code copied' : 'JSON copied');
  } catch {
    dialog(
      'Copy sample',
      '<p>Copy this selection using your browser.</p><textarea id="select-copy" readonly aria-label="Text to copy"></textarea>',
    );
    $('#select-copy').value = str;
    $('#select-copy').select();
  }
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('button,a[data-concept],a[data-preset],a[data-privacy]');

  if (!target || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;

  if (target.tagName === 'A') event.preventDefault();
  const d = target.dataset;

  if ('concept' in d) go(d.concept);

  if ('sample' in d) landingSample(d.sample);

  if ('privacy' in d) privacy();

  if ('simulate' in d) {
    go('playground');
    grants();
  }

  if ('stage' in d) stage(Number(d.stage));

  if ('preset' in d) {
    const keep =
      concept === 'playground' && [tool, d.preset].every((k) => ['chart', 'samples', 'laps'].includes(k));

    const moving = concept !== 'playground';
    load(d.preset, keep ? { id: params.id, lap: params.lap } : {});

    if (moving) go('playground');
  }

  if ('page' in d) {
    page += Number(d.page);
    renderTable();
  }

  if ('input' in d) showInput(d.input);

  if ('format' in d) {
    format = d.format;
    page = 0;
    renderResult();
  }

  if ('arg' in d) {
    change(d.arg, Number(d.num));
    $('[data-arg="' + d.arg + '"][data-num="' + d.num + '"]').focus({ preventScroll: true });
  }

  if ('activity' in d) load('chart', { id: Number(d.activity) });

  if ('lap' in d) drill('samples', Number(d.lap));

  if ('day' in d) openDay(Number(d.day));

  if ('drill' in d) drill(d.drill);

  if ('grants' in d) grants();

  if ('replay' in d) {
    const record = historyItems[Number(d.replay)];
    modal.close();
    load(record.tool, record.params, record.format);
  }

  if ('copy' in d) copy(d.copy);
});

window.addEventListener('popstate', () => show(currentView()));

if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

all('i').forEach((el) => el.setAttribute('aria-hidden', 'true'));

stage(1);

$('#guide-call').innerHTML = highlight(chartCall);

show(currentView());

document.fonts?.ready.then(draw);

let resizing;

window.addEventListener('resize', () => {
  cancelAnimationFrame(resizing);
  resizing = requestAnimationFrame(draw);
});
