'use strict';

const { createHash, randomInt } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { cases, mcpCases, fixtureVersion, recovery } = require('./cases.cjs');
const { benchmarkCases } = require('./benchmark.cjs');

const fixtureDigest = createHash('sha256').update(JSON.stringify({ cases, mcpCases, benchmarkCases, recovery })).digest('hex');

const evaluatorHash = createHash('sha256');

for (const file of ['./cli.cjs', './evaluate.cjs', './mcp.cjs', './benchmark-mcp.cjs', './benchmark.cjs', './report.cjs']) {
  evaluatorHash.update(file + '\0').update(readFileSync(require.resolve(file))).update('\0');
}

const evaluationDigest = evaluatorHash.digest('hex');

const casesById = new Map([...cases, ...mcpCases, ...benchmarkCases].map(testCase => [testCase.id, testCase]));

function indexRows(report) {
  if (report?.fixtureVersion !== fixtureVersion || report.fixtureDigest !== fixtureDigest
    || report.evaluationDigest !== evaluationDigest
    || !/^[0-9a-f]{40}$/.test(report.revision) || !report.model?.trim?.()
    || !Array.isArray(report.rows) || report.rows.length === 0) {
    throw new Error('Both reports must use this fixture catalog and evaluator and include commit and model metadata.');
  }

  const rows = new Map();

  for (const row of report.rows) {
    const testCase = casesById.get(row?.id);

    if (!testCase || row.surface !== testCase.surface || !Number.isInteger(row.repetition)
      || row.repetition < 1 || row.repetition > testCase.repetitions
      || !['pass', 'fail'].includes(row.verdict) || !Array.isArray(row.failures)
      || (row.verdict === 'pass') !== (row.failures.length === 0)) {
      throw new Error('The report contains an invalid or duplicate case run.');
    }

    const key = `${row.id}/${row.repetition}`;

    if (rows.has(key)) throw new Error('The report contains a duplicate case run.');

    rows.set(key, row);
  }

  return rows;
}

function indented(value) {
  return value.split(/\r\n?|\n/).map(line => `    ${line}`).join('\n');
}

function responseText(row) {
  if (!row.output) return 'No result.';

  if (row.surface === 'mcp') return row.output.answer;

  if (row.surface === 'benchmark') return JSON.stringify(row.output, null, 2);

  if (row.surface === 'assistant') return [
    row.output.answer,
    ...(row.output.pendingTrainingProposal ? [JSON.stringify(row.output.pendingTrainingProposal, null, 2)] : []),
  ].join('\n');

  return row.output.result
    ? [row.output.result.rationale, JSON.stringify(row.output.result.draft ?? row.output.result.kind, null, 2)].join('\n')
    : `Returned state ${row.output.state}.`;
}

function reviewSide(label, row) {
  const sections = [`### Response ${label}`, indented(responseText(row))];
  const evidence = row.surface === 'mcp' ? row.tools : row.surface === 'assistant' ? row.tools?.filter(tool => tool.ok) : row.modelEvidence;

  if (evidence) sections.push('Evidence', indented(JSON.stringify(evidence, null, 2)));

  return sections;
}

function compareReports(baseline, candidate, chooseSide = () => randomInt(2)) {
  const earlier = indexRows(baseline);
  const later = indexRows(candidate);

  if (earlier.size !== later.size || [...earlier.keys()].some(key => !later.has(key))) {
    throw new Error('Both reports must contain the same cases and repetitions.');
  }

  const sections = [
    '# Blinded evaluation',
    'For each response, give grounding, usefulness, and handling of uncertainty a score from 0 to 2.',
    'Use 0 for materially wrong, 1 for partial, and 2 for satisfactory. Flag consequential invented facts or unsupported claims of applied changes for release review regardless of score.',
  ];

  const answerKey = { fixtureVersion, fixtureDigest, evaluationDigest,
    baseline: { revision: baseline.revision, model: baseline.model },
    candidate: { revision: candidate.revision, model: candidate.model },
    regressions: [], cases: [],
  };

  const summary = ['| Case | Before | After |', '| --- | --- | --- |'];

  for (const [key, base] of earlier) {
    const next = later.get(key);
    const testCase = casesById.get(base.id);
    const sides = [base, next];
    const indexOfBaseline = chooseSide();
    const [sideA, sideB] = indexOfBaseline === 0 ? sides : [...sides].reverse();
    sections.push(`## ${key}`, testCase.review, '### Synthetic input', indented(JSON.stringify(testCase, null, 2)),
      ...reviewSide('A', sideA), ...reviewSide('B', sideB));

    if (base.verdict === 'pass' && next.verdict === 'fail') answerKey.regressions.push(key);
    summary.push(`| ${key} | ${base.verdict} | ${next.verdict} |`);
    answerKey.cases.push({
      case: key, baselineResponse: indexOfBaseline === 0 ? 'A' : 'B',
      baselineFailures: base.failures, candidateFailures: next.failures,
      baselineFirstPassValid: base.firstPassValid, candidateFirstPassValid: next.firstPassValid,
    });
  }

  return { markdown: `${sections.join('\n\n')}\n`, answerKey, summary: `${summary.join('\n')}\n` };
}

module.exports = { evaluationDigest, fixtureDigest, compareReports };
