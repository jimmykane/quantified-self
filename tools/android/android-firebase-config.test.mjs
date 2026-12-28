import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  hostedFirebaseProjectId, hostedFirebaseProjectNumber, isHostedAndroidAppId, parseHostedAndroidSdkConfig,
} from './android-firebase-config.mjs';
import { readReleaseInputs } from './android-release.mjs';

const packageName = 'io.quantifiedself.distributionfixture';
const androidAppId = `1:${hostedFirebaseProjectNumber}:android:abc123`;
const androidApiKey = 'AIza' + 'x'.repeat(35);
const googleServerClientId = `${hostedFirebaseProjectNumber}-webfixture.apps.googleusercontent.com`;
const signerSha1 = 'ab'.repeat(20);

function sdkConfig() {
  return {
    project_info: { project_id: hostedFirebaseProjectId, project_number: hostedFirebaseProjectNumber },
    client: [{
      client_info: { mobilesdk_app_id: androidAppId, android_client_info: { package_name: packageName } },
      api_key: [{ current_key: androidApiKey }],
      oauth_client: [
        { client_type: 1, android_info: { package_name: packageName, certificate_hash: Array(20).fill('AB').join(':') } },
        { client_type: 3, client_id: googleServerClientId },
      ],
    }],
  };
}

test('shares the same Firebase client settings for release builds and beta provisioning', () => {
  const sdk = sdkConfig();
  const otherClient = structuredClone(sdk.client[0]);
  otherClient.client_info.android_client_info.package_name = 'io.quantifiedself.otherfixture';
  sdk.client.unshift(otherClient);

  const expected = {
    googleAndroidSigners: [signerSha1],
    firebase: { projectId: hostedFirebaseProjectId, androidAppId, androidApiKey, googleServerClientId },
  };

  assert.deepEqual(parseHostedAndroidSdkConfig(sdk, packageName), expected);
  assert.deepEqual(parseHostedAndroidSdkConfig(sdk, packageName, androidAppId), expected);
});

test('rejects the wrong Firebase project, app, package signer, or ambiguous OAuth client', () => {
  const wrongProject = sdkConfig();
  wrongProject.project_info.project_id = 'demo-test';
  assert.throws(() => parseHostedAndroidSdkConfig(wrongProject, packageName), /hosted project/);

  assert.throws(() => parseHostedAndroidSdkConfig(sdkConfig(), packageName, `1:${hostedFirebaseProjectNumber}:android:ddd`),
    /Android and web Google OAuth clients/);

  const wrongSigner = sdkConfig();
  wrongSigner.client[0].oauth_client[0].android_info.package_name = 'io.quantifiedself.otherfixture';
  assert.throws(() => parseHostedAndroidSdkConfig(wrongSigner, packageName), /Android and web Google OAuth clients/);

  const ambiguous = sdkConfig();
  ambiguous.client[0].oauth_client.push({
    client_type: 3, client_id: `${hostedFirebaseProjectNumber}-otherfixture.apps.googleusercontent.com`,
  });
  assert.throws(() => parseHostedAndroidSdkConfig(ambiguous, packageName), /Android and web Google OAuth clients/);
});

test('requires primitive strings for the hosted Firebase and OAuth identifiers', () => {
  const invalidValues = valid => [Object(valid), { toString: () => valid }, Symbol(valid), 123, null, undefined];
  assert.equal(isHostedAndroidAppId(androidAppId), true);

  for (const value of invalidValues(androidAppId)) {
    assert.equal(isHostedAndroidAppId(value), false);

    const sdk = sdkConfig();
    sdk.client[0].client_info.mobilesdk_app_id = value;
    assert.throws(() => parseHostedAndroidSdkConfig(sdk, packageName), /Android and web Google OAuth clients/);
  }

  for (const value of invalidValues(androidApiKey)) {
    const sdk = sdkConfig();
    sdk.client[0].api_key[0].current_key = value;
    assert.throws(() => parseHostedAndroidSdkConfig(sdk, packageName), /Android and web Google OAuth clients/);
  }

  for (const value of invalidValues(googleServerClientId)) {
    const sdk = sdkConfig();
    sdk.client[0].oauth_client[1].client_id = value;
    assert.throws(() => parseHostedAndroidSdkConfig(sdk, packageName), /Android and web Google OAuth clients/);
  }
});

function releaseFixture(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'qs-android-release-inputs-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const invocationDirectory = join(folder, 'invocation');
  mkdirSync(invocationDirectory);
  writeFileSync(join(folder, 'firebase.json'), JSON.stringify(sdkConfig()));
  writeFileSync(join(folder, 'keystore-fixture'), '');
  writeFileSync(join(folder, 'passphrase-fixture'), '');

  return {
    folder,
    environment: {
      INIT_CWD: invocationDirectory,
      QS_RELEASE_PACKAGE_ID: packageName,
      QS_RELEASE_VERSION_CODE: '1',
      QS_RELEASE_SIGNER_SHA256: 'bc'.repeat(32),
      QS_RELEASE_RECAPTCHA_SITE_KEY: 'synthetic_android_site_key',
      QS_RELEASE_FIREBASE_CONFIG: '../firebase.json',
      QS_RELEASE_KEYSTORE: '../keystore-fixture',
      QS_RELEASE_KEYSTORE_PASSWORD_FILE: '../passphrase-fixture',
      QS_RELEASE_KEY_ALIAS: 'synthetic',
    },
  };
}

test('resolves release files from the original npm invocation directory', t => {
  const { folder, environment } = releaseFixture(t);
  const settings = readReleaseInputs(environment);
  assert.equal(settings.keystore, join(folder, 'keystore-fixture'));
  assert.equal(settings.storePassword, join(folder, 'passphrase-fixture'));
  assert.deepEqual(settings.googleAndroidSigners, [signerSha1]);
  assert.equal(settings.firebase.recaptchaSiteKey, environment.QS_RELEASE_RECAPTCHA_SITE_KEY);
});

test('only enables Keychain signing for an update without an explicit password file', t => {
  const { folder, environment } = releaseFixture(t);
  assert.equal(readReleaseInputs(environment, { useKeychain: true }).storePassword, join(folder, 'passphrase-fixture'));
  delete environment.QS_RELEASE_KEYSTORE_PASSWORD_FILE;
  assert.throws(() => readReleaseInputs(environment), /QS_RELEASE_KEYSTORE_PASSWORD_FILE/);
  assert.equal(readReleaseInputs(environment, { useKeychain: true }).storePassword, null);
});

test('rejects release signing inputs in Git checkouts and symlinks into them', t => {
  const { folder, environment } = releaseFixture(t);
  const checkoutFile = fileURLToPath(import.meta.url);
  const symbolicLink = join(folder, 'symlink-into-checkout');
  symlinkSync(checkoutFile, symbolicLink);

  for (const passwordFile of [checkoutFile, '../symlink-into-checkout']) {
    assert.throws(() => readReleaseInputs({ ...environment, QS_RELEASE_KEYSTORE_PASSWORD_FILE: passwordFile }),
      /QS_RELEASE_KEYSTORE_PASSWORD_FILE must point to a file outside Git checkouts/);
  }
});
