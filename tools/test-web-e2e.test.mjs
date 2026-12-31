import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { demoAddress, demoProject } from './android/demo-fixtures.mjs';
import { assertDemoSession, removeExpectedLoginLog, webDemoEnvironment } from './test-web-e2e.mjs';

test('only one expected console log is removed and a matching uncaught error still fails the smoke', () => {
  const message = 'FirebaseError: Firebase: Error (auth/wrong-password).';
  const uncaught = { source: 'exception', message };
  const expected = { source: 'console', message };
  const other = { source: 'console', message: 'Unexpected error' };
  const errors = [uncaught, expected, other, expected];
  removeExpectedLoginLog(errors);
  assert.deepEqual(errors, [uncaught, other, expected]);
});

test('browser smoke requires the exact demo project, emulator hosts and Functions listener', () => {
  const environment = {
    GCLOUD_PROJECT: demoProject,
    FIREBASE_AUTH_EMULATOR_HOST: demoAddress('auth'),
    FIRESTORE_EMULATOR_HOST: demoAddress('firestore'),
    FIREBASE_STORAGE_EMULATOR_HOST: demoAddress('storage'),
    FIREBASE_EMULATOR_HUB: demoAddress('hub'),
  };

  const emulators = Object.fromEntries(['auth', 'firestore', 'storage', 'functions'].map(service => {
    const [host, port] = demoAddress(service).split(':');

    return [service, { host, port: Number(port) }];
  }));

  assert.doesNotThrow(() => assertDemoSession(environment, emulators));
  assert.throws(() => assertDemoSession({ ...environment, GCLOUD_PROJECT: 'demo-other' }, emulators), /GCLOUD_PROJECT/);
  assert.throws(() => assertDemoSession({ ...environment, FIRESTORE_EMULATOR_HOST: undefined }, emulators), /FIRESTORE_EMULATOR_HOST/);
  assert.throws(() => assertDemoSession(environment, { ...emulators, functions: undefined }), /functions must use/);
  assert.throws(() => assertDemoSession(environment, {
    ...emulators, storage: { ...emulators.storage, host: 'different.example.test' },
  }), /storage must use/);
});

test('the browser smoke subprocess excludes inherited credentials, project routing and personal configuration', () => {
  const directory = '/tmp/qs-synthetic';

  const environment = webDemoEnvironment({
    PATH: '/synthetic/bin',
    JAVA_HOME: '/synthetic/java',
    CHROME_BIN: '/synthetic/chrome',
    GOOGLE_APPLICATION_CREDENTIALS: '/private/personal.json',
    FIREBASE_TOKEN: 'synthetic-canary',
    GOOGLE_CLOUD_PROJECT: 'hosted-project',
    FIREBASE_AUTH_EMULATOR_HOST: 'different.example.test:9099',
    GOOGLE_CLOUD_QUOTA_PROJECT: 'hosted-project',
    QS_LOCAL_CONFIG_DIR: '/private/profile',
    STRIPE_SECRET_KEY: 'synthetic-canary',
    XDG_CONFIG_HOME: '/private/config',
  }, directory);

  assert.deepEqual(environment, {
    PATH: '/synthetic/bin',
    JAVA_HOME: '/synthetic/java',
    CHROME_BIN: '/synthetic/chrome',
    XDG_CONFIG_HOME: join(directory, 'config'),
    CLOUDSDK_CONFIG: join(directory, 'gcloud'),
    GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'no-credentials.json'),
    GCLOUD_PROJECT: demoProject,
    GOOGLE_CLOUD_PROJECT: demoProject,
    NG_CLI_ANALYTICS: 'false',
    NG_BUILD_MAX_WORKERS: '2',
  });
});
