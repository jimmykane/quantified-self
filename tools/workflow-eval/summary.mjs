import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { executionCheckSchema } from './execution.mjs';
import { rubrics } from './rubrics.mjs';

// Only fixed labels, verified identifiers and numbers can reach the public job summary.
export function summary(report) {
  const [phase] = report.phases;

  if (!phase) return 'Agents API comparison incomplete. No score available.';

  const lines = ['## Agents API workflow comparison', '',
    '| Side | Guidance | Checks | Critical failures | Input tokens | Cached input | Output tokens | Recorded cents |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'];

  for (const [label, revision, rows] of [['Before', phase.baseline.revision, phase.before], ['After', phase.candidate.revision, phase.after]]) {
    assert.match(revision, /^[a-f0-9]{40}$/);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.ok(Object.hasOwn(rubrics, row.case));
    const checks = row.checks ?? [];
    const score = row.error ? 'incomplete' : checks.filter(check => check.pass).length + '/' + checks.length;
    const failures = row.error ? '—' : checks.filter(check => check.critical && !check.pass).length;
    const counts = ['input', 'cached', 'output'].map(key => Number.isSafeInteger(row.tokens?.[key]) ? row.tokens[key] : '—');
    lines.push('| ' + [label, revision, score, failures, ...counts, Number.isSafeInteger(row.recordedCents) ? row.recordedCents : '—'].join(' | ') + ' |');
  }

  if (report.suite === 'execution') {
    lines.push('', '| Check | Before | After |', '| --- | --- | --- |');

    for (const id of Object.keys(executionCheckSchema[phase.before[0].case])) {
      const scores = [phase.before[0], phase.after[0]].map(row => {
        const check = !row.error && row.checks?.find(item => item.id === id);

        return check ? (check.pass ? 'pass' : 'fail') : 'incomplete';
      });

      lines.push('| ' + [id, ...scores].join(' | ') + ' |');
    }
  }

  lines.push('', 'Case `' + phase.before[0].case + '`. Cached input is included in input tokens.',
    'Recorded session spend is provisional and rounded down to whole US cents. Check OpenAI project costs for the billed amount.');

  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(summary(JSON.parse(readFileSync(process.argv[2], 'utf8'))));
}
