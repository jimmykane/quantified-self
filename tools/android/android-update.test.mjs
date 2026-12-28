import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { maxAndroidVersionCode, nextAndroidUpdateVersion, readInstalledAndroidVersion } from './android-device.mjs';

const packageName = 'io.quantifiedself.app';

function fakeDevice(t, output) {
  const directory = mkdtempSync(join(tmpdir(), 'qs-android-update-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const program = join(directory, 'adb.mjs');
  writeFileSync(program, `
    if (process.argv.slice(2).join(' ') !== '-s test-device shell pm list packages --show-versioncode ${packageName}') {
      process.exit(1);
    }
    process.stdout.write(${JSON.stringify(output)});
  `);

  return { adb: process.execPath, args: [program, '-s', 'test-device'] };
}

test('reads the installed version for the selected phone and exact application ID', t => {
  const device = fakeDevice(t, 'package:io.quantifiedself.app.other versionCode:80\r\npackage:io.quantifiedself.app versionCode:4\r\n');
  assert.equal(readInstalledAndroidVersion(device, packageName), 4);
});

test('requires an existing installation of the distribution package', t => {
  const device = fakeDevice(t, 'package:io.quantifiedself.app.other versionCode:80\n');
  assert.throws(() => readInstalledAndroidVersion(device, packageName), /existing io\.quantifiedself\.app installation/);
});

test('increments the installed version and honors the configured minimum', () => {
  assert.equal(nextAndroidUpdateVersion(4, 3), 5);
  assert.equal(nextAndroidUpdateVersion(4, 10), 10);
  assert.throws(() => nextAndroidUpdateVersion(maxAndroidVersionCode, 3), /No higher Android version code/);
});
