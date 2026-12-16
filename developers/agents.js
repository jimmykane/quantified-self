// Illustrative A2A message and task bodies. The same local reads power the MCP playground.
function agentReport(peak, sport, metric) {
  const { label, canonical, statSuffix } = metrics[metric];
  const average = 'average' + statSuffix;
  const query = { ...defaults('list'), sport, limit: peak ? 1 : 2 };
  const { activities } = execute('list', query).json;
  const latest = list.find((a) => a.ref === activities[0].activityRef);
  const name = label.toLowerCase();
  let values, finding, method;

  if (peak) {
    const { items } = execute('laps', { ...defaults('laps'), id: latest.id }).json;
    values = items.map((lap) => ({ label: 'Lap ' + lap.lapNumber, value: lap.stats[average] }));
    const highest = values.reduce((a, b) => (a.value >= b.value ? a : b));
    finding = highest.label + ' had the highest average ' + name + '.';
    method = 'Compared lap averages from the ' + date(latest.i) + ' workout using list_activities and list_activity_laps.';
  } else {
    values = activities.map((a) => ({ label: dateFormat.format(a.startTimeMs), value: a.stats[average] }));
    const [current, previous] = values;
    const change = current.value > previous.value ? 'higher' : 'lower';
    finding = current.value === previous.value
      ? 'Average ' + name + ' was the same in both workouts.'
      : 'Average ' + name + ' was ' + change + ' on ' + current.label + ' than on ' + previous.label + '.';
    method = 'Compared the two latest ' + sport.toLowerCase() + ' workouts returned by list_activities.';
  }

  const series = { sport, metric, aggregation: 'average', unit: canonical, values };

  return { finding, series, method, latest };
}

function showAgentReport({ finding, series, method, latest }, peak) {
  const { metric, sport, values } = series;
  const { display, unit } = metrics[metric];
  const max = Math.max(...values.map((row) => row.value));

  const rows = values.map((row) => {
    const bar = document.createElement('span');
    bar.style.width = (100 * row.value) / max + '%';
    const track = document.createElement('div');
    track.append(bar);
    const line = document.createElement('li');
    line.classList.toggle('peak', peak && row.value === max);
    line.append(row.label, track, display[row.value] + ' ' + unit);

    return line;
  });

  $('#agent-chart').replaceChildren(...rows);
  $('#agent-finding').textContent = finding;
  $('#agent-method').textContent = method;
  const source = $('#agent-source');
  source.textContent = peak ? 'Inspect laps in playground' : 'Inspect workouts in playground';
  source.onclick = () => {
    if (peak) load('laps', { id: latest.id });
    else load('list', { sport });

    go('playground');
  };
}

function showAgentView(view) {
  for (const button of all('[data-agent-view]')) {
    const active = button.dataset.agentView === view;
    button.setAttribute('aria-pressed', String(active));
    $('#agent-' + button.dataset.agentView).hidden = !active;
  }

  $('[data-copy=agent]').hidden = view === 'report';
}

function renderAgentPreview(pending = false) {
  const peak = $('#agent-task').dataset.value === 'peak';
  const sport = $('#agent-sport').dataset.value;
  const metric = $('#agent-metric').dataset.value;
  const activity = sport === 'Cycling' ? 'ride' : 'run';
  const name = metrics[metric].label.toLowerCase();

  const prompt = peak
    ? 'Which lap had the highest average ' + name + ' on my latest ' + activity + '?'
    : 'Compare average ' + name + ' across my last two ' + activity + 's.';

  const message = { role: 'ROLE_USER', messageId: 'sample-request', parts: [{ text: prompt }] };
  const task = { id: 'sample-task', contextId: 'sample-context', metadata: { synthetic: true } };
  const download = $('#agent-download');
  const allowed = settings[read];
  $('#agent-prompt').textContent = prompt;
  $('#agent-request').innerHTML = codeBlock({ message });
  $('[data-agent-view=response]').disabled = pending;
  $('.agent-links').hidden = pending || !allowed;
  showAgentView('report');

  if (pending || !allowed) {
    $('#agent-chart').replaceChildren();
    $('#agent-method').textContent = '';
    $('#agent-response').replaceChildren();
    $('#agent-source').onclick = null;
    download.removeAttribute('href');
    $('#agent-finding').textContent = allowed
      ? 'Run the task to update the report.'
      : 'Activity access is off. Change permissions to run this task.';

    if (pending) return;

    task.status = { state: 'TASK_STATE_AUTH_REQUIRED' };
  } else {
    const report = agentReport(peak, sport, metric);
    showAgentReport(report, peak);
    task.status = { state: 'TASK_STATE_COMPLETED' };
    task.artifacts = [{
      artifactId: 'sample-analysis',
      name: 'Workout analysis',
      parts: [{ text: report.finding }, { data: report.series }],
    }];
    const example = { request: { message }, response: { task } };
    download.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(example, null, 2));
  }

  $('#agent-response').innerHTML = codeBlock({ task });
}

$('#agent-inputs').onchange = () => renderAgentPreview(true);

$('#agent-inputs').onsubmit = (event) => {
  event.preventDefault();
  renderAgentPreview();
  notify(settings[read] ? 'Sample report ready' : 'Activity permission required');

  if (innerWidth < 768) $('.agent-output').scrollIntoView({ block: 'start' });
};

for (const button of all('[data-agent-view]')) {
  button.onclick = () => showAgentView(button.dataset.agentView);
}
