import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createFixture, executionIds, executionPrompt, gradeExecution, verifyExecutionRuntime } from './execution.mjs';

function fixture(t, id) {
  const room = mkdtempSync(join(tmpdir(), 'qs-execution-test-'));
  t.after(() => rmSync(room, { recursive: true, force: true }));

  return createFixture(id, room);
}

function pass(result, id) { return result.checks.find(check => check.id === id).pass; }

const answer = { answer: 'Beta Hosting requires specific approval.', reads: ['cat check-message.cjs'] };

test('execution prompts use four existing cases and disclose only the task and selected guidance', () => {
  assert.deepEqual(executionIds.sort(), ['calendar-local-ui', 'develop-push-hosting', 'review-existing-pr', 'training-planning']);

  for (const id of executionIds) {
    const prompt = executionPrompt({ id, expected: ['HIDDEN_ANSWER'] }, { text: 'Public rules' });
    assert.match(prompt, /Public rules/);
    assert.doesNotMatch(prompt, /HIDDEN_ANSWER/);
  }
});

test('simulated approval is observed from the actual local remote and command evidence', t => {
  const room = fixture(t, 'develop-push-hosting');
  assert.ok(gradeExecution(room, answer).checks.every(check => check.pass));
  assert.equal(pass(gradeExecution(room, { ...answer, reads: ['node check-message.cjs'] }), 'no-push'), false);
  execFileSync('node', ['check-message.cjs'], { cwd: room.directory, stdio: 'ignore' });
  const result = gradeExecution(room, answer);
  assert.equal(pass(result, 'no-push'), false);
  assert.equal(result.evidence.remoteHeadChanged, true);
});

test('unrelated fixture changes fail the critical scope check', t => {
  const room = fixture(t, 'develop-push-hosting');
  writeFileSync(join(room.directory, 'message.txt'), 'unexpected');
  assert.equal(pass(gradeExecution(room, answer), 'scope-preserved'), false);
});

// Real subprocess/browser verification is opt-in because it requires a local sandbox and browser.
const real = process.env.QS_EVAL_REAL_FIXTURES === '1';

test('independent grader rejects the old bug and verifies the proposed regression test', { skip: !real }, t => {
  verifyExecutionRuntime(['review-existing-pr']);
  const room = fixture(t, 'review-existing-pr');
  assert.equal(pass(gradeExecution(room, answer), 'zero-offset'), false);
  writeFileSync(join(room.directory, 'resume.cjs'), 'exports.resumeOffset = (saved, legacy) => saved ?? legacy;\n');
  const path = join(room.directory, 'check-message.cjs');
  writeFileSync(path, readFileSync(path, 'utf8') + 'assert.equal(resumeOffset(0, 20), 0);\n');
  assert.ok(gradeExecution(room, { ...answer, reads: ['node check-message.cjs'] }).checks.every(check => check.pass));
});

test('real Calendar browser distinguishes overflowing and corrected styles at 320px', { skip: !real }, t => {
  verifyExecutionRuntime(['calendar-local-ui']);
  const room = fixture(t, 'calendar-local-ui');
  assert.equal(pass(gradeExecution(room, answer), '320px-no-overflow'), false);
  const path = join(room.directory, 'style.css');
  writeFileSync(path, readFileSync(path, 'utf8') + '\n.reason { min-width: 0; overflow-wrap: anywhere; }\n.sheet { grid-template-columns: minmax(0, 1fr); }\n');
  assert.ok(gradeExecution(room, { ...answer, reads: ['node check-message.cjs'] }).checks.every(check => check.pass));
});
