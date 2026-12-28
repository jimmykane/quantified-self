import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertExternalPath } from '../local-functions.mjs';
import { project as localProject, readLocalEnvironment, root } from './local.mjs';

export function parseOptions(args) {
  const options = {};

  for (const arg of args) {
    if (['--execute', '--local'].includes(arg) && !options[arg.slice(2)]) {
      options[arg.slice(2)] = true;
      continue;
    }

    const match = /^--(project|confirm-project|stripe-account|accounts)=(.+)$/.exec(arg);

    if (!match || options[match[1]] !== undefined) throw new Error('Invalid or duplicate option.');
    options[match[1]] = match[2];
  }

  if (options.project !== (options.local ? localProject : 'quantified-self-io')) throw new Error('Select an exact billing project.');

  if (options.execute && options['confirm-project'] !== options.project) throw new Error('Confirm the exact project for execution.');

  if (!options.accounts || !/^acct_[A-Za-z0-9]+$/.test(options['stripe-account'] ?? '')) {
    throw new Error('Select an external account list and exact Stripe account.');
  }

  return options;
}

async function main(args) {
  const options = parseOptions(args);

  if (options.local) Object.assign(process.env, readLocalEnvironment());
  else if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.QS_BILLING_LOCAL) {
    throw new Error('Mixed cloud and emulator configuration.');
  }

  assertExternalPath(resolve(options.accounts));
  const accounts = JSON.parse(readFileSync(options.accounts, 'utf8'));

  if (!Array.isArray(accounts) || !accounts.length || accounts.length > 50
      || accounts.some(uid => typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))
      || new Set(accounts).size !== accounts.length) throw new Error('Provide 1 to 50 distinct account IDs.');
  const key = process.env.STRIPE_BILLING_KEY;

  if (!key || !(options.local ? /^(sk|rk)_test_/ : /^(sk|rk)_live_/).test(key)) throw new Error('Billing key mode mismatch.');
  const require = createRequire(resolve(root, 'functions/package.json'));
  const admin = require('firebase-admin');
  const Stripe = require('stripe');
  const stripe = new Stripe(key, { apiVersion: '2026-07-29.dahlia', timeout: 20_000 });
  const account = await stripe.accounts.retrieve();

  if (account.id !== options['stripe-account'] || (await stripe.balance.retrieve()).livemode === !!options.local) {
    throw new Error('Unexpected Stripe account or mode.');
  }

  const { retireBasicAccount } = require('./lib/functions/src/stripe/basic-retirement');
  const app = admin.initializeApp({ projectId: options.project });

  try {
    const results = [];

    for (const uid of accounts) {
      const result = await retireBasicAccount({
        db: app.firestore(), auth: app.auth(), stripe, livemode: !options.local,
      }, uid, !!options.execute);

      results.push({ row: results.length + 1, ...result,
        ...('expiresAt' in result ? { expiresAt: new Date(result.expiresAt).toISOString() } : {}) });

      if (options.execute && result.state === 'held') break;
    }

    const counts = {};

    for (const result of results) counts[result.state] = (counts[result.state] ?? 0) + 1;
    console.log(JSON.stringify({ execute: !!options.execute, requested: accounts.length, counts,
      unprocessed: accounts.length - results.length, results }, null, 2));

    return results.some(result => result.state === 'held') ? 1 : 0;
  } finally { await app.delete(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
    console.error('Basic retirement stopped. Check the environment, account selection and bounded input.');
    process.exitCode = 1;
  });
}
