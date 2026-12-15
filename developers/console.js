function renderLibrary() {
  const q = $('#find').value.trim().toLowerCase();
  $('#library').innerHTML =
    [
      ['Activities', ['list', 'chart', 'laps', 'samples']],
      ['Metrics', ['metric']],
      ['Sleep', ['sleep']],
    ]
      .map(([group, keys]) => {
        const filtered = keys.filter((k) =>
          [group, tools[k].label, tools[k].name].join(' ').toLowerCase().includes(q),
        );

        return filtered.length
          ? '<h3>' +
              group +
              '</h3>' +
              filtered
                .map(
                  (k) =>
                    '<button aria-pressed="' +
                    (tool === k) +
                    '" data-preset="' +
                    k +
                    '" title="' +
                    tools[k].name +
                    '">' +
                    tools[k].label +
                    (settings[tools[k].scope] ? '' : symbol('lock')) +
                    '</button>',
                )
                .join('')
          : '';
      })
      .join('') || '<p>No matching tools</p>';
}

function selectField(name, label, options, full = false) {
  return (
    '<div class="' +
    (full ? 'full' : '') +
    '"><label for="field-' +
    name +
    '" class="field-label">' +
    label +
    '</label><select data-field="' +
    name +
    '" id="field-' +
    name +
    '">' +
    options
      .map(
        ([id, text]) =>
          '<option value="' + id + '" ' + (params[name] === id ? 'selected' : '') + '>' + text + '</option>',
      )
      .join('') +
    '</select></div>'
  );
}

function segments(name, label, values) {
  return (
    '<div><div class="field-label">' +
    label +
    '</div><div class="segments" role="group" aria-label="' +
    label +
    '">' +
    values
      .map(
        (x) =>
          '<button data-arg="' +
          name +
          '" data-num="' +
          x +
          '" aria-pressed="' +
          (params[name] === x) +
          '">' +
          x +
          '</button>',
      )
      .join('') +
    '</div></div>'
  );
}

function renderParams() {
  const key = tool,
    a = list[params.id];

  const periods = [
    [7, '7–13 Dec 2026'],
    [14, '30 Nov – 13 Dec 2026'],
  ];

  if (params.day !== undefined) periods.unshift([1, date(params.day) + ' 2026']);
  const when = selectField('period', 'Date range', periods);

  const sport = selectField(
    'sport',
    'Activity type',
    (key === 'list' ? ['All', 'Cycling', 'Running'] : ['Running', 'Cycling']).map((x) => [
      x,
      x === 'All' ? 'All sports' : x,
    ]),
  );

  const target = selectField(
    'id',
    'Activity',
    list.map((row) => [row.id, row.sport + ' · ' + date(row.i) + ' · ' + row.distance.text]),
    true,
  );

  const checks =
    '<div class="full"><div class="field-label">Metrics</div><div class="metrics">' +
    [
      ['hr', 'Heart rate'],
      ['power', 'Power'],
    ]
      .map(
        ([k, label]) =>
          '<label><input type="checkbox" data-field="' +
          k +
          '" ' +
          (params[k] ? 'checked' : '') +
          '>' +
          label +
          '</label>',
      )
      .join('') +
    '</div></div>';

  const interval = selectField(
    'lap',
    'Sample window',
    lapsFor(a).map(([s, e], i) => [i, 'Lap ' + (i + 1) + ' · ' + elapsed(s) + ' – ' + elapsed(e)]),
    true,
  );

  const zone = '<div><div class="field-label">Time zone</div><code>UTC</code></div>';
  $('#parameters').innerHTML = {
    list: when + sport + segments('limit', 'Maximum activities', [5, 10, 20]),
    chart: target + checks + segments('points', 'Maximum points per stream', [60, 120, 240]),
    laps: target,
    samples: target + interval + checks,
    metric: sport + when + zone,
    sleep: when + zone,
  }[key];
  $('#scope').innerHTML = 'Scope  ' + tools[key].scope;
  $('#scope').classList.toggle('blocked', !settings[tools[key].scope]);
  $('#request').innerHTML = selected(params).length
    ? codeBlock(request(key, params))
    : 'Select a metric in Parameters.';
  $('#tool-name').textContent = tools[key].name;
  $('#description').textContent = tools[key].desc;
  $('#access-label').textContent = 'Permissions · ' + Object.values(settings).filter(Boolean).length + '/3';
  $('#run').disabled = !selected(params).length;
  $('[data-copy=request]').disabled = $('#run').disabled;
  showInput(input);
}

function showInput(m) {
  input = m;
  all('[data-input]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.input === m));
  $('#parameters').hidden = m !== 'form';
  $('#request-box').hidden = m !== 'json';
}

function renderResult() {
  const unavailable = draft || response.denied,
    empty = !response.rows.length;

  all('[data-format]').forEach((el) => {
    el.setAttribute('aria-pressed', el.dataset.format === format);
    el.disabled =
      unavailable ||
      (empty && el.dataset.format !== 'json') ||
      (el.dataset.format === 'chart' && !response.chart);
  });
  $('[data-copy=result]').disabled = unavailable;
  $('#graph').hidden = unavailable || empty || format !== 'chart';
  $('#summary').hidden = $('#graph').hidden;
  $('#json').hidden = unavailable || format !== 'json';
  $('#table').hidden = unavailable || empty || format !== 'table';
  $('#notice').hidden = !unavailable && (!empty || format === 'json');
  $('#drill').hidden = unavailable || empty;

  if (draft || response.denied) {
    $('#graph').ariaLabel = 'Sample chart unavailable';
    $('#table').replaceChildren();
    $('#result').replaceChildren();
    $('#summary').replaceChildren();
    $('#drill').replaceChildren();

    if (chart) chart.clear();
  }

  if (draft) {
    const valid = selected(params).length > 0;
    $('#notice').innerHTML =
      symbol('tune') +
      '<h3>' +
      (valid ? 'Parameters changed' : 'Select a metric') +
      '</h3><p>' +
      (valid
        ? 'Run the query to refresh the sample result.'
        : 'Choose heart rate or power to run this query.') +
      '</p>';
    $('#state').textContent = 'Awaiting query';

    return;
  }

  if (response.denied) {
    $('#notice').innerHTML =
      symbol('lock') +
      '<h3>Permission required</h3><p>The sample account has not granted <code>' +
      tools[tool].scope +
      '</code>.</p><button class="btn outline" data-grants>Review permissions</button>';
    $('#state').innerHTML = '<span class="warning">Access denied</span>';

    return;
  }

  if (empty)
    $('#notice').innerHTML =
      symbol('search_off') + '<h3>No matching activities</h3><p>Change the date range or activity type.</p>';
  $('#drill').innerHTML = '<span>' + response.note + '</span>' + response.drills.join('');
  $('#state').innerHTML =
    '<b>Sample result</b><span>' +
    (new TextEncoder().encode(JSON.stringify(response.json)).length / 1024).toFixed(1) +
    ' KB · JSON</span>';

  if (format === 'table' && !empty) renderTable();

  if (format === 'json') {
    $('#result').innerHTML = codeBlock(response.json);
    $('#json').scrollTop = 0;
  }

  if (format === 'chart' && !empty) {
    $('#summary').innerHTML = response.stats
      .map(
        ([name, value, unit, id]) =>
          '<div><div class="mini-label">' +
          (id ? '<b style="background:' + color(id) + '"></b>' : '') +
          name +
          '</div><div class="value">' +
          value +
          (unit ? ' <span>' + unit + '</span>' : '') +
          '</div></div>',
      )
      .join('');
    draw();
  }
}

function renderTable() {
  const rows = response.rows.slice(page * 6, (page + 1) * 6);
  $('#table').innerHTML =
    '<div class="table-scroll"><table><thead><tr>' +
    response.head.map((h) => '<th>' + h + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + r.map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>' +
    '<div class="pager">' +
    (page * 6 + 1) +
    '–' +
    (page * 6 + rows.length) +
    ' of ' +
    response.rows.length +
    (response.rows.length > 6
      ? '<button class="icon" aria-label="Previous rows" data-page="-1" ' +
        (page ? '' : 'disabled') +
        '>' +
        symbol('chevron_left') +
        '</button><button class="icon" aria-label="Next rows" data-page="1" ' +
        (page * 6 + 6 >= response.rows.length ? 'disabled' : '') +
        '>' +
        symbol('chevron_right') +
        '</button>'
      : '') +
    '</div>';
}

function loadChartLibrary() {
  if ($('#chart-library')) return;
  const script = document.createElement('script');
  script.id = 'chart-library';
  script.src = 'assets/echarts.min.js';
  script.onload = draw;

  script.onerror = () => {
    script.remove();

    if (concept !== 'playground' || format !== 'chart' || draft || response.denied) return;
    format = 'table';
    renderResult();
    notify('Chart unavailable. Showing the data table.');
  };

  document.head.append(script);
}

function draw() {
  if (
    concept !== 'playground' ||
    !response ||
    format !== 'chart' ||
    draft ||
    response.denied ||
    !response.series
  )
    return;
  const box = $('#graph');

  if (!box.clientWidth) return;

  if (!window.echarts) return loadChartLibrary();

  if (!chart) chart = echarts.init(box, null, { renderer: 'svg' });

  const gridColor = css('edge'),
    ink = css('muted'),
    compact = box.clientWidth < 385;

  const label = { color: ink, fontFamily: 'Inter', fontSize: compact ? 10 : 11 };

  const sets = response.series,
    stream = !!response.times,
    both = sets.length > 1;

  const tip = {
    trigger: 'axis',
    renderMode: 'richText',
    confine: true,
    backgroundColor: css('surface'),
    borderColor: gridColor,
    textStyle: { fontFamily: 'Inter', fontSize: 12, color: css('ink') },
    axisPointer: { type: 'line', lineStyle: { color: ink, type: 'dashed' } },
    formatter: (items) => {
      const i = items[0].dataIndex;
      const title = stream ? elapsed(response.times[i]) : response.labels[i];

      return (
        title +
        '\n' +
        sets
          .map(({ id, values }) => {
            if (id === 'distance') return 'Distance  ' + response.rows[i][1];

            if (id === 'sleep') return 'Sleep  ' + response.rows[i][1];
            const m = metrics[id];

            return m.label + '  ' + m.display[values[i]] + ' ' + m.unit;
          })
          .join('\n')
      );
    },
  };

  const axes = sets.map(({ id }, i) => {
    const hr = id === 'heart_rate',
      power = id === 'power',
      sleep = id === 'sleep';

    return {
      type: 'value',
      min: hr ? 80 : sleep ? 300 : 0,
      max: hr ? 200 : power ? 400 : sleep ? 540 : undefined,
      interval: hr ? 30 : power ? 100 : sleep ? 60 : undefined,
      splitNumber: 4,
      axisLabel: {
        ...label,
        color: both ? color(id) : label.color,
        formatter: (v) => (sleep ? v / 60 + 'h' : v),
      },
      splitLine: { show: i === 0, lineStyle: { type: 'solid', color: gridColor } },
      axisTick: { show: false },
      axisLine: { show: false },
    };
  });

  const xAxis = {
    axisTick: { show: false },
    axisLine: { show: false },
    axisLabel: { ...label, margin: 12, hideOverlap: true },
    splitLine: { show: false },
  };

  if (stream) {
    const t = response.times,
      first = t[0],
      last = t.at(-1),
      end = tool === 'samples' ? last + 1 : list[params.id].seconds;

    Object.assign(xAxis, {
      type: 'value',
      min: first,
      max: end,
      interval: (end - first) / (compact ? 3 : 5),
    });
    xAxis.axisLabel.formatter = (v) => elapsed(Math.round(v));
  } else {
    Object.assign(xAxis, { type: 'category', data: response.labels });
    xAxis.axisLabel.interval =
      tool === 'laps' ? 0 : compact ? (params.period === 7 ? 1 : 3) : params.period === 7 ? 0 : 1;
  }

  const series = sets.map(({ id, values }, i) => {
    const c = color(id),
      bar = id === 'distance' || (tool === 'laps' && id === 'power');

    return {
      type: bar ? 'bar' : 'line',
      name: id,
      yAxisIndex: i,
      z: id === 'heart_rate' ? 4 : 2,
      data: stream ? values.map((v, j) => [response.times[j], v]) : values,
      showSymbol: !stream,
      symbol: 'circle',
      symbolSize: 5,
      smooth: false,
      barWidth: '58%',
      lineStyle: { width: 1.55, color: c },
      itemStyle: { color: c },
    };
  });

  box.ariaLabel =
    tools[tool].label + ' · ' + response.stats.map((x) => x.filter(Boolean).slice(0, 3).join(' ')).join(', ');
  chart.resize();
  chart.setOption(
    {
      animation: false,
      grid: { left: 35, right: both ? 35 : 22, top: 15, bottom: 29 },
      xAxis,
      yAxis: axes,
      tooltip: tip,
      series,
    },
    true,
  );
  chart.off('click');

  if (tool === 'metric') chart.on('click', (p) => openDay(p.dataIndex + 14 - params.period));

  if (tool === 'laps') chart.on('click', (p) => drill('samples', p.dataIndex));
}

function run(save = true) {
  if (!selected(params).length) return;
  response = execute(tool, params);
  page = 0;
  draft = false;

  if (!response.denied && !response.chart && format === 'chart') format = 'table';

  if (save) {
    historyItems.unshift({ tool, params: { ...params }, format, denied: !!response.denied });
    historyItems = historyItems.slice(0, 15);
  }

  $('#count').textContent = historyItems.length;
  renderResult();
}

function load(key, overrides = {}, style) {
  tool = key;
  params = { ...defaults(key), ...overrides };
  format = style || (['list', 'laps', 'samples'].includes(key) ? 'table' : 'chart');
  input = 'form';
  $('#find').value = '';
  renderLibrary();
  renderParams();
  run();

  if (concept === 'playground' && innerWidth < 768 && !modal.open)
    $('.tool-meta').scrollIntoView({ block: 'start' });
}

function openDay(i) {
  load('list', { day: i, period: 1, sport: params.sport });
}

function change(name, value) {
  params[name] = value;

  if (name === 'id') params.lap = 0;

  if (name === 'period' && value !== 1) delete params.day;
  draft = true;
  renderParams();
  renderResult();
}

function drill(key, lap = params.lap) {
  const mix = selected(params).length ? { hr: params.hr, power: params.power } : {};

  if (['chart', 'laps', 'samples'].includes(key)) load(key, { ...mix, id: params.id, lap });
  else
    load(key, {
      period: params.period === 1 ? 14 : params.period,
      sport: params.sport === 'All' ? 'Running' : params.sport,
    });
}

$('#find').oninput = renderLibrary;

$('#parameters').onchange = (e) => {
  const x = e.target,
    name = x.dataset.field;

  if (name) {
    change(name, x.type === 'checkbox' ? x.checked : name === 'sport' ? x.value : Number(x.value));
    $('[data-field="' + name + '"]').focus({ preventScroll: true });
  }
};

$('#run').onclick = () => {
  run();

  if (innerWidth < 768) $('.outputs').scrollIntoView({ block: 'start' });
};

$('#reset').onclick = () => load(tool);

$('#scope').onclick = $('#manage').onclick = () => grants();

$('#history').onclick = () =>
  dialog(
    'Query history',
    '<p>Replay any of the last 15 sample requests with the current permissions. History clears when you reload.</p>' +
      historyItems
        .map(({ tool: k, params: p, denied }, i) => {
          const title = ['list', 'metric', 'sleep'].includes(k)
            ? (p.day !== undefined ? date(p.day) : p.period + ' days') +
              (k === 'sleep' ? '' : ' · ' + p.sport)
            : list[p.id].sport + ' · ' + date(list[p.id].i);

          return (
            '<button class="history-row" data-replay="' +
            i +
            '"><div><code>' +
            tools[k].name +
            '</code><small>' +
            title +
            (denied ? ' · Access denied' : '') +
            '</small></div>' +
            symbol('replay') +
            '</button>'
          );
        })
        .join(''),
  );
