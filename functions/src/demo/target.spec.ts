import { expect, it } from 'vitest';
import { LOCAL_ENDPOINTS as env, parseCommand, PROJECT } from './target';

const now = Date.UTC(2026, 11, 27);
const target = ['--project', PROJECT, '--uid', 'pilot-12345678'];

it('defaults to preview and requires exact target and manifest for mutations', () => {
  expect(parseCommand(target, now, env).action).toBe('plan');
  expect(() => parseCommand(['apply', ...target], now, env)).toThrow();
  expect(() => parseCommand(['resume', ...target, '--run', '0'.repeat(64), '--confirm-uid', 'pilot-98765432'], now, env)).toThrow();
});

it.each(Object.keys(env))('fails closed without the exact %s', key => {
  expect(() => parseCommand(target, now, { ...env, [key]: 'other' })).toThrow();
});

it.each([['--anchor', '2026-02-29'], ['--anchor', '2026-12-28'], ['--expires', '2027-01-27'], ['--timezone', 'Europe/Berlin'],
  ['--uid', 'pilot-second01'], ['--uid', '../other'], ['--project', 'quantified-self-io'], ['--force']])('rejects invalid %s', (...flags) => {
  expect(() => parseCommand([...target, ...flags], now, env)).toThrow();
});

it('resumes only by stored run and rejects changes to the dataset on resume', () => {
  const args = ['resume', ...target, '--run', '0'.repeat(64), '--confirm-uid', 'pilot-12345678'];
  expect(parseCommand(args, now, env).action).toBe('resume');
  expect(() => parseCommand([...args, '--seed', 'changed'], now, env)).toThrow();
});

it('refuses hosted runtimes even with emulator variables set', () => {
  expect(() => parseCommand(target, now, { ...env, K_SERVICE: 'hosted' })).toThrow();
});
