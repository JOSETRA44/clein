import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { archiveScript, parseArchiverReport } from '../../src/infrastructure/adb/adb-archive-source.js';
import { parseAdbDevices, parseFastbootDevices } from '../../src/infrastructure/adb/adb-device-gateway.js';
import { shellQuote } from '../../src/infrastructure/adb/shell-quote.js';
import { loadConfig } from '../../src/infrastructure/config.js';
import { AesGcmCipher } from '../../src/infrastructure/crypto/node-crypto.js';
import { FileJobRepository } from '../../src/infrastructure/persistence/file-job-repository.js';
import { newJob } from '../../src/domain/job.js';
import { tempDir } from '../support/fakes.js';

test('parses `adb devices -l` including details and odd states', () => {
  const devices = parseAdbDevices([
    '* daemon started successfully',
    'List of devices attached',
    '148027058D011036       device usb:1-1 product:a50 model:SM_A505F device:a50 transport_id:1',
    'emulator-5554          unauthorized transport_id:2',
    'ZY22                   no permissions; see [http://developer.android.com/tools/device.html]',
    ''
  ].join('\r\n'));
  assert.deepEqual(devices.map(d => [d.id, d.state, d.model]), [
    ['148027058D011036', 'device', 'SM A505F'],
    ['emulator-5554', 'unauthorized', undefined],
    ['ZY22', 'no_permissions', undefined]
  ]);
});

test('parses `fastboot devices`', () => {
  assert.deepEqual(parseFastbootDevices('ABC123\tfastboot\n\n').map(d => d.id), ['ABC123']);
});

test('archiver report separates exit status from diagnostics', () => {
  assert.deepEqual(parseArchiverReport('0\n---\n'), { exitCode: 0, diagnostics: [] });
  assert.deepEqual(parseArchiverReport('1\r\n---\r\ntar: x: Permission denied\r\ntar: had errors\r\n'), {
    exitCode: 1, diagnostics: ['tar: x: Permission denied', 'tar: had errors']
  });
  assert.equal(parseArchiverReport('---\n').exitCode, -1);
});

test('shell quoting neutralises metacharacters', () => {
  assert.equal(shellQuote("it's; rm -rf /"), `'it'\\''s; rm -rf /'`);
});

/** Runs the device-side archive script with the local sh and tar and lists what the archive holds. */
function archiveEntries(devicePath: string, scratch: string): { entries: string[]; status: string } {
  const status = path.join(scratch, 'status');
  const errors = path.join(scratch, 'err');
  const tarball = execFileSync('sh', ['-c', archiveScript(devicePath, shellQuote(errors), shellQuote(status))], { maxBuffer: 16 * 1024 * 1024 });
  const listing = execFileSync('tar', ['-tf', '-'], { input: tarball, encoding: 'utf8' });
  return { entries: listing.split('\n').filter(Boolean), status: execFileSync('cat', [status], { encoding: 'utf8' }).trim() };
}

// Regression: `backup create` defaults to /sdcard, a symlink on every modern Android. The archive held the
// link itself and no files, yet the backup verified as valid. Needs a POSIX sh and tar, so not on Windows.
test('archive script follows a symlinked source such as /sdcard into its files', { skip: process.platform === 'win32' && 'needs a POSIX sh and tar' }, async () => {
  const root = await tempDir();
  try {
    await fs.mkdir(path.join(root, 'storage', 'emulated', '0', 'DCIM'), { recursive: true });
    await fs.writeFile(path.join(root, 'storage', 'emulated', '0', 'DCIM', 'photo.jpg'), 'jpeg');
    await fs.symlink(path.join(root, 'storage', 'emulated', '0'), path.join(root, 'sdcard'));

    const linked = archiveEntries(path.join(root, 'sdcard'), root);
    assert.equal(linked.status, '0');
    assert.ok(linked.entries.includes('0/DCIM/photo.jpg'), `the files behind the link are archived, got ${linked.entries.join(', ')}`);

    // A real directory and a single file keep their own names, as before.
    assert.ok(archiveEntries(path.join(root, 'sdcard', 'DCIM'), root).entries.includes('DCIM/photo.jpg'));
    assert.deepEqual(archiveEntries(path.join(root, 'sdcard', 'DCIM', 'photo.jpg'), root).entries, ['photo.jpg']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

// Regression (2026-12-24): a source whose name starts with `-` reached tar as an option
// (`tar: Unknown option 'raro'`), so the backup of `/sdcard/-raro` failed with nothing archived.
test('archive script treats a source named like an option as a path', { skip: process.platform === 'win32' && 'needs a POSIX sh and tar' }, async () => {
  const root = await tempDir();
  try {
    await fs.mkdir(path.join(root, '-raro'), { recursive: true });
    await fs.writeFile(path.join(root, '-raro', 'doc.txt'), 'doc');
    await fs.writeFile(path.join(root, '--exclude=*'), 'x');
    const dir = archiveEntries(path.join(root, '-raro'), root);
    assert.equal(dir.status, '0');
    assert.ok(dir.entries.some(entry => entry.endsWith('-raro/doc.txt')), `got ${dir.entries.join(', ')}`);
    assert.equal(archiveEntries(path.join(root, '--exclude=*'), root).entries.length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

/** A file-existence check that only knows the given paths. */
const only = (...paths: string[]) => (p: string) => paths.includes(p);

test('config honours overrides and derives Windows defaults', () => {
  const sdkAdb = 'C:\\Users\\me\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe';
  const config = loadConfig({ LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ANDROIDCTL_FASTBOOT_PATH: 'D:\\fb.exe' }, 'win32', 'C:\\Users\\me', only(sdkAdb));
  assert.equal(config.adbPath, sdkAdb);
  assert.equal(config.fastbootPath, 'D:\\fb.exe');
  assert.equal(config.jobsDir, 'C:\\Users\\me\\AppData\\Local\\androidctl\\jobs');
  assert.equal(config.policy, 'standard');
  assert.deepEqual(config.warnings, []);
  assert.equal(loadConfig({ ANDROID_HOME: '/opt/sdk' }, 'linux', '/home/me', only('/opt/sdk/platform-tools/adb')).adbPath, '/opt/sdk/platform-tools/adb');
});

// Before: Linux and macOS got Windows paths (~/AppData/Local/Android/Sdk/platform-tools/adb), so nothing worked
// without setting ANDROIDCTL_ADB_PATH and ANDROIDCTL_DATA_DIR by hand.
test('config finds adb in the platform SDK folder or on PATH, and keeps data where each OS expects it', () => {
  const nothing = only();
  const linux = loadConfig({}, 'linux', '/home/me', only('/home/me/Android/Sdk/platform-tools/adb'));
  assert.equal(linux.adbPath, '/home/me/Android/Sdk/platform-tools/adb');
  assert.equal(linux.fastbootPath, 'fastboot', 'not in the SDK folder: resolved through PATH');
  assert.equal(linux.dataDir, '/home/me/.local/share/androidctl');
  assert.equal(loadConfig({ XDG_DATA_HOME: '/data/me' }, 'linux', '/home/me', nothing).auditFile, '/data/me/androidctl/audit.jsonl');

  const mac = loadConfig({}, 'darwin', '/Users/me', only('/Users/me/Library/Android/sdk/platform-tools/adb'));
  assert.equal(mac.adbPath, '/Users/me/Library/Android/sdk/platform-tools/adb');
  assert.equal(mac.dataDir, '/Users/me/Library/Application Support/androidctl');

  // Distribution packages (apt, Homebrew, winget, scoop) put adb on PATH instead of an SDK folder.
  assert.equal(loadConfig({}, 'linux', '/home/me', nothing).adbPath, 'adb');
  assert.equal(loadConfig({}, 'win32', 'C:\\Users\\me', nothing).adbPath, 'adb');
  // An SDK variable pointing at a folder without the tool falls through to the next candidate.
  assert.equal(loadConfig({ ANDROID_SDK_ROOT: '/empty' }, 'linux', '/home/me', only('/home/me/Android/Sdk/platform-tools/adb')).adbPath, '/home/me/Android/Sdk/platform-tools/adb');
  // Existing installs that already wrote to the old Windows-style folder keep their jobs and audit log.
  assert.equal(loadConfig({}, 'linux', '/home/me', only('/home/me/AppData/Local/androidctl')).dataDir, '/home/me/AppData/Local/androidctl');
  assert.equal(loadConfig({ ANDROIDCTL_DATA_DIR: '/srv/actl' }, 'linux', '/home/me', nothing).jobsDir, '/srv/actl/jobs');
});

test('config fails closed on an unrecognised policy and says so', () => {
  assert.equal(loadConfig({ ANDROIDCTL_POLICY: 'read-only' }, 'linux', '/h', only()).policy, 'read-only');
  assert.equal(loadConfig({ ANDROIDCTL_POLICY: 'standard' }, 'linux', '/h', only()).policy, 'standard');
  const typo = loadConfig({ ANDROIDCTL_POLICY: 'readonly' }, 'linux', '/h', only());
  assert.equal(typo.policy, 'read-only', 'a typo must not allow writes');
  assert.match(typo.warnings.join(), /ANDROIDCTL_POLICY="readonly".*read-only/);
});

test('AES-256-GCM round trip and tamper detection', () => {
  const cipher = new AesGcmCipher();
  const key = crypto.randomBytes(32);
  const plain = Buffer.from('androidctl integrity test');
  const encrypted = cipher.encrypt(plain, key);
  assert.deepEqual(Buffer.from(cipher.decrypt(encrypted.data, encrypted.nonce, key)), plain);
  const tampered = Buffer.from(encrypted.data);
  tampered[0] ^= 1;
  assert.throws(() => cipher.decrypt(tampered, encrypted.nonce, key));
});

test('job repository writes atomically and refuses traversal ids', async () => {
  const dir = await tempDir();
  const repo = new FileJobRepository(path.join(dir, 'jobs'));
  const job = newJob(crypto.randomUUID(), 'backup', new Date());
  await repo.save(job);
  assert.deepEqual(await repo.find(job.id), job);
  assert.deepEqual(await fs.readdir(path.join(dir, 'jobs')), [`${job.id}.json`]);
  assert.equal(await repo.find(crypto.randomUUID()), undefined);
  await assert.rejects(repo.find('..\\..\\secret'), { code: 'VALIDATION' });
});
