import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emulatorEnvironment } from './functions-emulator-suites.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = 'demo-test';
const host = '127.0.0.1';
const services = ['firestore', 'storage', 'hub', 'logging'];

async function availablePorts() {
  const servers = new Map();

  try {
    for (const service of services) {
      const server = createServer().listen(0, host);
      servers.set(service, server);
      await once(server, 'listening');
    }

    return Object.fromEntries([...servers].map(([service, server]) => [service, server.address().port]));
  } finally {
    await Promise.all([...servers.values()].map(server => new Promise(resolve => server.close(resolve))));
  }
}

export function stageRulesConfig(directory, ports) {
  const config = JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8'));
  const { rules, indexes } = config.firestore;
  const storageRules = config.storage.find(site => site.target === 'production').rules;

  for (const filename of [rules, indexes, storageRules]) {
    copyFileSync(join(root, filename), join(directory, filename));
  }

  const emulators = Object.fromEntries(services.map(service => [service, { host, port: ports[service] }]));
  const file = join(directory, 'firebase.json');
  writeFileSync(file, JSON.stringify({
    firestore: { rules, indexes },
    storage: { rules: storageRules },
    emulators: { ...emulators, ui: { enabled: false }, singleProjectMode: false },
  }));

  return file;
}

export function rulesTestArgs(configFile) {
  return ['run', 'firebase', '--', 'emulators:exec', '--project', project, '--config', configFile,
    '--only', 'firestore,storage', 'npx vitest run --config vitest.rules.config.ts'];
}

async function main() {
  const directory = mkdtempSync(join(tmpdir(), 'qs-rules-'));

  try {
    const ports = await availablePorts();
    const config = stageRulesConfig(directory, ports);

    const env = {
      ...emulatorEnvironment(process.env),
      GCLOUD_PROJECT: project,
      GOOGLE_CLOUD_PROJECT: project,
      // Isolate Firebase's temporary hub locator from other demo-test runs.
      TMPDIR: directory,
      TMP: directory,
      TEMP: directory,
      FIRESTORE_RULES_EMULATOR_PORT: String(ports.firestore),
      STORAGE_RULES_EMULATOR_PORT: String(ports.storage),
    };

    const result = spawnSync('npm', rulesTestArgs(config), { cwd: root, env, stdio: 'inherit' });

    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
