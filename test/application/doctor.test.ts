import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { RunDoctor } from '../../src/application/use-cases/index.js';
import type { EnvironmentProbe, ToolStatus } from '../../src/application/ports.js';
import { describeAdbDevice, describeFastbootDevice, type Device } from '../../src/domain/device.js';
import { diagnoseEnvironment, MIN_NODE_MAJOR, type EnvironmentFacts } from '../../src/domain/environment.js';
import { ExternalToolError } from '../../src/domain/errors.js';
import { parseAdbDevices } from '../../src/infrastructure/adb/adb-device-gateway.js';
import { LocalToolchainProbe } from '../../src/infrastructure/adb/adb-toolkit.js';
import { NodeEnvironmentProbe } from '../../src/infrastructure/environment-probe.js';
import { runCli } from '../../src/presentation/cli/cli.js';
import type { UseCases } from '../../src/application/use-cases/index.js';
import { tempDir } from '../support/fakes.js';

const adbOk = { name: 'adb', path: 'adb', state: 'ok', version: '35.0.2-12147458' } as const;
const optional = [{ name: 'fastboot', path: 'fastboot', state: 'ok' }, { name: 'scrcpy', path: 'scrcpy', state: 'ok' }] as const;

function facts(overrides: Partial<EnvironmentFacts> = {}): EnvironmentFacts {
  return {
    platform: 'linux', nodeVersion: 'v24.1.0', tools: [adbOk, ...optional], devices: [describeAdbDevice('S1', 'device')],
    dataDir: { path: '/home/u/.local/share/androidctl', writable: true }, configWarnings: [], backupSecret: 'unset', minSecretLength: 12,
    ...overrides
  };
}
const codes = (f: EnvironmentFacts) => diagnoseEnvironment(f).findings.map(x => `${x.severity}:${x.code}`);

test('doctor: a healthy environment is ready with no findings', () => {
  assert.deepEqual(diagnoseEnvironment(facts()), { ready: true, findings: [] });
});

test('doctor: every broken environment is diagnosed with a Fix, and only blockers make it not ready', () => {
  const cases: [string, Partial<EnvironmentFacts>, string[], boolean][] = [
    ['adb missing', { tools: [{ name: 'adb', path: 'adb', state: 'missing' }, ...optional], devices: undefined }, ['critical:ADB_MISSING'], false],
    // Regression: an adb that exists but crashes used to be reported as "adb was not found".
    ['adb failing', { tools: [{ ...adbOk, state: 'failed', detail: 'exit 139' }, ...optional], devices: undefined }, ['critical:ADB_FAILED'], false],
    ['adb server down', { devices: undefined, deviceListError: 'error: cannot connect to daemon' }, ['critical:ADB_SERVER_FAILED'], false],
    ['no phone', { devices: [] }, ['critical:NO_DEVICES'], false],
    ['unauthorized', { devices: [describeAdbDevice('S1', 'unauthorized')] }, ['critical:DEVICE_UNAUTHORIZED'], false],
    ['offline', { devices: [describeAdbDevice('S1', 'offline')] }, ['critical:DEVICE_OFFLINE'], false],
    ['no USB permissions', { devices: [describeAdbDevice('S1', 'no_permissions')] }, ['critical:DEVICE_NO_PERMISSIONS'], false],
    ['bootloader', { devices: [describeFastbootDevice('F1')] }, ['critical:DEVICE_NOT_BOOTED'], false],
    ['one unauthorized beside a ready phone', { devices: [describeAdbDevice('S1', 'device'), describeAdbDevice('S2', 'unauthorized')] }, ['warning:DEVICE_UNAUTHORIZED'], true],
    ['two ready phones', { devices: [describeAdbDevice('S1', 'device'), describeAdbDevice('S2', 'device')] }, ['info:MULTIPLE_DEVICES'], true],
    ['old Node', { nodeVersion: 'v20.11.0' }, ['critical:NODE_TOO_OLD'], false],
    ['adb without pair (Debian 12)', { tools: [{ ...adbOk, version: '29.0.6-debian' }, ...optional] }, ['warning:ADB_OLD'], true],
    ['optional tools missing', { tools: [adbOk, { name: 'fastboot', path: 'fastboot', state: 'missing' }, { name: 'scrcpy', path: 'scrcpy', state: 'missing' }] }, ['info:OPTIONAL_TOOL_MISSING', 'info:OPTIONAL_TOOL_MISSING'], true],
    ['data folder', { dataDir: { path: '/x', writable: false, detail: 'EACCES' } }, ['warning:DATA_DIR_NOT_WRITABLE'], true],
    ['policy typo', { configWarnings: ['ANDROIDCTL_POLICY="readonly" is not "standard" or "read-only"'] }, ['warning:CONFIG_WARNING'], true],
    ['short secret', { backupSecret: 'too_short' }, ['warning:BACKUP_SECRET_TOO_SHORT'], true]
  ];
  for (const [name, overrides, expected, ready] of cases) {
    const diagnosis = diagnoseEnvironment(facts(overrides));
    assert.deepEqual(codes(facts(overrides)), expected, name);
    assert.equal(diagnosis.ready, ready, `${name}: ready`);
    for (const finding of diagnosis.findings) assert.ok(finding.recommendation && finding.recommendation.length > 20, `${name}: ${finding.code} has a Fix`);
  }
});

test('doctor: install advice follows the platform', () => {
  const missing = { tools: [{ name: 'adb', path: 'adb', state: 'missing' as const }, ...optional], devices: undefined };
  assert.match(diagnoseEnvironment(facts({ ...missing, platform: 'win32' })).findings[0].recommendation!, /winget install --exact Google\.PlatformTools/);
  assert.match(diagnoseEnvironment(facts({ ...missing, platform: 'darwin' })).findings[0].recommendation!, /brew install --cask android-platform-tools/);
  assert.match(diagnoseEnvironment(facts({ ...missing, platform: 'linux' })).findings[0].recommendation!, /sudo apt install adb/);
});

test('doctor: the required Node version matches package.json engines', async () => {
  const pkg = JSON.parse(await fs.readFile(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { engines: { node: string } };
  assert.equal(pkg.engines.node, `>=${MIN_NODE_MAJOR}`);
});

// Regression: `adb devices` prints Linux's udev problem as "no permissions (…)", which was parsed as an unknown state.
test('adb "no permissions" lines are recognised as a USB permission problem', () => {
  const [device] = parseAdbDevices('List of devices attached\nSERIAL1 no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-1\n');
  assert.equal(device.state, 'no_permissions');
  assert.deepEqual(device.capabilities, []);
});

const POSIX = process.platform === 'win32' && 'needs POSIX shell scripts as fake tools';

test('toolchain probe tells a missing tool from a failing one and from an impostor on PATH', { skip: POSIX }, async () => {
  const dir = await tempDir();
  try {
    const script = async (name: string, body: string) => {
      const file = path.join(dir, name);
      await fs.writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return file;
    };
    const good = await script('adb-good', 'printf "Android Debug Bridge version 1.0.41\\nVersion 35.0.2-12147458\\n"');
    const crash = await script('adb-crash', 'echo "Segmentation fault" >&2; exit 139');
    const impostor = await script('adb-impostor', 'echo "Advanced Database Browser 2.1"');
    const probe = new LocalToolchainProbe([good, crash, impostor, path.join(dir, 'absent')].map(p => ({ name: 'adb', path: p, versionArgs: ['version'], identity: /Android Debug Bridge/ })));
    const [ok, failed, notAdb, missing] = await probe.check();
    assert.deepEqual([ok.available, ok.version], [true, '35.0.2-12147458']);
    assert.deepEqual([failed.available, failed.missing, failed.detail], [false, undefined, 'exit 139: Segmentation fault']);
    assert.equal(notAdb.available, false);
    assert.match(notAdb.detail ?? '', /did not identify it as adb/);
    assert.deepEqual([missing.available, missing.missing], [false, true]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('environment probe checks the data folder without creating it', async () => {
  const dir = await tempDir();
  try {
    const notYet = path.join(dir, 'a', 'b', 'androidctl');
    assert.deepEqual(await new NodeEnvironmentProbe({ dataDir: notYet, warnings: [] }).dataDir(), { path: notYet, writable: true });
    await assert.rejects(fs.stat(path.join(dir, 'a')), 'nothing was created');
    const file = path.join(dir, 'file');
    await fs.writeFile(file, 'x');
    const underFile = await new NodeEnvironmentProbe({ dataDir: path.join(file, 'androidctl'), warnings: [] }).dataDir();
    assert.equal(underFile.writable, false);
    assert.match(underFile.detail ?? '', /is not a folder/);
    const probe = new NodeEnvironmentProbe({ dataDir: dir, warnings: ['w'] }, { ANDROIDCTL_BACKUP_SECRET: 'abc' }, { platform: 'linux', version: 'v22.0.0' });
    assert.deepEqual([probe.backupSecretLength(), probe.configWarnings(), probe.nodeVersion()], [3, ['w'], 'v22.0.0']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function doctorWith(tools: ToolStatus[], listDevices: () => Promise<Device[]>) {
  let listed = 0;
  const env: EnvironmentProbe = {
    platform: () => 'linux', nodeVersion: () => 'v24.0.0', configWarnings: () => [], backupSecretLength: () => undefined,
    dataDir: async () => ({ path: '/d', writable: true })
  };
  const doctor = new RunDoctor({ check: async () => tools }, { listDevices: async () => { listed++; return listDevices(); } } as never, env);
  return { doctor, listed: () => listed };
}

test('RunDoctor reports a failing adb server instead of crashing, and does not ask a missing adb for devices', async () => {
  const adb: ToolStatus = { name: 'adb', path: 'adb', available: true, version: '35.0.2' };
  const down = doctorWith([adb], async () => { throw new ExternalToolError('adb devices failed: * daemon not running; starting now at tcp:5037\n* failed to start daemon\nerror: cannot connect to daemon'); });
  const report = await down.doctor.execute();
  assert.equal(report.ready, false);
  assert.equal(report.findings[0].code, 'ADB_SERVER_FAILED');
  assert.equal(report.findings[0].message, '`adb devices` failed: error: cannot connect to daemon');

  const missing = doctorWith([{ name: 'adb', path: 'adb', available: false, missing: true }], async () => []);
  assert.equal((await missing.doctor.execute()).findings[0].code, 'ADB_MISSING');
  assert.equal(missing.listed(), 0);
});

// Regression: doctor exited 0 even when it reported a CRITICAL problem, so `androidctl doctor && …` never stopped.
test('CLI: doctor exits 1 when not ready, 0 when ready, and prints each Fix', async () => {
  const report = (ready: boolean) => ({
    ready, node: 'v24.0.0', platform: 'linux', dataDir: '/d', devices: [],
    tools: [{ name: 'adb', path: 'adb', available: !ready, missing: ready ? undefined : true }],
    findings: ready ? [] : [{ severity: 'critical', code: 'ADB_MISSING', message: 'adb was not found', recommendation: 'Install it' }]
  });
  for (const ready of [false, true]) {
    const out: string[] = [];
    const useCases = { runDoctor: { execute: async () => report(ready) } } as unknown as UseCases;
    const code = await runCli(['doctor'], useCases, { env: { NO_COLOR: '1' }, out: t => out.push(t), err: () => {}, isTTY: true }, '1');
    assert.equal(code, ready ? 0 : 1);
    if (!ready) assert.match(out[0], /adb was not found\n\s+Fix: Install it/);
    const json: string[] = [];
    assert.equal(await runCli(['doctor', '--json'], useCases, { env: {}, out: t => json.push(t), err: () => {}, isTTY: false }, '1'), ready ? 0 : 1);
    assert.equal(JSON.parse(json[0]).data.ready, ready);
  }
});
