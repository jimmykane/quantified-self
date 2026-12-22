import { readClient, withLocalConsent } from './oauth.mjs';
import { safeCode, validateAccount } from './run.mjs';

async function main() {
  const [command, ...extra] = process.argv.slice(2);

  if (extra.length || !['validate', 'live'].includes(command)) {
    console.error('Usage: node tools/google-health/cli.mjs validate|live');
    process.exitCode = 2;

    return;
  }

  if (command === 'validate') {
    const { validateFixtures } = await import('./fixtures.mjs');
    console.log(await validateFixtures());

    return;
  }

  if (['CI', 'K_SERVICE', 'FUNCTION_TARGET', 'FUNCTIONS_EMULATOR', 'GAE_ENV', 'CLOUD_RUN_JOB'].some(k => process.env[k])) {
    throw new Error('Local execution required');
  }

  const controller = new AbortController();

  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort());

  const report = await withLocalConsent(readClient(), authorize => validateAccount(authorize, undefined, controller.signal), url => {
    console.log('Open ' + url + ' with the development test account. Authorize activity first, then location for TCX.');
  }, controller.signal);

  console.log(JSON.stringify(report));

  if (report.outcome !== 'sampled') process.exitCode = 1;
}

// Do not print raw library errors, authorization responses, URLs, paths or stack traces.
main().catch(error => {
  console.error('Validation stopped (' + safeCode(error) + '). See docs/google-health-validation.md.');
  process.exitCode = 1;
});
