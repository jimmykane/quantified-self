import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyOwnedMonitoring } from '../monitoring/apply.mjs';
import { runMonitoringCli } from '../monitoring/cli.mjs';
import { buildDemoAccountMonitoring, OWNER } from './definitions.mjs';

export const applyDemoAccountMonitoring = (bundle, request) => applyOwnedMonitoring(bundle, request, OWNER);
export const main = args => runMonitoringCli(args, buildDemoAccountMonitoring, applyDemoAccountMonitoring);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(() => {
  console.error('Demo monitoring failed. Check the target and channel. No private response was printed.'); process.exitCode = 1;
});
